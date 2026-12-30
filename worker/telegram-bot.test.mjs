import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createTelegramBot, handleBotHost, PAIRING_TTL_MS } from "./telegram-bot.mjs";
import { createPotongProducer } from "./telegram-potong.mjs";
import { SPEC, createSettingsStore } from "./telegram-clip-settings.mjs";
import { SECRET_HEADER, createTelegramClip, handleTelegramClip } from "./telegram-clip.mjs";
import { handleAutomation, isAuthorized, serveMedia, KEY_HEADER } from "./automation-http.mjs";
import { createHost } from "../bot/host.mjs";
import { createTelegram } from "../bot/telegram.mjs";
import { createWorkerClient } from "../bot/worker-client.mjs";
import { TRANSIT_PURPOSE, deriveKey, open, seal } from "../bot/secure.mjs";

const TOKEN = "123456789:AAtoken_uji_rahasia_0123456789abcdefg";
const SECRET = "rahasia-bersama-uji-1234567890";
const KEY = "kunci-otomatisasi-uji-1234567890";
const LINK = "https://urusstreaming.online/v/abc123def";
const YT = "https://youtu.be/dQw4w9WgXcQ";
const OWNER = { id: 111111, username: "pemilik", first_name: "Pemilik" };
const STRANGER = { id: 999999, username: "orangasing", first_name: "Asing" };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "uk-bot-"));
const json = (body) => ({ json: async () => body });

function getMeFetch({ username = "UrusKlipUji_bot", webhook = "" } = {}) {
  return async (url) =>
    json(url.endsWith("/getMe") ? { ok: true, result: { id: 42, is_bot: true, username } } : { ok: true, result: { url: webhook } });
}

function makeBot(extra = {}) {
  const dir = tmp();
  const ctx = { dir, clock: Date.parse("2026-12-29T13:00:00Z") };
  ctx.make = (more = {}) =>
    createTelegramBot({
      dir,
      keyPath: path.join(dir, "secrets", "tg.key"),
      env: {},
      settingsStore: createSettingsStore(path.join(dir, "settings.json")),
      fetchImpl: getMeFetch(),
      now: () => ctx.clock,
      ...extra,
      ...more,
    });
  ctx.bot = ctx.make();
  return ctx;
}

test("token tersimpan terenkripsi dan tidak pernah dikembalikan", async () => {
  const ctx = makeBot();
  const saved = await ctx.bot.saveToken(TOKEN);
  assert.equal(saved.connected, true);
  assert.equal(saved.botUsername, "UrusKlipUji_bot");
  const disk = fs.readFileSync(path.join(ctx.dir, "config.json"), "utf-8");
  for (const output of [disk, JSON.stringify(saved), JSON.stringify(ctx.bot.status()), JSON.stringify(ctx.bot.summary()), JSON.stringify(await ctx.bot.test())]) {
    assert.equal(output.includes(TOKEN), false);
    assert.equal(output.includes("AAtoken_uji"), false);
  }
  // Host menerimanya terenkripsi dengan rahasia bersama.
  const cfg = ctx.bot.hostConfig({ botSecret: SECRET });
  assert.equal(JSON.stringify(cfg).includes("AAtoken_uji"), false);
  assert.equal(open(cfg.token, deriveKey(SECRET, TRANSIT_PURPOSE)), TOKEN);
  assert.throws(() => open(cfg.token, deriveKey("rahasia-lain-1234567890", TRANSIT_PURPOSE)));
  // Tahan restart.
  assert.equal(ctx.make().status().connected, true);
  ctx.bot.disconnect();
  assert.equal(ctx.bot.hostConfig({ botSecret: SECRET }).token, null);
});

test("enkripsi: isi yang diubah ditolak", () => {
  const key = deriveKey(SECRET, "uji");
  const box = seal("halo", key);
  assert.equal(open(box, key), "halo");
  assert.notEqual(seal("halo", key).data + seal("halo", key).iv, box.data + box.iv);
  assert.throws(() => open({ ...box, data: Buffer.from("palsu").toString("base64") }, key));
  assert.throws(() => open({ ...box, tag: Buffer.from("abcd").toString("base64") }, key));
});

test("token salah format, bot terpakai, atau ada webhook ditolak tanpa membocorkan token", async () => {
  await assert.rejects(makeBot().bot.saveToken("bukan-token"), /Format token/);
  await assert.rejects(makeBot({ fetchImpl: getMeFetch({ username: "Urusin1_bot" }) }).bot.saveToken(TOKEN), /layanan lain/);
  await assert.rejects(makeBot({ fetchImpl: getMeFetch({ webhook: "https://x.example/hook" }) }).bot.saveToken(TOKEN), /webhook/);
  await assert.rejects(makeBot({ fetchImpl: async () => json({ ok: false }) }).bot.saveToken(TOKEN), /ditolak Telegram/);
  const broken = makeBot({ fetchImpl: async (url) => Promise.reject(new Error(`gagal ${url}`)) });
  await assert.rejects(broken.bot.saveToken(TOKEN), (err) => !err.message.includes("AAtoken"));
  assert.equal(broken.bot.status().connected, false);
});

