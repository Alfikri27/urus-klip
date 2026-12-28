import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { MAX_ATTEMPTS, createAutomation, makeCaption, nextSlot, normalizeSource, normalizeTimes } from "./automation-service.mjs";
import { KEY_HEADER, handleAutomation, isAuthorized, loadAutomationKey, serveMedia } from "./automation-http.mjs";
import { parseFlatPlaylist } from "./automation-youtube.mjs";
import { createAutoExpire } from "./auto-expire.mjs";

const WRITE_TOOLS = ["manypage_create_draft", "manypage_prepare_schedule", "manypage_schedule_post"];
const video = (n) => ({ id: `video${String(n).padStart(6, "0")}`, title: `Video ${n}`, url: `https://www.youtube.com/watch?v=video${n}`, liveStatus: null });

function setup({ dryRun = false, fail = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-")) } = {}) {
  const ctx = { dir, calls: [], videos: [video(2), video(1)], produced: 0, clock: Date.parse("2026-01-10T08:00:00+07:00") };
  const source = path.join(dir, "source.mp4");
  fs.writeFileSync(source, "0123456789");
  ctx.client = {
    async callTool(name, args) {
      ctx.calls.push({ name, args });
      if (fail[name]) {
        const err = fail[name].shift();
        if (err) throw new Error(err);
      }
      if (name === "manypage_list_channels") return { channels: [{ id: "c1", name: "Kanal", platformType: "tiktok", isConnected: true }] };
      if (name === "manypage_validate_post") return { isValid: true };
      if (name === "manypage_create_draft") return { draftId: `d${ctx.calls.length}` };
      return { success: true };
    },
  };
  ctx.make = () =>
    createAutomation({
      dir,
      publicBase: "https://worker.example",
      dryRun,
      now: () => ctx.clock,
      client: ctx.client,
      listVideos: async () => ctx.videos,
      caption: async ({ clipTitle }) => `cap ${clipTitle}`,
      verifyStreaming: async () => true,
      produceClips: async ({ count }) => {
        ctx.produced++;
        return {
          jobId: "klip-x",
          streamingLink: "https://urusstreaming.online/v/tesLink01",
          clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
        };
      },
    });
  ctx.auto = ctx.make();
  ctx.count = (name) => ctx.calls.filter((c) => c.name === name).length;
  return ctx;
}

const RULE = { name: "Uji", source: "@sumber", channelId: "c1", times: ["19:00", "09:00"], clipsPerVideo: 2 };

async function activeRule(ctx, extra = {}) {
  const rule = await ctx.auto.saveRule({ ...RULE, ...extra });
  await ctx.auto.setEnabled(rule.id, true);
  return rule;
}

test("sumber: hanya channel YouTube yang diterima", () => {
  assert.equal(normalizeSource("@abc"), "https://www.youtube.com/@abc/videos");
  assert.equal(normalizeSource("https://youtube.com/@abc/videos?x=1"), "https://www.youtube.com/@abc/videos");
  const id = `UC${"a".repeat(22)}`;
  assert.equal(normalizeSource(id), `https://www.youtube.com/channel/${id}/videos`);
  assert.equal(normalizeSource(`https://www.youtube.com/channel/${id}`), `https://www.youtube.com/channel/${id}/videos`);
  for (const bad of ["", "--exec=x", "https://evil.example/@abc", "https://youtube.com/watch?v=abc", "@a b"]) {
    assert.throws(() => normalizeSource(bad), undefined, bad);
  }
});

test("slot jam WIB: lewati yang sudah lewat, terisi, dan terlalu dekat", () => {
  const times = normalizeTimes(["19:00", "09:00", "09:00"]);
  assert.deepEqual(times, ["09:00", "19:00"]);
  const now = Date.parse("2026-01-10T08:00:00+07:00");
  assert.equal(nextSlot(times, new Set(), now), "2026-01-10T09:00:00");
  assert.equal(nextSlot(times, new Set(["2026-01-10T09:00:00"]), now), "2026-01-10T19:00:00");
  assert.equal(nextSlot(times, new Set(), Date.parse("2026-01-10T08:50:00+07:00")), "2026-01-10T19:00:00");
  assert.equal(nextSlot(times, new Set(), Date.parse("2026-01-10T23:00:00+07:00")), "2026-01-11T09:00:00");
  // 00:30 WIB masih tanggal 9 di UTC; slot tetap dihitung menurut tanggal WIB
  assert.equal(nextSlot(["01:00"], new Set(), Date.parse("2026-01-10T00:30:00+07:00")), "2026-01-10T01:00:00");
  assert.throws(() => normalizeTimes(["24:00"]));
  assert.throws(() => normalizeTimes([]));
});

test("aturan baru nonaktif, video lama jadi baseline, dan dedup video", async () => {
  const ctx = setup();
  const rule = await ctx.auto.saveRule(RULE);
  assert.equal(rule.enabled, false);
  await ctx.auto.tick();
  assert.equal(ctx.produced, 0);

  ctx.videos = [video(3), ...ctx.videos]; // muncul saat masih nonaktif
  await ctx.auto.setEnabled(rule.id, true);
  await ctx.auto.tick();
  assert.equal(ctx.produced, 0, "video yang sudah ada saat diaktifkan tidak diproses");

  ctx.videos = [video(4), ...ctx.videos];
  await ctx.auto.tick();
  await ctx.auto.tick();
  ctx.auto = ctx.make(); // restart
  await ctx.auto.tick();
  assert.equal(ctx.produced, 1);
  assert.equal(ctx.count("manypage_create_draft"), 2);
  assert.equal(ctx.count("manypage_schedule_post"), 2);
  const slots = ctx.calls.filter((c) => c.name === "manypage_schedule_post").map((c) => c.args.postTime);
  assert.deepEqual(slots, ["2026-01-10T09:00:00", "2026-01-10T19:00:00"]);
  assert.deepEqual(ctx.auto.status().history.map((h) => h.status), ["scheduled", "scheduled"]);
});

test("dry-run tidak memanggil draft/schedule", async () => {
  const ctx = setup({ dryRun: true });
  await activeRule(ctx);
  ctx.videos = [video(5), ...ctx.videos];
  await ctx.auto.tick();
  assert.equal(ctx.produced, 1);
  for (const name of [...WRITE_TOOLS, "manypage_validate_post"]) assert.equal(ctx.count(name), 0, name);
  assert.equal(ctx.auto.status().history[0].status, "dry_run");
});

test("gagal setelah draft: draft tidak dibuat ulang", async () => {
  const ctx = setup({ fail: { manypage_prepare_schedule: ["Brankas MCP membalas HTTP 503."] } });
  await activeRule(ctx, { clipsPerVideo: 1 });
  ctx.videos = [video(6), ...ctx.videos];
  await ctx.auto.tick();
  assert.equal(ctx.count("manypage_create_draft"), 1);
  await ctx.auto.tick();
  assert.equal(ctx.count("manypage_prepare_schedule"), 1, "backoff: belum waktunya");
  ctx.clock += 6 * 60_000;
  ctx.auto = ctx.make();
  await ctx.auto.tick();
  assert.equal(ctx.count("manypage_create_draft"), 1);
  assert.equal(ctx.count("manypage_schedule_post"), 1);
  assert.equal(ctx.produced, 1, "tidak merender ulang");
});

for (const tool of ["manypage_create_draft", "manypage_schedule_post"]) {
  test(`hasil tidak pasti di ${tool}: perlu dicek, tidak pernah diulang`, async () => {
    const ctx = setup({ fail: { [tool]: ["Brankas MCP tidak merespons (timeout)."] } });
    await activeRule(ctx, { clipsPerVideo: 1 });
    ctx.videos = [video(7), ...ctx.videos];
    await ctx.auto.tick();
    ctx.clock += 24 * 60 * 60_000;
    ctx.auto = ctx.make();
    await ctx.auto.tick();
    assert.equal(ctx.count(tool), 1);
    assert.equal(ctx.auto.status().history[0].status, "needs_check");
  });
}

test("worker mati saat create_draft: tidak diulang setelah restart", async () => {
  const ctx = setup();
  await activeRule(ctx, { clipsPerVideo: 1 });
  ctx.videos = [video(8), ...ctx.videos];
  const real = ctx.client.callTool;
  let reached;
  const hang = new Promise((r) => (reached = r));
  ctx.client.callTool = (name, args) => (name === "manypage_create_draft" ? (reached(), new Promise(() => {})) : real(name, args));
  ctx.auto.tick();
  await hang;
  ctx.client.callTool = real;
  ctx.auto = ctx.make();
  await ctx.auto.tick();
  assert.equal(ctx.count("manypage_create_draft"), 0);
  assert.equal(ctx.auto.status().history[0].status, "needs_check");
});

test("retry terbatas", async () => {
  const ctx = setup({ fail: { manypage_validate_post: Array(20).fill("Brankas MCP membalas HTTP 502.") } });
  await activeRule(ctx, { clipsPerVideo: 1 });
  ctx.videos = [video(9), ...ctx.videos];
  for (let i = 0; i < MAX_ATTEMPTS + 3; i++) {
    await ctx.auto.tick();
    ctx.clock += 3 * 60 * 60_000;
  }
  assert.equal(ctx.count("manypage_validate_post"), MAX_ATTEMPTS);
  assert.equal(ctx.auto.status().history[0].status, "failed");
  assert.ok(ctx.auto.status().errors.length >= MAX_ATTEMPTS);
});

test("dinonaktifkan di tengah proses: tidak ada panggilan tulis", async () => {
  const ctx = setup();
  const rule = await activeRule(ctx);
  ctx.videos = [video(10), ...ctx.videos];
  const real = ctx.client.callTool;
  ctx.client.callTool = async (name, args) => {
    if (name === "manypage_validate_post") await ctx.auto.setEnabled(rule.id, false);
    return real(name, args);
  };
  await ctx.auto.tick();
  for (const name of WRITE_TOOLS) assert.equal(ctx.count(name), 0, name);
});

test("tick tidak berjalan bersamaan dan state rusak menghentikan otomatisasi", async () => {
  const ctx = setup();
  await activeRule(ctx);
  const [a, b] = await Promise.all([ctx.auto.tick(), ctx.auto.tick()]);
  assert.deepEqual([a.skipped, b.skipped].sort(), [false, true]);
  fs.writeFileSync(path.join(ctx.dir, "state.json"), "{rusak");
  const broken = ctx.make();
  assert.equal(broken.status().ok, false);
  assert.equal((await broken.tick()).skipped, true);
  await assert.rejects(broken.saveRule(RULE), /rusak/);
  assert.equal(fs.readFileSync(path.join(ctx.dir, "state.json"), "utf-8"), "{rusak");
});

test("ringkasan MCP tanpa ID channel, URL media, atau caption", async () => {
  const ctx = setup({ fail: { manypage_create_draft: ["ManyPage: gagal unduh https://worker.example/media/automation/" + "a".repeat(32) + ".mp4"] } });
  await activeRule(ctx, { clipsPerVideo: 1 });
  ctx.videos = [video(11), ...ctx.videos];
  await ctx.auto.tick();
  const text = JSON.stringify(ctx.auto.summary());
  for (const secret of ["channelId", "draftId", "mediaName", "a".repeat(32), "cap Klip"]) assert.ok(!text.includes(secret), secret);
});

test("caption: fallback judul klip bila Gemini mati atau gagal", async () => {
  const off = await makeCaption({ config: { aiEnabled: false }, clipTitle: "Judul" });
  assert.equal(off, "Judul");
  const bad = await makeCaption({ config: { aiEnabled: true, apiKey: "k", aiModel: "m" }, clipTitle: "Judul", fetchImpl: async () => ({ ok: false }) });
  assert.equal(bad, "Judul");
});

test("caption: usageMetadata diteruskan ke pencatat", async () => {
  const seen = [];
  const text = await makeCaption({
    config: { aiEnabled: true, apiKey: "k", aiModel: "gemini-3.5-flash-lite" },
    clipTitle: "Judul",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "Caption uji" }] } }],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 3, totalTokenCount: 12 },
      }),
    }),
    onUsage: (data, model) => seen.push({ model, total: data.usageMetadata.totalTokenCount }),
  });
  assert.equal(text, "Caption uji");
  assert.deepEqual(seen, [{ model: "gemini-3.5-flash-lite", total: 12 }]);
});

