// Versi lengkap diunggah di latar: unggah paralel + retry, render/kirim tidak menunggu, sumber aman.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJobStreaming, createStreamingClient, dropSourceIfDone, isSourceBusy, mustHoldSource, watchStreaming } from "./streaming.mjs";
import { runRetentionCleanup, saveRetentionSettings } from "./retention.mjs";
import { createClipProducer } from "./telegram-clip-produce.mjs";
import { createPotongProducer } from "./telegram-potong.mjs";
import { createTelegramClip } from "./telegram-clip.mjs";
import { DEFAULTS, createSettingsStore } from "./telegram-clip-settings.mjs";
import { createBotFlow } from "../bot/flow.mjs";
import { createStore } from "../bot/store.mjs";

const LINK = "https://urusstreaming.online/v/tesLink01";
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const TOKEN = "token-rahasia-uji";
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uk-bg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const gate = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
const until = async (check) => {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail("kondisi tidak tercapai");
};

/** Urus Streaming tiruan dengan unggahan multipart 10 bagian @4 byte. */
function multipartWorld(t, { put = () => 200, sign = () => 200, completeFails = 0, partTimeoutMs, partSize = 4 } = {}) {
  const dir = tmp(t);
  const file = path.join(dir, "source.mp4");
  fs.writeFileSync(file, "a".repeat(40));
  const world = { file, signs: [], puts: [], logs: [], inits: 0, completes: 0, active: 0, peak: 0 };
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    if (href.startsWith("https://urusstreaming.online/v/")) return new Response("Tonton video di Urus Streaming");
    if (href.startsWith("https://media.example/")) {
      const n = Number(new URL(href).searchParams.get("part"));
      world.puts.push({ n, url: href, size: init.body.length });
      world.peak = Math.max(world.peak, ++world.active);
      try {
        await new Promise((r) => setTimeout(r, 5));
        const status = put(n, world.puts.filter((p) => p.n === n).length);
        if (status === "hang") {
          // Server menggantung: hanya batas waktu yang bisa menghentikannya.
          const keepAlive = setInterval(() => {}, 1000);
          await new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))).finally(() => clearInterval(keepAlive));
        }
        return new Response("", { status });
      } finally {
        world.active -= 1;
      }
    }
    const body = JSON.parse(init.body || "{}");
    if (href.endsWith("/import-init")) {
      world.inits += 1;
      return Response.json({ uploadId: "up1", mode: "multipart", partSize, partsCount: 10 });
    }
    if (href.endsWith("/import-part")) {
      world.signs.push(body.partNumber);
      const status = sign(body.partNumber, world.signs.filter((n) => n === body.partNumber).length);
      if (status !== 200) return Response.json({ error: "ditolak" }, { status });
      return Response.json({ url: `https://media.example/put?part=${body.partNumber}&sig=rahasia${world.signs.length}` });
    }
    if (!body.uploadId) return Response.json({ error: "tidak ada" }, { status: 404 });
    if (++world.completes <= completeFails) return Response.json({ error: "gangguan" }, { status: 502 });
    return Response.json({ code: "tesLink01", link: LINK });
  };
  world.client = createStreamingClient({
    getConfig: () => ({ configured: true, token: TOKEN, base: "https://urusstreaming.online" }),
    fetchImpl,
    sleep: async () => {},
    log: (line) => world.logs.push(line),
    ...(partTimeoutMs ? { partTimeoutMs } : {}),
  });
  world.run = (extra = {}) => world.client.ensureFullVideo({ originRef: "yt:dQw4w9WgXcQ", filePath: file, title: "V", ...extra });
  return world;
}

test("unggah paralel maksimal 3, progres per bagian, log tanpa token/URL, tanpa unggah ganda", async (t) => {
  const w = multipartWorld(t);
  const progress = [];
  const [a, b] = await Promise.all([w.run({ onProgress: (p) => progress.push(p.done) }), w.run()]);
  assert.equal(a.link, LINK);
  assert.equal(b.link, LINK);
  assert.equal(w.inits, 1);
  assert.equal(w.puts.length, 10);
  assert.equal(w.peak, 3);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(w.logs.length, 10);
  assert.doesNotMatch(w.logs.join("\n"), /token-rahasia|rahasia\d|https?:/);
});