test("pairing: sekali pakai, kedaluwarsa, tebakan dibatasi, @username diikat ke ID", async () => {
  const ctx = makeBot();
  assert.throws(() => ctx.bot.createPairing(), /Hubungkan bot/);
  await ctx.bot.saveToken(TOKEN);
  assert.deepEqual(ctx.bot.status().users, []);
  const { code } = ctx.bot.createPairing();
  assert.equal(fs.readFileSync(path.join(ctx.dir, "config.json"), "utf-8").includes(code), false);
  assert.equal(ctx.bot.pair({ code: "SALAH123", userId: 999999 }).paired, false);
  assert.equal(ctx.bot.pair({ code, userId: 111111, username: "pemilik" }).paired, true);
  assert.equal(ctx.bot.pair({ code, userId: 222222 }).paired, false);

  const lama = ctx.bot.createPairing().code;
  ctx.clock += PAIRING_TTL_MS + 1;
  assert.equal(ctx.bot.pair({ code: lama, userId: 222222 }).paired, false);

  const baru = ctx.bot.createPairing().code;
  for (let i = 0; i < 5; i++) ctx.bot.pair({ code: "SALAH123", userId: 333333 });
  assert.equal(ctx.bot.pair({ code: baru, userId: 333333 }).paired, false);

  ctx.bot.addUser({ value: "@Teman_Satu" });
  assert.throws(() => ctx.bot.addUser({ value: "teman_satu" }), /sudah ada/);
  assert.throws(() => ctx.bot.addUser({ value: "a b" }), /user ID/);
  assert.equal(ctx.bot.bind({ userId: 444444, username: "teman_satu" }).allowed, true);
  assert.equal(ctx.bot.bind({ userId: 555555, username: "teman_satu" }).allowed, false);
  const [first] = ctx.bot.status().users;
  ctx.bot.removeUser(first.id);
  assert.equal(ctx.bot.bind({ userId: first.userId, username: "" }).allowed, false);
});

test("panel: tanpa kunci pemilik 401, aksi tulis wajib confirmed, host wajib rahasia", async () => {
  const { bot } = makeBot();
  const admin = (route, method, headers, body) =>
    handleAutomation({ req: { method, headers }, pathname: `/api/automation/${route}`, bot, key: KEY, readJsonBody: async () => body });
  assert.equal((await admin("bot/status", "GET", {})).status, 401);
  assert.equal((await admin("bot/token", "POST", { [KEY_HEADER]: "salah" }, { token: TOKEN, confirmed: true })).status, 401);
  const auth = { [KEY_HEADER]: KEY };
  assert.equal((await admin("bot/token", "POST", auth, { token: TOKEN })).status, 400);
  assert.equal(bot.status().connected, false);
  const ok = await admin("bot/token", "POST", auth, { token: TOKEN, confirmed: true });
  assert.equal(ok.status, 200);
  assert.equal(JSON.stringify(ok.body).includes("AAtoken"), false);
  assert.equal((await admin("bot/users", "POST", auth, { value: "123456", confirmed: true })).body.users.length, 1);
  assert.equal((await admin("bot/disconnect", "POST", auth, {})).status, 400);
  assert.equal((await admin("bot/disconnect", "POST", auth, { confirmed: true })).body.connected, false);
  const host = (headers) =>
    handleBotHost({ req: { method: "POST", headers }, pathname: "/api/integration/telegram-bot/config", bot, secret: SECRET, isAuthorized, readJsonBody: async () => ({}), header: SECRET_HEADER });
  assert.equal((await host({})).status, 401);
  assert.equal((await host({ [SECRET_HEADER]: "salah-salah-salah-salah" })).status, 401);
  assert.equal((await host({ [SECRET_HEADER]: SECRET })).status, 200);
});

