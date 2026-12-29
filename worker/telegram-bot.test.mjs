import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createTelegramBot, handleBotHost, PAIRING_TTL_MS } from "./telegram-bot.mjs";
import { createSettingsStore } from "./telegram-clip-settings.mjs";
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
  const clips = createTelegramClip({
    dir: path.join(dir, "tg"),
    publicBase: "https://worker.example",
    settingsStore,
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

  const world = { dir, clips, bot, sent, queue, manyCalls, produced, settingsStore, worker, makeHost, server };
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
  return world;
}

test("alur lengkap: pairing, link, tombol, progres, klip protect_content, pilih akun, konfirmasi, dry-run", async (t) => {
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
  const buttons = w.sent.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.ok(buttons.some((b) => b.includes("Mulai potong")) && buttons.some((b) => b.includes("Ubah pengaturan")));
  const menuMsg = w.sent.at(-1);
  assert.equal(menuMsg.method, "sendMessage");

  // Ubah pengaturan per job: rasio 1:1 dan jumlah klip diketik.
  await w.press("Ubah pengaturan");
  await w.press("Rasio");
  await w.press("1:1");
  await w.press("Jumlah klip");
  await w.text("2");
  await w.press("Selesai");
  await w.press("Mulai potong");
  await w.host.flow().idle();

  assert.equal(w.produced[0].rasio, "1:1");
  assert.equal(w.produced[0].jumlahKlip, 2);
  assert.equal(w.settingsStore.read().settings.rasio, "9:16", "ubahan per job tidak mengubah default");
  const progress = w.sent.filter((m) => m.method === "editMessageText" && /%/.test(m.text));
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

test("konfirmasi 'Ya, lanjutkan' menjadwalkan dry-run sekali; restart melanjutkan sesi; izin dicabut", async (t) => {
  const w = await startWorld(t);
  await w.bot.saveToken(TOKEN);
  w.bot.addUser({ value: "pemilik" });
  await w.host.sync();
  await w.text(YT);
  await w.press("Mulai potong");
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