test("retry: 5xx, URL kedaluwarsa, tanda tangan 503, dan batas waktu memakai URL baru", async (t) => {
  const w = multipartWorld(t, {
    partTimeoutMs: 40,
    put: (n, attempt) => (attempt > 1 ? 200 : n === 2 ? 500 : n === 3 ? 403 : n === 4 ? "hang" : 200),
    sign: (n, attempt) => (n === 5 && attempt === 1 ? 503 : 200),
    completeFails: 1,
  });
  assert.equal((await w.run()).link, LINK);
  for (const n of [2, 3, 4]) {
    const urls = w.puts.filter((p) => p.n === n).map((p) => p.url);
    assert.equal(urls.length, 2);
    assert.notEqual(urls[0], urls[1]);
  }
  assert.equal(w.signs.filter((n) => n === 5).length, 2);
  assert.equal(w.completes, 2);
});

for (const [name, options, pattern, tries] of [
  ["401 saat minta URL", { sign: () => 401 }, /Token worker.*HTTP 401/, 1],
  ["403 terus dari media", { put: () => 403 }, /ditolak.*HTTP 403/, 2],
  ["402", { put: () => 402 }, /Kuota.*HTTP 402/, 1],
  ["413", { put: () => 413 }, /terlalu besar.*HTTP 413/, 1],
  ["5xx terus", { put: () => 502 }, /gangguan.*HTTP 502/, 4],
]) {
  test(`gagal jelas tanpa retry tak terbatas: ${name}`, async (t) => {
    const w = multipartWorld(t, options);
    const err = await w.run().then(() => assert.fail("harus gagal"), (e) => e);
    assert.match(err.message, pattern);
    assert.doesNotMatch(err.message, /token-rahasia|media\.example/);
    assert.ok(Math.max(...[1, 2, 3].map((n) => w.signs.filter((x) => x === n).length)) <= tries);
    assert.ok(w.signs.length <= tries * 3, "bagian berikutnya tidak diteruskan");
    assert.equal(w.completes, 0);
    assert.equal(w.active, 0, "tidak ada PUT tersisa saat fungsi selesai");
  });
}

test("bagian melebihi batas body Cloudflare ditolak", async (t) => {
  const w = multipartWorld(t, { partSize: 100 * 1024 * 1024 });
  await assert.rejects(w.run(), /melebihi batas/);
  assert.equal(w.puts.length, 0);
});

function sourceJob(t, extra = {}) {
  const root = tmp(t);
  const jobDir = path.join(root, "jobs", "klip-bg");
  fs.mkdirSync(jobDir, { recursive: true });
  const sourcePath = path.join(jobDir, "source.mp4");
  fs.writeFileSync(sourcePath, "sumber");
  const old = new Date(Date.now() - 10 * 24 * 60 * 60_000);
  fs.utimesSync(sourcePath, old, old);
  return { root, job: { id: "klip-bg", status: "rendering", sourceType: "gdrive", sourcePath, progress: 40, stage: "Merender", ...extra } };
}

for (const sourceType of ["gdrive", "youtube"]) {
  test(`sumber ${sourceType} baru dihapus setelah unggahan DAN render selesai`, async (t) => {
    const { root, job } = sourceJob(t, { sourceType });
    const upload = gate();
    let calls = 0;
    const run = createJobStreaming({ saveJob: () => {} });
    const task = run(job, async (onProgress) => {
      calls += 1;
      onProgress({ bytes: 1, size: 2 });
      return upload.promise;
    });
    assert.equal(run(job, async () => assert.fail("unggah ganda")), task);
    assert.equal(mustHoldSource(job), true);
    assert.equal(isSourceBusy(job.id), true);
    assert.equal(job.progress, 40, "progres render tidak ditimpa unggahan");
    assert.equal(job.streamingProgress, 50);

    Object.assign(job, { status: "done", deleteSourceAfterSave: true });
    assert.equal(dropSourceIfDone(job, () => {}), false);
    const settingsPath = path.join(root, "retention.json");
    saveRetentionSettings(settingsPath, { retentionMinutes: 10 });
    runRetentionCleanup({ jobsDir: path.join(root, "jobs"), settingsPath, jobsMap: new Map([[job.id, job]]) });
    assert.equal(fs.existsSync(job.sourcePath), true);

    upload.resolve({ link: LINK, code: "tesLink01" });
    await task;
    await until(() => !fs.existsSync(job.sourcePath));
    assert.equal(job.streamingStatus, "saved");
    assert.equal(job.deleteSourceAfterSave, false);
    assert.equal(calls, 1);
  });
}