/** Worker mini: layanan klip + bot asli di atas HTTP; produksi klip dan ManyPage ditiru. */
async function startWorld(t) {
  const dir = tmp();
  const manyCalls = [];
  const settingsStore = createSettingsStore(path.join(dir, "settings.json"));
  const produced = [];
  // Worker Urus Potong tiruan, dipakai oleh producer Potong yang asli.
  const potongCalls = [];
  const reply = (body) => new Response(JSON.stringify(body));
  const potongFetch = async (url, opts = {}) => {
    const u = new URL(url);
    potongCalls.push(`${opts.method || "GET"} ${u.pathname}${u.search}`);
    const done = { id: "job-1", status: "done", parts: [1, 2].map((i) => ({ index: i, filename: `part-00${i}.mp4` })) };
    if (u.pathname === "/api/info") return reply({ ok: true, info: { title: "Video Potong", duration: 600 } });
    if (u.pathname === "/api/split") {
      potongCalls.push(JSON.parse(opts.body));
      return reply({ ok: true, jobId: "job-1", job: { id: "job-1", status: "processing", percent: 5 } });
    }
    if (u.pathname === "/api/jobs/job-1") return reply({ ok: true, job: done });
    if (u.pathname.startsWith("/api/jobs/job-1/parts/")) return new Response(`isi ${u.pathname.split("/").pop()}`);
    return new Response("{}", { status: 404 });
  };
  const clips = createTelegramClip({
    dir: path.join(dir, "tg"),
    publicBase: "https://worker.example",
    settingsStore,
    geminiSummary: () => ({ tokens: 1234, costIdr: 50, billing: "gratis" }),
    producePotong: createPotongProducer({ dir: path.join(dir, "potong-src"), base: "http://potong.test", fetchImpl: potongFetch, pollMs: 5, ensureStreaming: async () => ({ link: LINK }) }),
    listMusic: () => [{ id: "lagu-1", name: "Lagu Santai" }],
    dryRun: false,
    produce: async ({ settings, onProgress }) => {
      produced.push(settings);
      onProgress("Mengunduh video", 20);
      await new Promise((r) => setTimeout(r, 60));
      onProgress("Memotong klip", 70);
      await new Promise((r) => setTimeout(r, 60));
      return {
        jobId: "klip-1",
        videoTitle: "Video Uji",
        streamingLink: LINK,
        clips: [1, 2].map((n) => {
          const filePath = path.join(dir, `src-${n}.mp4`);
          fs.writeFileSync(filePath, `isi klip ${n}`);
          return { clipId: `clip-${n}`, title: `Momen ${n}`, excerpt: "", filePath };
        }),
      };
    },
    caption: async ({ clipTitle }) => `Judul ${clipTitle}`,
    client: {
      async callTool(name) {
        manyCalls.push(name);
        return { channels: [{ id: "c1", name: "Akun IG", platformType: "instagram", isConnected: true }, { id: "c2", name: "Akun FB", platformType: "facebook", isConnected: true }] };
      },
    },
  });
  const bot = createTelegramBot({ dir: path.join(dir, "bot"), keyPath: path.join(dir, "tg.key"), env: {}, settingsStore, fetchImpl: getMeFetch() });
  const readJsonBody = async (req) => {
    let raw = "";
    for await (const c of req) raw += c;
    return raw ? JSON.parse(raw) : {};
  };
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://x").pathname;
    const r = pathname.startsWith("/api/integration/telegram-bot/")
      ? await handleBotHost({ req, pathname, bot, secret: SECRET, isAuthorized, readJsonBody, header: SECRET_HEADER })
      : await handleTelegramClip({ req, pathname, service: clips, secret: SECRET, isAuthorized, readJsonBody });
    if (r.file) return serveMedia(req, res, r.file);
    res.writeHead(r.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());

  // Telegram tiruan
  const sent = [];
  const queue = [];
  let messageId = 100;
  let updateId = 1;
  const fakeFetch = async (url, opts) => {
    const method = url.split("/").pop();
    if (opts.body instanceof FormData) {
      const form = Object.fromEntries(opts.body.entries());
      form.bytes = await form.video.text();
      sent.push({ method, ...form });
      return json({ ok: true, result: { message_id: ++messageId } });
    }
    const payload = JSON.parse(opts.body || "{}");
    if (method === "getUpdates") return json({ ok: true, result: queue.splice(0) });
    sent.push({ method, ...payload });
    return json({ ok: true, result: { message_id: method === "sendMessage" ? ++messageId : payload.message_id } });
  };

  const worker = createWorkerClient({ base: `http://127.0.0.1:${server.address().port}`, secret: SECRET, retryMs: 5 });
  const makeHost = () =>
    createHost({
      worker,
      secret: SECRET,
      dataDir: path.join(dir, "host"),
      telegram: ({ token }) => createTelegram({ token, fetchImpl: fakeFetch }),
      flowOptions: { pollMs: 10, editGapMs: 0, tmpDir: dir },
      pollSeconds: 0,
    });

  const world = { dir, clips, bot, sent, queue, manyCalls, produced, potongCalls, settingsStore, worker, makeHost, server };
  world.host = makeHost();
  world.push = async (update, host = world.host) => {
    queue.push({ update_id: updateId++, ...update });
    await host.pollOnce();
  };
  world.text = (text, from = OWNER, chat = { id: from.id, type: "private" }) => world.push({ message: { message_id: ++messageId, from, chat, text } });
  world.press = (label, from = OWNER) => {
    // tombol dengan teks tersebut pada pesan terbaru yang memilikinya
    for (const m of [...sent].reverse()) {
      const found = m.reply_markup?.inline_keyboard.flat().find((b) => b.text.includes(label));
      if (found) return world.push({ callback_query: { id: String(updateId), from, data: found.callback_data, message: { chat: { id: from.id, type: "private" } } } });
    }
    throw new Error(`Tombol "${label}" tidak ada`);
  };
  world.lastText = () => [...sent].reverse().find((m) => m.text)?.text || "";
  world.keyboard = () => [...sent].reverse().find((m) => m.reply_markup)?.reply_markup.inline_keyboard || [];
  world.labels = () => world.keyboard().flat().map((b) => b.text);
  return world;
}

const ready = async (w, url = YT) => {
  await w.bot.saveToken(TOKEN);
  w.bot.addUser({ value: "pemilik" });
  await w.host.sync();
  await w.text(url);
};

