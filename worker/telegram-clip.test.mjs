import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifySource, createTelegramClip, handleTelegramClip, loadBotSecret, SECRET_HEADER } from "./telegram-clip.mjs";
import { DEFAULTS, applyPatch, createSettingsStore } from "./telegram-clip-settings.mjs";
import { applyRenderSettings, createClipProducer, planParts } from "./telegram-clip-produce.mjs";
import { handleAutomation, isAuthorized } from "./automation-http.mjs";
import { parseEnvText } from "./manypage.mjs";

const LINK = "https://urusstreaming.online/v/tesLink01";
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const SECRET = "rahasia-uji-bot-123456";
const WRITE_TOOLS = ["manypage_validate_post", "manypage_create_draft", "manypage_prepare_schedule", "manypage_schedule_post"];

function setup({ dryRun = false, clips = 2, fail = {}, produceError = null, dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgc-")) } = {}) {
  const ctx = { dir, calls: [], removed: [], produced: [], clock: Date.parse("2026-12-29T17:00:00+07:00") };
  const settingsStore = createSettingsStore(path.join(dir, "settings.json"));
  ctx.settingsStore = settingsStore;
  ctx.make = () =>
    createTelegramClip({
      dir,
      publicBase: "https://worker.example",
      settingsStore,
      now: () => ctx.clock,
      dryRun,
      produce: async ({ settings, onProgress }) => {
        ctx.produced.push(settings);
        onProgress("Mengunduh video", 10);
        if (produceError) throw new Error(produceError);
        return {
          jobId: "klip-1",
          videoTitle: "Video Uji",
          streamingLink: LINK,
          clips: Array.from({ length: clips }, (_, i) => {
            const filePath = path.join(dir, `src-${i}.mp4`);
            fs.writeFileSync(filePath, `klip ${i}`);
            return { clipId: `clip-${i + 1}`, title: `Momen ${i + 1}`, excerpt: "", filePath };
          }),
        };
      },
      caption: async ({ clipTitle }) => `Judul Gemini ${clipTitle}`,
      client: {
        async callTool(name, args) {
          ctx.calls.push({ name, args });
          if (fail[name]) throw new Error(fail[name]);
          if (name === "manypage_list_channels") {
            return { channels: [{ id: "c1", name: "Akun IG", platformType: "instagram", isConnected: true }, { id: "c2", name: "Akun FB", platformType: "facebook", isConnected: true }, { id: "c3", name: "Putus", platformType: "tiktok", isConnected: false }] };
          }
          if (name === "manypage_validate_post") return { isValid: true };
          if (name === "manypage_create_draft") return { draftId: `d${ctx.calls.length}` };
          return { success: true };
        },
      },
      removeClipFiles: (x) => ctx.removed.push(x),
      geminiSummary: () => ({ tokens: 10, billing: "belum_diverifikasi" }),
    });
  ctx.service = ctx.make();
  ctx.writes = () => ctx.calls.filter((c) => WRITE_TOOLS.includes(c.name));
  ctx.media = () => (fs.existsSync(path.join(dir, "media")) ? fs.readdirSync(path.join(dir, "media")) : []);
  return ctx;
}

async function ready(ctx, extra = {}) {
  const job = ctx.service.startJob({ url: YT, ...extra });
  await ctx.service.idle();
  return ctx.service.getJob(job.id);
}

test("classifySource hanya menerima YouTube dan Google Drive", () => {
  assert.equal(classifySource(YT).type, "youtube");
  assert.equal(classifySource("https://drive.google.com/file/d/abcdefghij123/view").type, "gdrive");
  for (const bad of ["dQw4w9WgXcQ", "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ", "file:///c:/x.mp4", "https://contoh.com/a.mp4"]) {
    assert.throws(() => classifySource(bad), /link|Link/);
  }
});

test("pengaturan: default, validasi rentang, tersimpan, nilai rusak diabaikan", () => {
  const ctx = setup();
  assert.deepEqual(ctx.settingsStore.read().settings, { ...DEFAULTS });
  assert.equal(ctx.settingsStore.read().updatedAt, null);
  assert.throws(() => applyPatch(DEFAULTS, { jumlahKlip: 16 }), /1-15/);
  assert.throws(() => applyPatch(DEFAULTS, { durasiTarget: 5 }), /15-300/);
  assert.throws(() => applyPatch(DEFAULTS, { rasio: "3:2" }), /Rasio/);
  assert.equal(applyPatch(DEFAULTS, { jumlahKlip: "4", asing: 1 }).jumlahKlip, 4);
  assert.equal("asing" in applyPatch(DEFAULTS, { asing: 1 }), false);
  ctx.service.saveSettings({ rasio: "1:1", subtitle: false });
  assert.equal(ctx.make().getSettings().settings.rasio, "1:1");
  fs.writeFileSync(path.join(ctx.dir, "settings.json"), JSON.stringify({ settings: { rasio: "x", jumlahKlip: 3 } }));
  const read = ctx.settingsStore.read().settings;
  assert.equal(read.rasio, "9:16");
  assert.equal(read.jumlahKlip, 3);
});

test("job: klip siap dengan caption link + judul Gemini, pengaturan jadi default, requestId idempoten", async () => {
  const ctx = setup();
  const job = await ready(ctx, { settings: { jumlahKlip: 2 }, requestId: "sesi-1" });
  assert.equal(job.status, "done");
  assert.equal(job.percent, 100);
  assert.equal(job.clips[0].caption, `${LINK}\nJudul Gemini Momen 1`);
  assert.equal(ctx.settingsStore.read().settings.jumlahKlip, 2);
  assert.equal(ctx.service.startJob({ url: YT, requestId: "sesi-1" }).id, job.id);
  assert.equal(ctx.media().length, 2);
});

test("mode potong mempertahankan judul Part", async () => {
  const ctx = setup({ clips: 1 });
  const job = await ready(ctx, { settings: { mode: "potong" } });
  assert.equal(job.clips[0].title, "Momen 1");
});

test("job gagal memberi pesan error dan tidak meninggalkan media", async () => {
  const ctx = setup({ produceError: "Unduh gagal." });
  const job = await ready(ctx);
  assert.equal(job.status, "error");
  assert.match(job.error, /Unduh gagal/);
  assert.equal(ctx.media().length, 0);
});

test("akun: hanya yang terhubung", async () => {
  const ctx = setup();
  assert.deepEqual((await ctx.service.accounts()).map((a) => a.name), ["Akun IG", "Akun FB"]);
});

test("posting wajib konfirmasi; dry-run tidak memanggil tool tulis dan file disimpan", async () => {
  const ctx = setup();
  const job = await ready(ctx);
  await assert.rejects(ctx.service.post(job.id, { channelIds: ["c1"], mode: "now" }), /konfirmasi/);
  await ctx.service.post(job.id, { channelIds: ["c1", "c2"], mode: "now", confirmed: true, dryRun: true });
  await ctx.service.idle();
  const after = ctx.service.getJob(job.id);
  assert.equal(ctx.writes().length, 0);
  assert.equal(after.posting.dryRun, true);
  assert.equal(after.posting.accounts[0].scheduled, 2);
  assert.equal(ctx.media().length, 2);
  assert.equal(ctx.removed.length, 0);
});

test("dry-run lewat env worker tetap berlaku walau permintaan tidak memintanya", async () => {
  const ctx = setup({ dryRun: true });
  const job = await ready(ctx);
  await ctx.service.post(job.id, { channelIds: ["c1"], mode: "auto", confirmed: true, dryRun: false });
  await ctx.service.idle();
  assert.equal(ctx.writes().length, 0);
});

test("posting sekarang: draft + jadwal per klip, akun putus dilaporkan gagal, file dihapus", async () => {
  const ctx = setup();
  const job = await ready(ctx);
  await ctx.service.post(job.id, { channelIds: ["c1", "c3"], mode: "now", confirmed: true });
  await ctx.service.idle();
  const scheduled = ctx.calls.filter((c) => c.name === "manypage_schedule_post");
  assert.equal(scheduled.length, 2);
  assert.deepEqual(scheduled[0].args.channelIds, ["c1"]);
  assert.equal(scheduled[0].args.postTime, "2026-12-29T17:05:00");
  assert.equal(scheduled[1].args.postTime, "2026-12-29T17:07:00");
  const draft = ctx.calls.find((c) => c.name === "manypage_create_draft");
  assert.match(draft.args.imageUrl, /^https:\/\/worker\.example\/media\/telegram\/[a-f0-9]{32}\.mp4$/);
  const [ig, putus] = ctx.service.getJob(job.id).posting.accounts;
  assert.equal(ig.ok, true);
  assert.equal(ig.scheduled, 2);
  assert.equal(putus.ok, false);
  assert.match(putus.error, /tidak terhubung/);
  assert.equal(ctx.media().length, 0);
  assert.equal(ctx.removed.length, 2);
  await assert.rejects(ctx.service.post(job.id, { channelIds: ["c1"], mode: "now", confirmed: true }), /sudah dijadwalkan/);
});

test("jadwal otomatis: slot berjarak interval dan tidak bertabrakan", async () => {
  const ctx = setup();
  const job = await ready(ctx);
  await ctx.service.post(job.id, { channelIds: ["c1"], mode: "auto", confirmed: true });
  await ctx.service.idle();
  const times = ctx.calls.filter((c) => c.name === "manypage_schedule_post").map((c) => c.args.postTime);
  assert.equal(new Set(times).size, 2);
  assert.equal(Date.parse(`${times[1]}+07:00`) - Date.parse(`${times[0]}+07:00`), 60 * 60_000);
});

test("dua permintaan posting bersamaan hanya berjalan sekali", async () => {
  const ctx = setup({ clips: 1 });
  const job = await ready(ctx);
  const body = { channelIds: ["c1"], mode: "now", confirmed: true };
  await Promise.all([ctx.service.post(job.id, body), ctx.service.post(job.id, body)]);
  await ctx.service.idle();
  assert.equal(ctx.calls.filter((c) => c.name === "manypage_create_draft").length, 1);
});

test("penolakan jelas: file disimpan dan bisa dicoba lagi; timeout: needs_check tanpa ulang", async () => {
  const rejected = setup({ clips: 1, fail: { manypage_schedule_post: "ManyPage: jadwal ditolak" } });
  const a = await ready(rejected);
  await rejected.service.post(a.id, { channelIds: ["c1"], mode: "now", confirmed: true });
  await rejected.service.idle();
  assert.equal(rejected.service.getJob(a.id).posting.accounts[0].failed, 1);
  assert.equal(rejected.media().length, 1);

  const timeout = setup({ clips: 1, fail: { manypage_schedule_post: "Brankas MCP tidak merespons (timeout)." } });
  const b = await ready(timeout);
  await timeout.service.post(b.id, { channelIds: ["c1"], mode: "now", confirmed: true });
  await timeout.service.idle();
  assert.equal(timeout.service.getJob(b.id).posting.accounts[0].needsCheck, 1);
  assert.equal(timeout.media().length, 1);
  await assert.rejects(timeout.service.post(b.id, { channelIds: ["c1"], mode: "now", confirmed: true }), /sudah dijadwalkan/);
});

test("batal menghapus media; restart menandai job yang terputus", async () => {
  const ctx = setup();
  const job = await ready(ctx);
  assert.equal(ctx.service.cancel(job.id).status, "cancelled");
  assert.equal(ctx.media().length, 0);
  const state = JSON.parse(fs.readFileSync(path.join(ctx.dir, "jobs.json"), "utf-8"));
  state.jobs[0].status = "running";
  fs.writeFileSync(path.join(ctx.dir, "jobs.json"), JSON.stringify(state));
  assert.equal(ctx.make().getJob(job.id).status, "error");
});

test("restart saat posting: klip yang sedang dikirim jadi needs_check, yang baru mulai dibuang", async () => {
  const ctx = setup({ clips: 1 });
  const job = await ready(ctx);
  const file = path.join(ctx.dir, "jobs.json");
  const state = JSON.parse(fs.readFileSync(file, "utf-8"));
  state.jobs[0].posting = { status: "starting", mode: "now", channels: [] };
  fs.writeFileSync(file, JSON.stringify(state));
  assert.equal(ctx.make().getJob(job.id).posting, null);

  state.jobs[0].posting = { status: "running", mode: "now", done: 0, total: 1, channels: [{ id: "c1", name: "Akun IG", platform: "instagram" }] };
  state.jobs[0].clips[0].status = "scheduling";
  fs.writeFileSync(file, JSON.stringify(state));
  const service = ctx.make();
  assert.equal(service.getJob(job.id).posting.accounts[0].needsCheck, 1);
  await assert.rejects(service.post(job.id, { channelIds: ["c1"], mode: "now", confirmed: true }), /sudah dijadwalkan/);
  assert.equal(ctx.writes().length, 0);
});

test("endpoint integrasi: tanpa/salah secret 401 sebelum body dibaca; benar 200", async () => {
  const ctx = setup();
  let reads = 0;
  const call = (method, route, header, body) =>
    handleTelegramClip({
      req: { method, headers: header === undefined ? {} : { [SECRET_HEADER]: header } },
      pathname: `/api/integration/telegram-clip/${route}`,
      service: ctx.service,
      secret: SECRET,
      isAuthorized,
      readJsonBody: async () => (reads++, body),
    });
  for (const header of [undefined, "", "salah-salah-salah-1234"]) {
    for (const [method, route] of [["GET", "settings"], ["POST", "jobs"], ["GET", "accounts"]]) {
      assert.equal((await call(method, route, header, { url: YT })).status, 401);
    }
  }
  assert.equal(reads, 0);
  assert.equal(ctx.calls.length, 0);
  const settings = await call("GET", "settings", SECRET);
  assert.equal(settings.status, 200);
  assert.ok(settings.body.options.length > 10);
  assert.equal(settings.body.gemini.billing, "belum_diverifikasi");
  assert.equal((await call("POST", "settings", SECRET, { settings: { jumlahKlip: 99 } })).status, 400);
  const made = await call("POST", "jobs", SECRET, { url: YT });
  assert.equal(made.status, 200);
  await ctx.service.idle();
  assert.equal((await call("GET", `jobs/${made.body.job.id}`, SECRET)).body.job.status, "done");
  assert.equal((await call("GET", "jobs/tg-000000000000", SECRET)).status, 404);
});

test("secret kosong di server selalu menolak; dibaca dari env atau berkas", () => {
  assert.equal(isAuthorized("", ""), false);
  assert.equal(loadBotSecret({ envPath: "tidak-ada", env: {}, parse: parseEnvText }), "");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tgs-")), ".env.local");
  fs.writeFileSync(file, `URUS_CLIP_BOT_SECRET=${SECRET}\n`);
  assert.equal(loadBotSecret({ envPath: file, env: {}, parse: parseEnvText }), SECRET);
});

test("web membaca/menulis pengaturan yang sama lewat clip-settings (kunci otomatisasi)", async () => {
  const ctx = setup();
  const key = "kunci-otomatisasi-uji-123";
  const call = (method, header, body) =>
    handleAutomation({
      req: { method, headers: { "x-urus-klip-automation-key": header } },
      pathname: "/api/automation/clip-settings",
      clipSettings: ctx.settingsStore,
      key,
      readJsonBody: async () => body,
    });
  assert.equal((await call("GET", "salah")).status, 401);
  assert.equal((await call("POST", key, { settings: { rasio: "1:1" } })).status, 400);
  assert.equal((await call("POST", key, { confirmed: true, settings: { rasio: "1:1" } })).status, 200);
  assert.equal((await call("GET", key)).body.settings.rasio, "1:1");
});

test("produce: urutan analisis -> versi lengkap -> render dengan pengaturan", async () => {
  const jobs = new Map();
  const order = [];
  const produce = createClipProducer({
    jobsDir: "C:/jobs",
    jobs,
    saveJob: () => {},
    newJobId: () => "klip-x",
    analyze: async (p) => {
      order.push(["analyze", p]);
      const job = { id: p.jobId, status: "ready", meta: { title: "Siaran", duration: 700 }, highlights: [{ id: "clip-1", score: 10 }, { id: "clip-2", score: 90, excerpt: "x" }] };
      jobs.set(job.id, job);
      return job;
    },
    ensureStreaming: async () => (order.push(["stream"]), { link: LINK }),
    buildClips: (job, ids) => ids.map((id) => ({ id, title: job.highlights.find((h) => h.id === id)?.title || id })),
    render: async (id, clips, music) => {
      order.push(["render", clips, music]);
      return { job: jobs.get(id), newClips: clips.map((c) => ({ ...c, fileName: `${c.id}.mp4` })) };
    },
  });
  const out = await produce({ url: YT, sourceType: "youtube", settings: { ...DEFAULTS, jumlahKlip: 1, subtitle: false, rasio: "1:1", musik: true }, onProgress: () => {} });
  assert.deepEqual(out.clips.map((c) => c.clipId), ["clip-2"]);
  assert.deepEqual(order.map((o) => o[0]), ["analyze", "stream", "render"]);
  assert.equal(order[2][1][0].subtitleEnabled, false);
  assert.equal(order[2][1][0].ratio, "1:1");
  assert.deepEqual(order[2][2], { musicEnabled: true, musicMode: "auto_niche" });

  order.length = 0;
  const parts = await produce({ url: YT, sourceType: "youtube", settings: { ...DEFAULTS, mode: "potong" }, onProgress: () => {} });
  assert.equal(order[0][1].aiEnabled, false);
  assert.deepEqual(parts.clips.map((c) => c.clipId), ["part-001", "part-003"]);
  assert.match(parts.clips[1].title, /Part 3/);
});

test("planParts dan applyRenderSettings", () => {
  assert.equal(planParts(900, { durasiPart: 180, lewatiGenap: false, maksPart: 2 }, "V").length, 2);
  assert.equal(applyRenderSettings([{}], { ...DEFAULTS, formatJudul: "none" })[0].showTitle, false);
});
