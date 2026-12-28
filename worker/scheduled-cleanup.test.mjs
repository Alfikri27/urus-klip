import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createManyPageService } from "./manypage-service.mjs";
import { createAutomation } from "./automation-service.mjs";
import { removeScheduledClip, sameContent } from "./scheduled-cleanup.mjs";

const KEPT = ["job.json", "clips/clip-1.ass", "clips/clip-1.jpg"];

function makeJob(root, id, clipIds) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, "clips"), { recursive: true });
  fs.writeFileSync(path.join(dir, "source.mp4"), "sumber");
  fs.writeFileSync(path.join(dir, `urus-klip-${id}.zip`), "zip");
  for (const clipId of clipIds) {
    fs.writeFileSync(path.join(dir, "clips", `${clipId}.mp4`), `video ${clipId}`);
    for (const ext of ["ass", "jpg"]) fs.writeFileSync(path.join(dir, "clips", `${clipId}.${ext}`), ext);
  }
  const job = { id, status: "done", fileStatus: "active", renderedClips: clipIds.map((c) => ({ id: c, fileName: `${c}.mp4`, title: c })) };
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job));
  return { dir, job, has: (rel) => fs.existsSync(path.join(dir, rel)) };
}

function manual(clipIds = ["clip-1"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "urus-sched-"));
  const ctx = { root, fail: {}, held: [], ...makeJob(root, "klip-1", clipIds) };
  ctx.draftsPath = path.join(root, "drafts.json");
  ctx.svc = createManyPageService({
    client: {
      async callTool(name) {
        if (ctx.fail[name]) throw new Error(ctx.fail[name]);
        if (name === "manypage_list_channels") return { data: [{ id: "c1", name: "C", isConnected: true }] };
        if (name === "manypage_validate_post") return { isValid: true };
        if (name === "manypage_create_draft") return { draftId: "d1" };
        return {};
      },
    },
    jobs: new Map([["klip-1", ctx.job]]),
    jobsDir: root,
    publicBase: "https://example.com",
    draftsPath: ctx.draftsPath,
    holdJobFiles: (id) => ctx.held.push(id),
  });
  ctx.draft = (clipId = "clip-1") => ctx.svc.draft({ jobId: "klip-1", clipId, confirmed: true });
  ctx.schedule = () => ctx.svc.schedule({ draftId: "d1", channelIds: ["c1"], postTime: "2999-01-01T10:00", confirmed: true });
  ctx.saved = () => JSON.parse(fs.readFileSync(path.join(ctx.dir, "job.json"), "utf-8"));
  return ctx;
}

test("jadwal sukses: file klip, sumber, zip terhapus; riwayat tetap", async () => {
  const ctx = manual();
  await ctx.draft();
  const res = await ctx.schedule();
  assert.deepEqual([res.scheduled, res.fileRemoved, res.jobExpired], [true, true, true]);
  for (const rel of ["clips/clip-1.mp4", "source.mp4", "urus-klip-klip-1.zip"]) assert.equal(ctx.has(rel), false, rel);
  for (const rel of KEPT) assert.equal(ctx.has(rel), true, rel);
  const job = ctx.saved();
  assert.equal(job.fileStatus, "expired");
  assert.equal(job.renderedClips[0].fileAvailable, false);
  assert.equal((await ctx.schedule()).fileRemoved, false, "jadwal ulang tidak error");
});

test("klip lain di job yang sama, sumber, dan zip tetap ada", async () => {
  const ctx = manual(["clip-1", "clip-2"]);
  await ctx.draft();
  const res = await ctx.schedule();
  assert.deepEqual([res.fileRemoved, res.jobExpired], [true, false]);
  assert.equal(ctx.has("clips/clip-1.mp4"), false);
  for (const rel of ["clips/clip-2.mp4", "source.mp4", "urus-klip-klip-1.zip"]) assert.equal(ctx.has(rel), true, rel);
  assert.equal(ctx.saved().fileStatus, "active");
  assert.equal(ctx.saved().renderedClips[1].fileAvailable, undefined);
});

test("draft saja, gagal, atau tidak pasti: file tetap", async () => {
  const draftOnly = manual();
  await draftOnly.draft();
  assert.equal(draftOnly.has("clips/clip-1.mp4"), true);

  for (const [tool, message] of [
    ["manypage_prepare_schedule", "ManyPage: ditolak"],
    ["manypage_schedule_post", "ManyPage: ditolak"],
    ["manypage_schedule_post", "Brankas MCP tidak merespons (timeout)."],
    ["manypage_schedule_post", "Brankas MCP membalas HTTP 502."],
  ]) {
    const ctx = manual();
    await ctx.draft();
    ctx.fail[tool] = message;
    await assert.rejects(ctx.schedule());
    for (const rel of ["clips/clip-1.mp4", "source.mp4", "urus-klip-klip-1.zip"]) assert.equal(ctx.has(rel), true, `${tool} ${rel}`);
    assert.equal(ctx.saved().fileStatus, "active");
  }
});