test("alur lengkap: pairing, link, pilih Urus Clip, centang pindah, Proses, klip protect_content, pilih akun", async (t) => {
  const w = await startWorld(t);
  await w.bot.saveToken(TOKEN);
  await w.host.sync();
  assert.equal(w.host.health().connected, true);
  assert.equal(JSON.stringify(w.host.health()).includes("AAtoken"), false);
  assert.equal(fs.readFileSync(path.join(w.dir, "host", "config-cache.json"), "utf-8").includes("AAtoken"), false);

  // Orang asing ditolak sopan, hanya sekali, tanpa detail; tidak ada job.
  await w.text(YT, STRANGER);
  await w.text(YT, STRANGER);
  const toStranger = w.sent.filter((m) => m.chat_id === STRANGER.id);
  assert.equal(toStranger.length, 1);
  assert.match(toStranger[0].text, /khusus pengguna/);
  assert.equal(toStranger[0].reply_markup, undefined);
  assert.equal(w.host.store.all().length, 0);

  const { code } = w.bot.createPairing();
  await w.text(`/start ${code}`);
  assert.match(w.lastText(), /dipasangkan/);
  // Grup diabaikan walau pengirimnya diizinkan.
  const before = w.sent.length;
  await w.text(YT, OWNER, { id: -100, type: "supergroup" });
  assert.equal(w.sent.length, before);

  await w.text(YT);
  assert.match(w.lastText(), /Token Gemini|Link diterima/);
  assert.match(w.lastText(), /Urus Potong atau Urus Clip\?/);
  assert.deepEqual(w.labels(), ["✂️ Urus Potong", "🎬 Urus Clip", "✖ Batal"]);
  const menuMsg = w.sent.at(-1);
  assert.equal(menuMsg.method, "sendMessage");
  const start = w.sent.length;

  await w.press("Urus Clip");
  // Default tercentang dan semua angka 1-15 bisa diketuk.
  for (let n = 1; n <= 15; n++) assert.ok(w.labels().includes(n === 6 ? "✅ 6" : String(n)), `tombol ${n}`);
  assert.ok(w.labels().includes("✅ 60d"));
  assert.ok(w.labels().includes("▶️ Proses") && w.labels().includes("✖ Batal"));
  await w.press("12");
  assert.ok(w.labels().includes("✅ 12") && w.labels().includes("6"), "centang pindah");

  // Durasi custom: tidak sah lalu sah.
  await w.press("Ketik sendiri");
  await w.text("5");
  assert.match(w.lastText(), /Isi angka bulat 15-300/);
  await w.text("75");
  assert.match(w.lastText(), /Durasi target per klip: 75 detik/);
  assert.ok(w.labels().includes("✅ Sendiri: 75 detik"));

  await w.press("🔸 Klip");
  await w.press("Video");
  assert.ok(w.labels().includes("✅ 9:16"));
  await w.press("1:1");
  assert.ok(w.labels().includes("✅ 1:1") && w.labels().includes("9:16"));
  await w.press("Judul");
  await w.press("Quote Atas");
  assert.match(w.lastText(), /aksen \/ badge kutip: Kuning/);
  await w.press("Kode warna sendiri");
  await w.text("merah");
  assert.match(w.lastText(), /6 digit/);
  await w.text("#abcdef");
  assert.match(w.lastText(), /Warna latar judul: #ABCDEF/);
  await w.press("Musik");
  await w.press("Aktif");
  await w.press("1 Lagu Manual");
  await w.press("Lagu Santai");
  await w.press("35%");

  // Semua perubahan lewat edit pesan yang sama.
  const during = w.sent.slice(start).filter((m) => m.method !== "answerCallbackQuery" && m.method !== "deleteMessage");
  assert.ok(during.every((m) => m.method === "editMessageText"), "tidak ada pesan baru selama memilih");
  assert.equal(new Set(during.map((m) => m.message_id)).size, 1);
  for (const m of w.sent.filter((x) => x.reply_markup)) {
    assert.ok(m.text.length <= 4096);
    const buttons = m.reply_markup.inline_keyboard.flat();
    assert.ok(buttons.length <= 100);
    for (const b of buttons) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
  }

  await w.press("Proses");
  await w.host.flow().idle();

  const used = w.produced[0];
  assert.deepEqual(
    [used.jumlahKlip, used.durasiTarget, used.rasio, used.formatJudul, used.warnaAksenJudul, used.warnaLatarJudul, used.musik, used.modeMusik, used.lagu, used.volumeMusik],
    [12, 75, "1:1", "top_quote", "#FFD600", "#ABCDEF", true, "manual", "lagu-1", 35],
  );
  assert.equal(w.settingsStore.read().updatedAt, null, "ubahan per link tidak mengubah default");
  const progress = w.sent.filter((m) => m.method === "editMessageText" && /%\n|%$/.test(m.text) && /▓|░/.test(m.text));
  assert.ok(progress.length >= 1, "progres persen diedit");
  assert.equal(new Set(progress.map((m) => m.message_id)).size, 1, "satu pesan yang sama");

  const videos = w.sent.filter((m) => m.method === "sendVideo");
  assert.equal(videos.length, 2);
  for (const v of videos) {
    assert.equal(v.protect_content, "true");
    assert.equal(v.chat_id, String(OWNER.id));
    assert.match(v.caption, new RegExp(`^${LINK}\\nJudul Momen`));
  }
  assert.deepEqual(videos.map((v) => v.bytes), ["isi klip 1", "isi klip 2"]);

  // Tombol milik pemilik tidak bisa dipakai orang lain.
  await w.press("Akun IG", STRANGER);
  assert.equal(w.host.store.all()[0].selected.length, 0);

  await w.press("Akun IG");
  await w.press("Akun FB");
  await w.press("Jadwalkan otomatis");
  assert.match(w.lastText(), /2 akun/);
  assert.equal(w.manyCalls.filter((n) => n !== "manypage_list_channels").length, 0);
});

test("Urus Potong: field sendiri, durasi custom, part dari worker Potong, lalu pilih akun dan dry-run", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  await w.press("Urus Potong");
  assert.ok(w.labels().includes("✅ 5 mnt") && w.labels().includes("✅ 720p"));
  assert.equal(w.labels().some((l) => /9:16|Subtitle/.test(l)), false, "tidak ada field Urus Clip");
  await w.press("Ketik sendiri");
  await w.text("3 detik");
  assert.match(w.lastText(), /Durasi tidak sah/);
  await w.text("2:30");
  assert.match(w.lastText(), /2:30/);
  await w.press("Tertinggi (Best)");
  await w.press("kembali");
  assert.match(w.lastText(), /Urus Potong atau Urus Clip\?/);
  await w.press("Urus Potong");
  await w.press("Proses");
  await w.host.flow().idle();

  const split = w.potongCalls.find((c) => typeof c === "object");
  assert.deepEqual([split.segmentSeconds, split.quality, split.url], [150, "best", YT]);
  assert.ok(w.potongCalls.includes("GET /api/jobs/job-1/parts/part-001.mp4?download=1"), "unduhan menjeda auto-hapus");
  assert.equal(w.produced.length, 0, "mesin Urus Clip tidak dipakai");
  const videos = w.sent.filter((m) => m.method === "sendVideo");
  assert.deepEqual(videos.map((v) => v.bytes), ["isi part-001.mp4", "isi part-002.mp4"]);
  assert.ok(videos.every((v) => v.protect_content === "true"));
  assert.equal(videos[1].caption, `${LINK}\nVideo Potong — Part 2`);
  assert.equal(fs.existsSync(path.join(w.dir, "potong-src", "job-1")), false, "salinan sementara dibersihkan");

  const original = w.worker.post;
  w.worker.post = (id, body) => original(id, { ...body, dryRun: true });
  await w.press("Pilih semua di daftar");
  await w.press("Posting sekarang");
  await w.press("Ya, lanjutkan");
  await w.host.flow().idle();
  assert.match(w.lastText(), /UJI COBA/);
  assert.equal(w.manyCalls.filter((n) => n !== "manypage_list_channels").length, 0);
});