test("aturan: durasi klip divalidasi dan default 60", async () => {
  const ctx = setup();
  const rule = await ctx.auto.saveRule(RULE);
  assert.equal(rule.targetDuration, 60);
  const updated = await ctx.auto.saveRule({ ...RULE, id: rule.id, targetDuration: 45 });
  assert.equal(updated.targetDuration, 45);
  await assert.rejects(ctx.auto.saveRule({ ...RULE, targetDuration: 5 }), /Durasi/);
});

test("kunci: fail closed dan 401 tanpa kunci", async () => {
  const key = "k".repeat(32);
  assert.equal(isAuthorized(key, key), true);
  for (const [p, e] of [["", ""], [undefined, key], ["salah", key], [key, ""], ["pendek", "pendek"]]) {
    assert.equal(isAuthorized(p, e), false);
  }
  assert.equal(loadAutomationKey({ env: {} }), "");

  const ctx = setup();
  let serverKey = key;
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://x").pathname;
    if (pathname.startsWith("/media/automation/")) return serveMedia(req, res, ctx.auto.mediaPath(pathname.split("/").pop()));
    const r = await handleAutomation({ req, pathname, automation: ctx.auto, key: serverKey, readJsonBody: async () => ({ ...RULE }) });
    res.writeHead(r.status);
    res.end(JSON.stringify(r.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const routes = [["GET", "status"], ["GET", "channels"], ["POST", "rules"], ["POST", "run"], ["POST", "rules/rule-00000000/enabled"], ["DELETE", "rules/rule-00000000"]];
  try {
    for (const [method, route] of routes) {
      for (const headers of [{}, { [KEY_HEADER]: "salah" }]) {
        assert.equal((await fetch(`${base}/api/automation/${route}`, { method, headers })).status, 401, route);
      }
    }
    assert.equal(ctx.calls.length, 0);
    const headers = { [KEY_HEADER]: key };
    assert.equal((await fetch(`${base}/api/automation/status`, { headers })).status, 200);
    // tanpa confirmed: true ditolak
    assert.equal((await fetch(`${base}/api/automation/rules`, { method: "POST", headers })).status, 400);
    serverKey = "";
    assert.equal((await fetch(`${base}/api/automation/status`, { headers })).status, 401);
    assert.equal((await fetch(`${base}/media/automation/..%2Fstate.json`)).status, 404);

    // media: nama acak, Range didukung
    fs.mkdirSync(path.join(ctx.dir, "media"), { recursive: true });
    const name = `${"b".repeat(32)}.mp4`;
    fs.writeFileSync(path.join(ctx.dir, "media", name), "0123456789");
    const part = await fetch(`${base}/media/automation/${name}`, { headers: { Range: "bytes=2-4" } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), "234");
  } finally {
    server.close();
  }
});

test("file otomatisasi tidak kena auto-expire; media uji coba dibersihkan setelah jadwal lewat", async () => {
  const ctx = setup({ dryRun: true }); // jadwal sungguhan menghapus media seketika (scheduled-cleanup.test.mjs)
  const jobs = new Map();
  const timers = [];
  const expire = createAutoExpire({ jobs, jobsDir: ctx.dir, saveJob: (j) => jobs.set(j.id, j), setTimer: (fn) => timers.push(fn), clearTimer: () => {} });
  const job = { id: "klip-auto", automation: true, status: "done" };
  jobs.set(job.id, job);
  expire.markRenderDone(job);
  assert.equal(job.autoDeleteAfterDownload, false);
  assert.equal(job.downloadDeadlineAt, null);
  assert.equal(timers.length, 0);
  assert.equal(expire.fire(job.id), false);

  await activeRule(ctx, { clipsPerVideo: 1 });
  ctx.videos = [video(12), ...ctx.videos];
  await ctx.auto.tick();
  const media = path.join(ctx.dir, "media");
  assert.equal(fs.readdirSync(media).length, 1);
  ctx.clock += 2 * 24 * 60 * 60_000;
  await ctx.auto.tick();
  assert.equal(fs.readdirSync(media).length, 1);
  ctx.clock += 3 * 24 * 60 * 60_000;
  await ctx.auto.tick();
  assert.equal(fs.readdirSync(media).length, 0);
});

test("parse daftar yt-dlp", () => {
  const out = parseFlatPlaylist(JSON.stringify({ entries: [{ id: "abcdefghijk", title: "A", live_status: "is_upcoming" }, { id: "--bad" }] }));
  assert.equal(out.length, 1);
  assert.equal(out[0].liveStatus, "is_upcoming");
});