test("render ulang setelah draft: hanya file yang dikirim yang dihapus", async () => {
  const ctx = manual();
  await ctx.draft();
  fs.writeFileSync(path.join(ctx.dir, "clips", "clip-1b.mp4"), "render baru");
  ctx.job.renderedClips[0] = { id: "clip-1", fileName: "clip-1b.mp4" };
  const res = await ctx.schedule();
  assert.equal(res.fileRemoved, true);
  assert.equal(ctx.has("clips/clip-1.mp4"), false);
  assert.equal(ctx.has("clips/clip-1b.mp4"), true);
  assert.equal(ctx.has("source.mp4"), true);
});

test("file bernama sama tetapi isinya sudah berubah: tidak dihapus", async () => {
  const ctx = manual();
  await ctx.draft();
  fs.writeFileSync(path.join(ctx.dir, "clips", "clip-1.mp4"), "isi baru yang lebih panjang");
  assert.equal((await ctx.schedule()).fileRemoved, false);
  assert.equal(ctx.has("clips/clip-1.mp4"), true);
});

test("catatan draft lama (tanpa sidik file) tetap bisa dibersihkan", async () => {
  const ctx = manual();
  const createdAt = new Date(Date.now() + 1000).toISOString();
  fs.writeFileSync(ctx.draftsPath, JSON.stringify([{ draftId: "d1", jobId: "klip-1", clipId: "clip-1", createdAt }]));
  assert.equal((await ctx.schedule()).fileRemoved, true);
});

test("gagal menghapus file tidak membuat jadwal gagal", async (t) => {
  const ctx = manual();
  await ctx.draft();
  t.mock.method(fs, "unlinkSync", () => {
    throw Object.assign(new Error("EPERM"), { code: "EPERM" });
  });
  const res = await ctx.schedule();
  assert.deepEqual([res.scheduled, res.fileRemoved], [true, false]);
  assert.equal(ctx.has("clips/clip-1.mp4"), true);
});

async function auto({ scheduleError } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "urus-auto-del-"));
  const jobsDir = path.join(root, "jobs");
  const made = makeJob(jobsDir, "klip-a", ["clip-1", "clip-2"]);
  made.job.automation = true;
  const jobs = new Map([["klip-a", made.job]]);
  let videos = [];
  const automation = createAutomation({
    dir: path.join(root, "auto"),
    publicBase: "https://worker.example",
    now: () => Date.parse("2026-01-10T08:00:00+07:00"),
    client: {
      async callTool(name) {
        if (name === "manypage_list_channels") return { channels: [{ id: "c1", name: "K", isConnected: true }] };
        if (name === "manypage_validate_post") return { isValid: true };
        if (name === "manypage_create_draft") return { draftId: "d1" };
        if (name === "manypage_schedule_post" && scheduleError) throw new Error(scheduleError);
        return {};
      },
    },
    listVideos: async () => videos,
    caption: async () => "cap",
    verifyStreaming: async () => true,
    produceClips: async () => ({
      jobId: "klip-a",
      streamingLink: "https://urusstreaming.online/v/tesLink01",
      clips: made.job.renderedClips.map((c) => ({ clipId: c.id, title: c.title, filePath: path.join(made.dir, "clips", c.fileName) })),
    }),
    removeClipFiles: ({ jobId, clipId, mediaPath }) =>
      removeScheduledClip({ jobsDir, jobs, jobId, clipId, matches: (file) => sameContent(file, mediaPath) }),
  });
  const rule = await automation.saveRule({ name: "Uji", source: "@sumber", channelId: "c1", times: ["09:00", "19:00"], clipsPerVideo: 2 });
  await automation.setEnabled(rule.id, true);
  videos = [{ id: "video000001", title: "V", url: "https://www.youtube.com/watch?v=x", liveStatus: null }];
  await automation.tick();
  return { ...made, automation, media: () => fs.readdirSync(path.join(root, "auto", "media")) };
}

test("auto-posting terjadwal: media otomatisasi dan file klip terhapus, riwayat tetap", async () => {
  const ctx = await auto();
  assert.deepEqual(ctx.media(), []);
  for (const rel of ["clips/clip-1.mp4", "clips/clip-2.mp4", "source.mp4", "urus-klip-klip-a.zip"]) assert.equal(ctx.has(rel), false, rel);
  for (const rel of KEPT) assert.equal(ctx.has(rel), true, rel);
  assert.equal(ctx.job.fileStatus, "expired");
  assert.deepEqual(ctx.automation.status().history.map((h) => h.status), ["scheduled", "scheduled"]);
});

for (const [label, error, status] of [
  ["needs_check", "Brankas MCP tidak merespons (timeout).", "needs_check"],
  ["ditolak", "ManyPage: ditolak", "pending"],
]) {
  test(`auto-posting ${label}: file tetap disimpan`, async () => {
    const ctx = await auto({ scheduleError: error });
    assert.equal(ctx.automation.status().history[0].status, status);
    assert.ok(ctx.media().length >= 1);
    for (const rel of ["clips/clip-1.mp4", "clips/clip-2.mp4", "source.mp4"]) assert.equal(ctx.has(rel), true, rel);
  });
}