test("Batal, link Drive di Urus Potong, dan tombol dari sesi bot versi lama", async (t) => {
  const w = await startWorld(t);
  await ready(w, "https://drive.google.com/file/d/abcdefghij123/view");
  await w.press("Urus Potong");
  assert.match(w.lastText(), /hanya untuk link YouTube/);
  await w.press("Urus Clip");
  await w.press("Batal");
  assert.equal(w.lastText(), "Dibatalkan.");
  assert.equal(w.produced.length, 0);

  const old = w.host.store.create({ chatId: OWNER.id, userId: String(OWNER.id), url: YT, stage: "menu", msgId: 55, settings: {}, options: [], sent: [], selected: [], accounts: [] });
  await w.push({ callback_query: { id: "lama", from: OWNER, data: `k:${old.sid}:go`, message: { chat: { id: OWNER.id, type: "private" } } } });
  assert.match(w.lastText(), /sudah diperbarui/);
  assert.equal(w.produced.length, 0, "tidak langsung memproses");
  assert.equal(w.sent.at(-1).message_id, 55);
});

test("pilihan bot = shared config, dan default mengikuti simpanan terbaru dari web", async (t) => {
  const w = await startWorld(t);
  w.settingsStore.save({ jumlahKlip: 9, rasio: "4:5", potongDurasi: 120 });
  await ready(w);
  await w.press("Urus Clip");
  assert.ok(w.labels().includes("✅ 9"));
  const seen = new Set();
  for (const tab of SPEC.tabs) {
    await w.press(tab.label);
    const labels = w.labels().map((l) => l.replace(/^(✅|🔸) /, ""));
    for (const f of SPEC.clip.filter((x) => x.tab === tab.id)) {
      if (!labels.includes(`— ${f.label} —`)) continue;
      seen.add(f.key);
      for (const c of f.choices || []) assert.ok(labels.includes(c.label), `${f.key}: ${c.label}`);
    }
  }
  // Lagu & volume hanya tampil untuk mode manual dengan musik aktif.
  assert.deepEqual(SPEC.clip.map((f) => f.key).filter((k) => !seen.has(k)), ["modeMusik", "lagu", "volumeMusik"]);
  await w.press("kembali");
  await w.press("Urus Potong");
  assert.ok(w.labels().includes("✅ 2 mnt"));
  for (const c of SPEC.potong[1].choices) assert.ok(w.labels().some((l) => l.endsWith(c.label)));
  const info = w.clips.optionsInfo();
  assert.equal(info.defaults.rasio, "4:5");
  assert.deepEqual(info.form.clip.map((f) => f.key), SPEC.clip.map((f) => f.key));
  assert.equal(JSON.stringify(info).includes("AAtoken"), false);
});