test("unggahan selesai saat render masih jalan: sumber tetap ada sampai render selesai", async (t) => {
  const { job } = sourceJob(t, { deleteSourceAfterSave: true });
  await createJobStreaming({ saveJob: () => {} })(job, async () => ({ link: LINK }));
  assert.equal(fs.existsSync(job.sourcePath), true);
  job.status = "done";
  assert.equal(dropSourceIfDone(job, () => {}), true);
  assert.equal(fs.existsSync(job.sourcePath), false);
});

test("unggahan gagal: sumber dipertahankan", async (t) => {
  const { job } = sourceJob(t, { status: "done", deleteSourceAfterSave: true });
  await assert.rejects(createJobStreaming({ saveJob: () => {} })(job, async () => Promise.reject(new Error("putus"))), /putus/);
  assert.equal(dropSourceIfDone(job, () => {}), false);
  assert.equal(fs.existsSync(job.sourcePath), true);
  assert.equal(job.streamingError, "putus");
});

test("produce: render dimulai dan selesai sebelum unggahan selesai", async () => {
  const jobs = new Map();
  const upload = gate();
  const order = [];
  const produce = createClipProducer({
    jobsDir: "C:/jobs",
    jobs,
    saveJob: () => {},
    newJobId: () => "klip-x",
    analyze: async (p) => {
      const job = { id: p.jobId, status: "ready", meta: { duration: 60 }, highlights: [{ id: "clip-1", score: 1 }] };
      jobs.set(job.id, job);
      return job;
    },
    ensureStreaming: () => (order.push("upload"), upload.promise),
    buildClips: (job, ids) => ids.map((id) => ({ id })),
    render: async (id, clips) => (order.push("render"), { job: jobs.get(id), newClips: clips.map((c) => ({ ...c, fileName: `${c.id}.mp4` })) }),
  });
  const out = await produce({ url: YT, sourceType: "youtube", settings: { ...DEFAULTS, jumlahKlip: 1 }, onProgress: () => {} });
  assert.deepEqual(order, ["upload", "render"]);
  assert.equal(out.streamingLink, null);
  assert.equal(out.streaming.result, null);
  upload.resolve({ link: LINK });
  assert.equal((await out.streaming.done).link, LINK);
});

test("Urus Potong: pemotongan berjalan walau unggahan belum selesai atau gagal", async (t) => {
  const upload = gate();
  const fetchImpl = async (url) => {
    const { pathname } = new URL(url);
    const done = { status: "done", parts: [{ index: 1, filename: "part-001.mp4" }] };
    if (pathname === "/api/info") return Response.json({ info: { title: "V" } });
    if (pathname === "/api/split") return Response.json({ jobId: "job-1", job: done });
    return new Response("isi");
  };
  const produce = createPotongProducer({ dir: path.join(tmp(t), "src"), base: "http://potong.test", fetchImpl, ensureStreaming: () => upload.promise });
  const out = await produce({ url: YT, settings: DEFAULTS, onProgress: () => {} });
  assert.equal(out.clips.length, 1);
  assert.equal(out.streamingLink, null);
  upload.reject(new Error("putus"));
  assert.deepEqual(await out.streaming.done, { link: null, error: "putus" });
});

function clipService(t, upload) {
  const dir = tmp(t);
  const calls = [];
  const options = {
    dir,
    publicBase: "https://worker.example",
    settingsStore: createSettingsStore(path.join(dir, "settings.json")),
    produce: async () => {
      const filePath = path.join(dir, "src.mp4");
      fs.writeFileSync(filePath, "klip");
      return { jobId: "klip-1", videoTitle: "V", streamingLink: null, streaming: watchStreaming(() => upload.promise), clips: [{ clipId: "c1", title: "Momen", filePath }] };
    },
    caption: async ({ clipTitle }) => clipTitle,
    client: {
      async callTool(name) {
        calls.push(name);
        if (name === "manypage_list_channels") return { channels: [{ id: "c1", name: "IG", platformType: "instagram", isConnected: true }] };
        return { isValid: true, draftId: "d1" };
      },
    },
  };
  const service = createTelegramClip(options);
  const body = { channelIds: ["c1"], mode: "now", confirmed: true };
  return { service, calls, body, restart: () => createTelegramClip(options) };
}

