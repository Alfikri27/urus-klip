import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAutomation } from "./automation-service.mjs";
import { removeScheduledClip } from "./scheduled-cleanup.mjs";
import { runRetentionCleanup, saveRetentionSettings } from "./retention.mjs";
import {
  captionHasStreamingLink,
  composeClipCaption,
  createStreamingClient,
  createStreamingMap,
  enforceStreamingCaption,
  isValidStreamingLink,
  mustHoldSource,
  originRefForYoutube,
} from "./streaming.mjs";

const LINK_A = "https://urusstreaming.online/v/aaa111bbb2";
const LINK_B = "https://urusstreaming.online/v/ccc333ddd4";

test("caption dua baris: link di atas, judul di bawah", () => {
  const cap = composeClipCaption(LINK_A, "Momen lucu di dapur");
  assert.equal(cap, `${LINK_A}\nMomen lucu di dapur`);
  assert.equal(captionHasStreamingLink(cap, LINK_A), true);
  assert.equal(isValidStreamingLink(LINK_A), true);
  assert.equal(composeClipCaption(LINK_A, "https://evil.example/x Judul"), `${LINK_A}\nJudul`);
  assert.equal(enforceStreamingCaption(LINK_A, "Judul saja", "Cadangan"), `${LINK_A}\nJudul saja`);
  assert.throws(() => composeClipCaption("https://example.com/v/x", "Judul"), /belum tersedia/);
});

test("originRef YouTube stabil per video", () => {
  assert.equal(originRefForYoutube("abcdefghijk"), "yt:abcdefghijk");
  assert.equal(originRefForYoutube("https://www.youtube.com/watch?v=abcdefghijk"), "yt:abcdefghijk");
});

test("sumber YouTube ditahan sampai versi lengkap tersimpan", () => {
  assert.equal(mustHoldSource({ sourceType: "youtube", streamingSaved: false }), true);
  assert.equal(mustHoldSource({ sourceType: "youtube", streamingSaved: true }), false);
  assert.equal(mustHoldSource({ sourceType: "upload" }), false);
});

function mockStreaming() {
  const videos = new Map();
  const uploads = [];
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    const method = init.method || "GET";
    if (href.startsWith("https://urusstreaming.online/v/")) {
      const code = href.split("/").pop();
      const found = [...videos.values()].find((v) => v.code === code);
      return new Response(found ? "Tonton video di Urus Streaming." : "Video tidak ditemukan", { status: found ? 200 : 404 });
    }
    const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (href.endsWith("/api/worker/import-complete") && method === "POST") {
      if (body.originRef && videos.has(body.originRef) && !body.uploadId) {
        return Response.json(videos.get(body.originRef));
      }
      if (body.originRef && videos.has(body.originRef)) return Response.json(videos.get(body.originRef));
      if (!body.uploadId) return Response.json({ error: "Sesi unggah tidak ditemukan atau sudah kedaluwarsa." }, { status: 404 });
      const n = videos.size + 1;
      const video = { code: n === 1 ? "aaa111bbb2" : "ccc333ddd4", title: body.title, link: n === 1 ? LINK_A : LINK_B };
      if (body.originRef) videos.set(body.originRef, video);
      return Response.json(video);
    }
    if (href.endsWith("/api/worker/import-init")) {
      uploads.push("init");
      return Response.json({ uploadId: "up1", mode: "single", url: "https://r2.example/put" });
    }
    if (href === "https://r2.example/put") {
      uploads.push("put");
      return new Response("", { status: 200 });
    }
    return Response.json({ error: "tidak dikenal" }, { status: 404 });
  };
  return { videos, uploads, fetchImpl };
}