test("konfirmasi 'Ya, lanjutkan' menjadwalkan dry-run sekali; restart melanjutkan sesi; izin dicabut", async (t) => {
  const w = await startWorld(t);
  await w.bot.saveToken(TOKEN);
  w.bot.addUser({ value: "pemilik" });
  await w.host.sync();
  await w.text(YT);
  await w.press("Urus Clip");
  await w.press("Proses");
  await w.host.flow().idle();
  await w.press("Pilih semua");
  await w.press("Posting sekarang");

  // Restart host: sesi dan cache token tetap ada.
  w.host.stop();
  const host = w.makeHost();
  host.loadCache();
  w.host = host;
  assert.equal(host.health().connected, true);
  assert.equal(host.store.all()[0].stage, "confirm");

  const jobId = host.store.all()[0].jobId;
  const original = w.worker.post;
  let posts = 0;
  w.worker.post = (id, body) => (posts++, original(id, { ...body, dryRun: true }));
  await w.press("Ya, lanjutkan");
  await w.press("Ya, lanjutkan");
  await host.flow().idle();
  assert.equal(posts, 1);
  assert.match(w.lastText(), /UJI COBA/);
  assert.equal(w.clips.getJob(jobId).posting.dryRun, true);
  assert.equal(w.manyCalls.filter((n) => n !== "manypage_list_channels").length, 0, "tidak ada tool tulis ManyPage");

  w.bot.removeUser(w.bot.status().users[0].id);
  await host.sync();
  await w.text(YT);
  assert.match(w.lastText(), /khusus pengguna/);

  w.bot.disconnect();
  await host.sync();
  assert.equal(host.health().connected, false);
  assert.equal(fs.existsSync(path.join(w.dir, "host", "config-cache.json")), false);
});

test("createTelegram retry network TypeError pada editMessageText dan tidak bocorkan token", async () => {
  let calls = 0;
  const tg = createTelegram({
    token: TOKEN,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("fetch failed");
      return json({ ok: true, result: { message_id: 1 } });
    },
  });
  const res = await tg.call("editMessageText", { chat_id: 1, message_id: 1, text: "tes" });
  assert.equal(res.message_id, 1);
  assert.equal(calls, 3);

  const alwaysFail = createTelegram({
    token: TOKEN,
    sleep: async () => {},
    fetchImpl: async () => {
      throw new TypeError(`fetch failed ${TOKEN}`);
    },
  });
  await assert.rejects(alwaysFail.call("editMessageText", { chat_id: 1, message_id: 1, text: "tes" }), (err) => {
    assert.equal(err.message.includes("AAtoken"), false);
    assert.match(err.message, /editMessageText gagal: TypeError/);
    return true;
  });
});

test("flow tetap memantau dan mengirim klip walau editMessageText gagal, dan menampilkan info Gemini + waktu berjalan", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  const orig = w.host.flow();
  assert.ok(orig);
  // Ganti flow dengan tg yang gagal edit sementara saat Proses.
  let editFails = 0;
  const host = createHost({
    worker: w.worker,
    secret: SECRET,
    dataDir: path.join(w.dir, "host"),
    telegram: ({ token }) =>
      createTelegram({
        token,
        sleep: async () => {},
        fetchImpl: async (url, opts) => {
          const method = url.split("/").pop();
          if (opts.body instanceof FormData) {
            const form = Object.fromEntries(opts.body.entries());
            form.bytes = await form.video.text();
            w.sent.push({ method, ...form });
            return json({ ok: true, result: { message_id: 900 } });
          }
          const payload = JSON.parse(opts.body || "{}");
          if (method === "getUpdates") return json({ ok: true, result: w.queue.splice(0) });
          if (method === "editMessageText" && /Waktu berjalan/.test(payload.text || "")) {
            editFails += 1;
            w.sent.push({ method, failed: true, ...payload });
            throw new TypeError("fetch failed");
          }
          w.sent.push({ method, ...payload });
          return json({ ok: true, result: { message_id: method === "sendMessage" ? 901 : payload.message_id } });
        },
      }),
    flowOptions: { pollMs: 10, editGapMs: 0, heartbeatMs: 15, tmpDir: w.dir },
    pollSeconds: 0,
  });
  host.loadCache();
  await host.sync();
  await w.push({ callback_query: { id: "c1", from: OWNER, data: w.sent.flatMap((m) => m.reply_markup?.inline_keyboard?.flat() || []).reverse().find((b) => b.text.includes("Urus Clip")).callback_data, message: { chat: { id: OWNER.id, type: "private" } } } }, host);
  await w.push({ callback_query: { id: "c2", from: OWNER, data: w.sent.flatMap((m) => m.reply_markup?.inline_keyboard?.flat() || []).reverse().find((b) => b.text.includes("Proses")).callback_data, message: { chat: { id: OWNER.id, type: "private" } } } }, host);
  await host.flow().idle();
  assert.ok(editFails >= 1, "edit progres sempat gagal TypeError");
  const progAttempt = w.sent.find((m) => m.failed && /Waktu berjalan/.test(m.text || ""));
  assert.ok(progAttempt, "pesan progres memuat Waktu berjalan");
  assert.match(progAttempt.text, /Token Gemini/, "info token Gemini dipertahankan di bagian atas");
  assert.equal(w.sent.filter((m) => m.method === "sendVideo").length, 2, "klip tetap terkirim penuh");
  host.stop();
});