test("klip siap sebelum unggahan selesai; posting ditahan; caption diperbarui setelah berhasil", async (t) => {
  const upload = gate();
  const { service, calls, body } = clipService(t, upload);
  const { id } = service.startJob({ url: YT });
  await until(() => service.getJob(id).status === "done");
  let job = service.getJob(id);
  assert.equal(job.streamingStatus, "saving");
  assert.match(job.clips[0].caption, /^Momen\n.*masih diunggah/);
  assert.ok(service.clipFile(id, "c1"));
  await assert.rejects(service.post(id, body), /Posting ditahan.*masih diunggah/);
  assert.equal(calls.includes("manypage_create_draft"), false);

  upload.resolve({ link: LINK });
  await service.idle();
  job = service.getJob(id);
  assert.equal(job.streamingLink, LINK);
  assert.equal(job.clips[0].caption, `${LINK}\nMomen`);
  await service.post(id, body);
  await service.idle();
  assert.equal(calls.includes("manypage_schedule_post"), true);
});

test("unggahan gagal: klip tetap ada dengan peringatan, posting ditahan", async (t) => {
  const upload = gate();
  const { service, body } = clipService(t, upload);
  const { id } = service.startJob({ url: YT });
  await until(() => service.getJob(id).status === "done");
  upload.reject(new Error("Unggah video gagal. Server gangguan (HTTP 502)."));
  await service.idle();
  const job = service.getJob(id);
  assert.equal(job.status, "done");
  assert.equal(job.streamingStatus, "failed");
  assert.match(job.warning, /^Versi lengkap gagal disimpan ke Urus Streaming: .*HTTP 502\)\. Klip tetap dibuat\.$/);
  assert.ok(job.clips[0].caption.includes(job.warning));
  assert.ok(service.clipFile(id, "c1"));
  await assert.rejects(service.post(id, body), /Posting ditahan.*HTTP 502/);
});

test("worker restart saat unggahan berjalan: klip tetap ada, status gagal yang jelas", async (t) => {
  const { service, restart } = clipService(t, gate());
  const { id } = service.startJob({ url: YT });
  await until(() => service.getJob(id).status === "done");
  const job = restart().getJob(id);
  assert.equal(job.streamingStatus, "failed");
  assert.match(job.warning, /dimulai ulang/);
});

for (const [name, outcome, expected] of [
  ["berhasil", { streamingStatus: "saved", streamingLink: LINK }, /Versi lengkap sudah tersimpan:\n.*tesLink01/],
  ["gagal", { streamingStatus: "failed", warning: "Versi lengkap gagal disimpan ke Urus Streaming: putus. Klip tetap dibuat." }, /gagal disimpan.*putus/],
]) {
  test(`bot: klip dikirim dulu, lalu kabar versi lengkap ${name}`, async (t) => {
    const dir = tmp(t);
    const store = createStore(dir);
    store.useBot("1");
    const sent = [];
    let finished = false;
    const job = () => ({ status: "done", streamingStatus: "saving", clips: [{ id: "c1", caption: "Momen" }], ...(finished ? outcome : {}) });
    const flow = createBotFlow({
      tg: {
        call: async (method, payload) => (sent.push(payload.text || method), { message_id: 1 }),
        sendVideo: async () => sent.push("VIDEO"),
      },
      worker: { job: async () => job(), accounts: async () => [], download: async (j, c, file) => (fs.writeFileSync(file, "x"), 1) },
      store,
      allow: { has: () => true },
      tmpDir: dir,
      pollMs: 5,
    });
    const s = store.create({ chatId: 1, userId: "1", jobId: "tg-1", stage: "sending", sent: [], selected: [], accounts: [] });
    flow.resume();
    await until(() => s.stage === "pick");
    assert.ok(sent.includes("VIDEO"), "klip terkirim selagi unggahan berjalan");
    assert.equal(s.awaitStreaming, true);
    finished = true;
    await flow.idle();
    assert.equal(sent.filter((x) => expected.test(x)).length, 1);
    assert.equal(s.awaitStreaming, false);
  });
}