test("unggah file lokal, originRef sama dipakai ulang tanpa unggah ganda", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stream-"));
  const file = path.join(dir, "source.mp4");
  fs.writeFileSync(file, "0123456789");
  const mock = mockStreaming();
  const client = createStreamingClient({
    getConfig: () => ({ configured: true, token: "token-uji", base: "https://urusstreaming.online" }),
    map: createStreamingMap(path.join(dir, "map.json")),
    fetchImpl: mock.fetchImpl,
  });
  const first = await client.ensureFullVideo({
    originRef: "yt:abcdefghijk",
    filePath: file,
    youtubeUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    title: "Video A",
  });
  assert.equal(first.link, LINK_A);
  assert.equal(mock.uploads.filter((x) => x === "put").length, 1);
  const second = await client.ensureFullVideo({
    originRef: "yt:abcdefghijk",
    filePath: file,
    title: "Video A",
  });
  assert.equal(second.link, LINK_A);
  assert.equal(second.reused, true);
  assert.equal(mock.uploads.filter((x) => x === "put").length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("lookup originRef yang belum ada tidak mengunggah dan tidak membuat video", async () => {
  const mock = mockStreaming();
  const client = createStreamingClient({
    getConfig: () => ({ configured: true, token: "token-uji", base: "https://urusstreaming.online" }),
    fetchImpl: mock.fetchImpl,
  });
  const found = await client.lookupOrigin("yt:belumada001");
  assert.equal(found, null);
  assert.equal(mock.uploads.length, 0);
  assert.equal(mock.videos.size, 0);
});

test("video berbeda mendapat link berbeda", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stream-"));
  const file = path.join(dir, "source.mp4");
  fs.writeFileSync(file, "0123456789");
  const mock = mockStreaming();
  const client = createStreamingClient({
    getConfig: () => ({ configured: true, token: "token-uji", base: "https://urusstreaming.online" }),
    map: createStreamingMap(path.join(dir, "map.json")),
    fetchImpl: mock.fetchImpl,
  });
  const a = await client.ensureFullVideo({ originRef: "yt:aaaaaaaaaaa", filePath: file, title: "A" });
  const b = await client.ensureFullVideo({ originRef: "yt:bbbbbbbbbbb", filePath: file, title: "B" });
  assert.equal(a.link, LINK_A);
  assert.equal(b.link, LINK_B);
  assert.notEqual(a.link, b.link);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("cleanup: sumber YouTube tidak dihapus sebelum versi lengkap tersimpan", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hold-src-"));
  const dir = path.join(root, "klip-yt");
  fs.mkdirSync(path.join(dir, "clips"), { recursive: true });
  fs.writeFileSync(path.join(dir, "source.mp4"), "sumber");
  fs.writeFileSync(path.join(dir, "clips", "clip-1.mp4"), "klip");
  const job = {
    id: "klip-yt",
    status: "done",
    sourceType: "youtube",
    sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    streamingSaved: false,
    renderedClips: [{ id: "clip-1", fileName: "clip-1.mp4", title: "K" }],
  };
  const jobs = new Map([[job.id, job]]);
  const res = removeScheduledClip({ jobsDir: root, jobs, jobId: job.id, clipId: "clip-1", fileName: "clip-1.mp4" });
  assert.equal(res.fileRemoved, true);
  assert.equal(fs.existsSync(path.join(dir, "source.mp4")), true);
  assert.equal(fs.existsSync(path.join(dir, "clips", "clip-1.mp4")), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("retensi: sumber YouTube belum tersimpan tidak dihapus", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ret-hold-"));
  const jobsDir = path.join(root, "jobs");
  const jobDir = path.join(jobsDir, "klip-hold");
  fs.mkdirSync(jobDir, { recursive: true });
  const old = Date.now() - 10 * 24 * 60 * 60 * 1000;
  fs.writeFileSync(path.join(jobDir, "source.mp4"), "sumber");
  fs.utimesSync(path.join(jobDir, "source.mp4"), new Date(old), new Date(old));
  const job = { id: "klip-hold", status: "done", sourceType: "youtube", streamingSaved: false };
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job));
  const settingsPath = path.join(root, "retention-settings.json");
  saveRetentionSettings(settingsPath, { retentionMinutes: 10 });
  runRetentionCleanup({ jobsDir, settingsPath, jobsMap: new Map([[job.id, job]]), nowMs: Date.now() });
  assert.equal(fs.existsSync(path.join(jobDir, "source.mp4")), true);
  fs.rmSync(root, { recursive: true, force: true });
});

function autoSetup(produce) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-st-"));
  const source = path.join(dir, "source.mp4");
  fs.writeFileSync(source, "0123456789");
  const calls = [];
  const ctx = {
    dir,
    calls,
    videos: [{ id: "video000001", title: "Video 1", url: "https://www.youtube.com/watch?v=video000001", liveStatus: null }],
    produced: 0,
    clock: Date.parse("2026-01-10T08:00:00+07:00"),
  };
  ctx.auto = createAutomation({
    dir,
    publicBase: "https://worker.example",
    dryRun: true,
    now: () => ctx.clock,
    verifyStreaming: async (link) => isValidStreamingLink(link),
    client: {
      async callTool(name) {
        calls.push(name);
        if (name === "manypage_list_channels") return { channels: [{ id: "c1", name: "Kanal", platformType: "tiktok", isConnected: true }] };
        return { success: true };
      },
    },
    listVideos: async () => ctx.videos,
    caption: async ({ clipTitle }) => clipTitle,
    produceClips: produce(ctx, source),
  });
  return ctx;
}

const RULE = { name: "SSJ1", source: "@sumber", channelId: "c1", times: ["19:00"], clipsPerVideo: 2 };

test("satu video: banyak klip berbagi satu link; caption dua baris", async () => {
  const ctx = autoSetup((state, source) => async ({ count }) => {
    state.produced++;
    return {
      jobId: "klip-x",
      streamingLink: LINK_A,
      clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
    };
  });
  const rule = await ctx.auto.saveRule(RULE);
  await ctx.auto.setEnabled(rule.id, true);
  ctx.videos = [{ id: "video000002", title: "Video 2", url: "https://www.youtube.com/watch?v=video000002", liveStatus: null }, ...ctx.videos];
  await ctx.auto.tick();
  const state = JSON.parse(fs.readFileSync(path.join(ctx.dir, "state.json"), "utf-8"));
  const item = state.items[0];
  assert.equal(item.streamingLink, LINK_A);
  assert.equal(item.clips.length, 2);
  for (const clip of item.clips) {
    assert.equal(clip.caption, `${LINK_A}\n${clip.title}`);
  }
  assert.equal(item.clips[0].caption.split("\n")[0], item.clips[1].caption.split("\n")[0]);
  assert.notEqual(item.clips[0].caption.split("\n")[1], item.clips[1].caption.split("\n")[1]);
  assert.equal(ctx.auto.status().history[0].streamingLink, LINK_A);
});

test("video berbeda memakai link streaming masing-masing", async () => {
  const ctx = autoSetup((state, source) => async ({ url, count }) => {
    state.produced++;
    const link = String(url).includes("video000003") ? LINK_B : LINK_A;
    return {
      jobId: `klip-${state.produced}`,
      streamingLink: link,
      clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
    };
  });
  const rule = await ctx.auto.saveRule({ ...RULE, clipsPerVideo: 1 });
  await ctx.auto.setEnabled(rule.id, true);
  ctx.videos = [{ id: "video000002", title: "Video 2", url: "https://www.youtube.com/watch?v=video000002", liveStatus: null }, ...ctx.videos];
  await ctx.auto.tick();
  ctx.videos = [{ id: "video000003", title: "Video 3", url: "https://www.youtube.com/watch?v=video000003", liveStatus: null }, ...ctx.videos];
  await ctx.auto.tick();
  const links = ctx.auto.status().history.map((h) => h.streamingLink);
  assert.ok(links.includes(LINK_A));
  assert.ok(links.includes(LINK_B));
});

test("posting ditahan bila link versi lengkap belum ada", async () => {
  const ctx = autoSetup((state, source) => async ({ count }) => {
    state.produced++;
    return {
      jobId: "klip-x",
      clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
    };
  });
  const rule = await ctx.auto.saveRule({ ...RULE, clipsPerVideo: 1 });
  await ctx.auto.setEnabled(rule.id, true);
  ctx.videos = [{ id: "video000002", title: "Video 2", url: "https://www.youtube.com/watch?v=video000002", liveStatus: null }, ...ctx.videos];
  await ctx.auto.tick();
  const hist = ctx.auto.status().history[0];
  assert.equal(hist.status, "pending");
  assert.match(String(hist.error || ""), /Link versi lengkap/);
  assert.equal(ctx.calls.includes("manypage_create_draft"), false);
});

test("baseline referensi baru tidak memproses video lama; dua aturan dicek", async () => {
  const ctx = autoSetup((state, source) => async ({ count }) => {
    state.produced++;
    return {
      jobId: "klip-x",
      streamingLink: LINK_A,
      clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
    };
  });
  const a = await ctx.auto.saveRule({ ...RULE, name: "SSJ1" });
  const b = await ctx.auto.saveRule({ ...RULE, name: "Lain", source: "@lain" });
  assert.equal(a.enabled, false);
  assert.equal(b.enabled, false);
  await ctx.auto.setEnabled(a.id, true);
  await ctx.auto.setEnabled(b.id, true);
  await ctx.auto.tick();
  assert.equal(ctx.produced, 0, "video lama tidak diproses massal");
  const status = ctx.auto.status();
  assert.equal(status.rules.length, 2);
  assert.ok(status.rules.every((r) => r.lastCheckedAt));
});