test("flow melaporkan error jelas dalam Bahasa Indonesia bila worker tidak terjangkau terlalu lama", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  const brokenWorker = {
    ...w.worker,
    job: async () => {
      throw Object.assign(new Error("Server Urus Klip belum bisa dihubungi."), { status: 502 });
    },
  };
  const host = createHost({
    worker: brokenWorker,
    secret: SECRET,
    dataDir: path.join(w.dir, "host"),
    telegram: ({ token }) =>
      createTelegram({
        token,
        fetchImpl: async (url, opts) => {
          const method = url.split("/").pop();
          const payload = JSON.parse(opts.body || "{}");
          if (method === "getUpdates") return json({ ok: true, result: w.queue.splice(0) });
          w.sent.push({ method, ...payload });
          return json({ ok: true, result: { message_id: method === "sendMessage" ? 950 : payload.message_id } });
        },
      }),
    flowOptions: { pollMs: 10, editGapMs: 0, workerTimeoutMs: 40, tmpDir: w.dir },
    pollSeconds: 0,
  });
  host.loadCache();
  await host.sync();
  const s = host.store.all()[0];
  s.stage = "running";
  s.jobId = "tg-112233445566";
  s.lastStage = "Klip 2/3: merender video (40%)...";
  host.store.save();
  host.flow().resume();
  await host.flow().idle();
  assert.match(w.lastText(), /tidak bisa dihubungi/i);
  assert.match(w.lastText(), /Klip 2\/3: merender video/i);
  assert.match(w.lastText(), /tidak dibatalkan di worker.*Cek lagi/i);
  assert.equal(host.store.all()[0].stage, "lost");
  host.stop();
});

test("watchPosting memakai batas postingTimeoutMs lebih panjang, tidak menyuruh kirim link lagi, dan mengarahkan cek Urus Jadwal", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  let calls = 0;
  const flakyWorker = {
    ...w.worker,
    job: async () => {
      calls += 1;
      if (calls === 1) {
        return { id: "tg-112233445566", status: "done", stage: "Klip siap", posting: { status: "running", done: 1, total: 3 } };
      }
      throw Object.assign(new Error("Server Urus Klip belum bisa dihubungi."), { status: 502 });
    },
  };
  let fakeNow = Date.parse("2026-12-29T18:00:00+07:00");
  const host = createHost({
    worker: flakyWorker,
    secret: SECRET,
    dataDir: path.join(w.dir, "host"),
    telegram: ({ token }) =>
      createTelegram({
        token,
        fetchImpl: async (url, opts) => {
          const method = url.split("/").pop();
          const payload = JSON.parse(opts.body || "{}");
          if (method === "getUpdates") return json({ ok: true, result: w.queue.splice(0) });
          w.sent.push({ method, ...payload });
          return json({ ok: true, result: { message_id: method === "sendMessage" ? 960 : payload.message_id } });
        },
      }),
    flowOptions: {
      pollMs: 10,
      editGapMs: 0,
      workerTimeoutMs: 20, // pendek untuk potong, tidak boleh dipakai watchPosting
      postingTimeoutMs: 100,
      now: () => {
        // Setelah panggilan ke-2 gagal, majukan waktu 40ms dulu (lebih dari workerTimeoutMs, kurang dari postingTimeoutMs),
        // lalu 120ms agar timeout posting tercapai.
        if (calls === 2) return fakeNow;
        if (calls === 3) return fakeNow + 50;
        if (calls >= 4) return fakeNow + 150;
        return fakeNow;
      },
      tmpDir: w.dir,
    },
    pollSeconds: 0,
  });
  host.loadCache();
  await host.sync();
  const s = host.store.all()[0];
  s.stage = "posting";
  s.jobId = "tg-112233445566";
  s.lastStage = "Klip 3/3: merender video";
  host.store.save();
  host.flow().resume();
  await host.flow().idle();
  assert.ok(calls >= 4, `watchPosting harus bertahan melampaui workerTimeoutMs, calls=${calls}`);
  assert.match(w.lastText(), /Urus Jadwal/i);
  assert.match(w.lastText(), /Menjadwalkan klip 1\/3/i);
  assert.doesNotMatch(w.lastText(), /kirim link lagi/i);
  assert.equal(host.store.all()[0].stage, "done", "stage harus done agar tidak memicu posting ganda");
  assert.equal(w.sent.at(-1)?.reply_markup?.inline_keyboard?.flat()?.length || 0, 0, "tidak boleh ada tombol retry posting");
  host.stop();
});

test("watchPosting saat worker 404 mengarahkan cek Urus Jadwal tanpa menyuruh kirim link lagi", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  const missingWorker = {
    ...w.worker,
    job: async () => {
      throw Object.assign(new Error("Job tidak ditemukan."), { status: 404 });
    },
  };
  const host = createHost({
    worker: missingWorker,
    secret: SECRET,
    dataDir: path.join(w.dir, "host"),
    telegram: ({ token }) =>
      createTelegram({
        token,
        fetchImpl: async (url, opts) => {
          const method = url.split("/").pop();
          const payload = JSON.parse(opts.body || "{}");
          if (method === "getUpdates") return json({ ok: true, result: w.queue.splice(0) });
          w.sent.push({ method, ...payload });
          return json({ ok: true, result: { message_id: method === "sendMessage" ? 970 : payload.message_id } });
        },
      }),
    flowOptions: { pollMs: 10, editGapMs: 0, tmpDir: w.dir },
    pollSeconds: 0,
  });
  host.loadCache();
  await host.sync();
  const s = host.store.all()[0];
  s.stage = "posting";
  s.jobId = "tg-112233445566";
  host.store.save();
  host.flow().resume();
  await host.flow().idle();
  assert.match(w.lastText(), /Urus Jadwal/i);
  assert.doesNotMatch(w.lastText(), /kirim link lagi/i);
  assert.equal(host.store.all()[0].stage, "done");
  host.stop();
});

test("flow hanya mengedit setiap heartbeat bila hanya Waktu berjalan berubah, edit perubahan tahap/persen tetap dengan jeda editGapMs, dan retry edit gagal bekerja", async (t) => {
  const w = await startWorld(t);
  await ready(w);
  let fakeNow = Date.parse("2026-12-29T22:38:00+07:00");
  let step = 0;
  const edits = [];
  const failAtSec = new Set([0, 28]);
  const callCounts = new Map();

  const states = [
    // t=0s: edit pertama gagal -> harus di-retry di t=4s
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 10 },
    // t=4s: retry edit pertama berhasil
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 14 },
    // t=8s, 12s, 16s: tahap & persen sama, hanya waktu berjalan berubah -> TIDAK boleh edit
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 18 },
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 22 },
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 26 },
    // t=20s: 16s sejak edit terakhir (t=4s), masih < heartbeatMs (20s) -> TIDAK boleh edit
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 30 },
    // t=24s: 20s sejak edit terakhir (t=4s) >= heartbeatMs -> EDIT heartbeat
    { stage: "Menganalisis poin penting...", percent: 44, elapsedSec: 34 },
    // t=26s: tahap berubah, tapi baru 2s sejak edit terakhir (< editGapMs 4s) -> DITAHAN
    { stage: "Gemini gagal (HTTP 503), mencoba model cadangan gemini-3.5-flash...", percent: 45, elapsedSec: 36 },
    // t=28s: 4s sejak edit terakhir >= editGapMs -> EDIT tahap baru (sengaja dibuat gagal)
    { stage: "Gemini gagal (HTTP 503), mencoba model cadangan gemini-3.5-flash...", percent: 45, elapsedSec: 38 },
    // t=32s: 4s setelah gagal -> RETRY tahap baru berhasil
    { stage: "Gemini gagal (HTTP 503), mencoba model cadangan gemini-3.5-flash...", percent: 45, elapsedSec: 42 },
    // selesai
    { status: "done", clips: [] },
  ];
  const times = [0, 4000, 8000, 12000, 16000, 20000, 24000, 26000, 28000, 32000, 36000];

  const customWorker = {
    ...w.worker,
    job: async () => {
      const idx = Math.min(step, states.length - 1);
      fakeNow = Date.parse("2026-12-29T22:38:00+07:00") + times[idx];
      step += 1;
      const st = states[idx];
      return st.status ? st : { id: "tg-112233445566", status: "running", ...st };
    },
  };

  const host = createHost({
    worker: customWorker,
    secret: SECRET,
    dataDir: path.join(w.dir, "host"),
    telegram: ({ token }) =>
      createTelegram({
        token,
        sleep: async () => {},
        fetchImpl: async (url, opts) => {
          const method = url.split("/").pop();
          const payload = JSON.parse(opts.body || "{}");
          if (method === "getUpdates") return json({ ok: true, result: w.queue.splice(0) });
          if (method === "editMessageText" && /Waktu berjalan/.test(payload.text || "")) {
            const atSec = (fakeNow - Date.parse("2026-12-29T22:38:00+07:00")) / 1000;
            if (failAtSec.has(atSec)) {
              const n = (callCounts.get(atSec) || 0) + 1;
              callCounts.set(atSec, n);
              if (n === 1) edits.push({ atSec, ok: false, text: payload.text });
              throw new TypeError("fetch failed");
            }
            edits.push({ atSec, ok: true, text: payload.text });
          }
          return json({ ok: true, result: { message_id: method === "sendMessage" ? 980 : payload.message_id } });
        },
      }),
    flowOptions: {
      pollMs: 1,
      editGapMs: 4000,
      heartbeatMs: 20_000,
      now: () => fakeNow,
      tmpDir: w.dir,
    },
    pollSeconds: 0,
  });
  host.loadCache();
  await host.sync();
  const s = host.store.all()[0];
  s.stage = "running";
  s.jobId = "tg-112233445566";
  s.msgId = 980;
  s.startedAt = fakeNow - 10_000;
  host.store.save();
  host.flow().resume();
  await host.flow().idle();
  host.stop();

  assert.deepEqual(
    edits.map((e) => [e.atSec, e.ok]),
    [
      [0, false],  // percobaan pertama gagal
      [4, true],   // retry berhasil
      [24, true],  // heartbeat 20 detik setelah edit terakhir (t=4s)
      [28, false], // perubahan tahap ditahan di t=26s, dikirim di t=28s (gagal)
      [32, true],  // retry perubahan tahap berhasil di t=32s
    ],
  );
  assert.match(edits[2].text, /Waktu berjalan: 00:34/);
  assert.match(edits[4].text, /model cadangan gemini-3\.5-flash/);
});
