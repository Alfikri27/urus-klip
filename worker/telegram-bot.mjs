/**
 * Urus Klip — "Hubungkan Bot Telegram": token bot (terenkripsi), daftar pengguna yang diizinkan,
 * kode pairing, dan sinkronisasi ke host penerima update (service `bot/` di VPS).
 *
 * Token tidak pernah dikembalikan ke browser/MCP dan tidak pernah dicatat ke log.
 * Host bot menerimanya terenkripsi (AES-256-GCM, kunci turunan rahasia bersama) di atas HTTPS.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TRANSIT_PURPOSE, deriveKey, open, seal, scrubToken } from "../bot/secure.mjs";
import { buildForm } from "./telegram-clip-settings.mjs";

const AT_REST_PURPOSE = "telegram-bot-token-simpan";
const TOKEN_FORMAT = /^\d{6,12}:[A-Za-z0-9_-]{30,64}$/;
/** Bot yang sudah dipakai layanan lain: menghubungkannya akan merusak layanan itu. */
const RESERVED_BOTS = new Set(["urusin1_bot", "urusdownloader_bot"]);
export const PAIRING_TTL_MS = 10 * 60_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const FAIL_WINDOW_MS = 15 * 60_000;
const MAX_FAILS_PER_USER = 5;
const MAX_FAILS_TOTAL = 30;
const MAX_USERS = 50;
export const HOST_ONLINE_MS = 90_000;

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

const hashCode = (code) => crypto.createHash("sha256").update(String(code).trim().toUpperCase()).digest("hex");
const cleanName = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
const cleanUsername = (s) => {
  const u = String(s ?? "").trim().replace(/^@/, "");
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(u) ? u : "";
};

/** Kunci simpan: env URUS_KLIP_TG_KEY, atau berkas acak di folder secrets (dibuat sekali). */
export function loadStorageKey({ keyPath, env = process.env }) {
  let secret = String(env.URUS_KLIP_TG_KEY || "").trim();
  if (!secret) {
    try {
      secret = fs.readFileSync(keyPath, "utf-8").trim();
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      secret = crypto.randomBytes(32).toString("base64");
      fs.mkdirSync(path.dirname(keyPath), { recursive: true });
      fs.writeFileSync(keyPath, secret, { encoding: "utf-8", flag: "wx", mode: 0o600 });
    }
  }
  return deriveKey(secret, AT_REST_PURPOSE);
}

export function createTelegramBot({ dir, keyPath, env = process.env, settingsStore, fetchImpl = fetch, apiBase = "https://api.telegram.org", now = () => Date.now(), listMusic = () => [] }) {
  const statePath = path.join(dir, "config.json");
  const empty = () => ({ version: 0, token: null, botId: null, botUsername: null, connectedAt: null, users: [], pairing: null });
  let state = empty();
  let loadError = null;
  let host = null; // heartbeat terakhir, cukup di memori
  let fails = [];

  if (fs.existsSync(statePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(statePath, "utf-8"));
      if (!Array.isArray(data.users)) throw new Error("struktur tidak dikenali");
      state = { ...empty(), ...data };
    } catch {
      loadError = "Berkas pengaturan bot Telegram rusak. Perbaiki atau hapus dulu.";
    }
  }

  const iso = () => new Date(now()).toISOString();

  function assertLoaded() {
    if (loadError) throw fail(loadError, 500);
  }

  function save() {
    state.version = Math.max(state.version + 1, 1);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
    fs.renameSync(tmp, statePath);
  }

  const token = () => (state.token ? open(state.token, loadStorageKey({ keyPath, env })) : "");

  async function call(botToken, method) {
    let data;
    try {
      const res = await fetchImpl(`${apiBase}/bot${botToken}/${method}`, { signal: AbortSignal.timeout(15_000) });
      data = await res.json();
    } catch (err) {
      throw fail(`Telegram belum bisa dihubungi (${scrubToken(err?.name || "jaringan")}). Coba lagi.`, 502);
    }
    if (!data?.ok) throw fail("Token ditolak Telegram. Salin ulang token dari @BotFather.");
    return data.result;
  }

  function publicUsers() {
    return state.users.map((u) => ({ id: u.id, userId: u.userId || null, username: u.username || null, name: u.name || "", via: u.via, addedAt: u.addedAt }));
  }

  function hostView() {
    if (!host) return { name: null, mode: null, online: false, lastSeenAt: null, lastError: null, lastJob: null };
    return { ...host, online: now() - Date.parse(host.lastSeenAt) < HOST_ONLINE_MS };
  }

  function status() {
    assertLoaded();
    const settings = settingsStore.read();
    return {
      connected: Boolean(state.token),
      botUsername: state.botUsername,
      connectedAt: state.connectedAt,
      users: publicUsers(),
      pairing: state.pairing && state.pairing.expiresAt > now() ? { expiresAt: new Date(state.pairing.expiresAt).toISOString() } : null,
      host: hostView(),
      settings: settings.settings,
      settingsUpdatedAt: settings.updatedAt,
      form: buildForm(listMusic()),
    };
  }

  async function saveToken(raw) {
    assertLoaded();
    const value = String(raw ?? "").trim();
    if (!TOKEN_FORMAT.test(value)) throw fail("Format token tidak dikenali. Contoh: 123456789:AA... dari @BotFather.");
    const me = await call(value, "getMe");
    const username = String(me?.username || "");
    if (!me?.is_bot || !username) throw fail("Token ini bukan token bot.");
    if (RESERVED_BOTS.has(username.toLowerCase())) throw fail(`@${username} sudah dipakai layanan lain. Buat bot baru di @BotFather.`, 409);
    const hook = await call(value, "getWebhookInfo");
    if (hook?.url) throw fail(`@${username} masih terpasang di layanan lain (ada webhook). Buat bot baru di @BotFather.`, 409);
    state.token = seal(value, loadStorageKey({ keyPath, env }));
    state.botId = String(me.id);
    state.botUsername = username;
    state.connectedAt = iso();
    save();
    return status();
  }

  async function test() {
    assertLoaded();
    if (!state.token) throw fail("Bot belum terhubung.", 409);
    const me = await call(token(), "getMe");
    return { botUsername: me.username, host: hostView() };
  }

  function disconnect() {
    assertLoaded();
    state.token = null;
    state.botId = null;
    state.botUsername = null;
    state.connectedAt = null;
    state.pairing = null;
    save();
    return status();
  }

  function createPairing() {
    assertLoaded();
    if (!state.token) throw fail("Hubungkan bot dulu, baru buat kode pairing.", 409);
    const code = Array.from({ length: 8 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join("");
    state.pairing = { hash: hashCode(code), expiresAt: now() + PAIRING_TTL_MS };
    fails = [];
    save();
    return { code, expiresAt: new Date(state.pairing.expiresAt).toISOString(), botUsername: state.botUsername };
  }

  const newUser = (fields) => ({ id: `usr-${crypto.randomBytes(4).toString("hex")}`, userId: null, username: null, name: "", addedAt: iso(), ...fields });

  function addUser({ value, name } = {}) {
    assertLoaded();
    const raw = String(value ?? "").trim();
    const userId = /^\d{4,15}$/.test(raw) ? raw : "";
    const username = userId ? "" : cleanUsername(raw);
    if (!userId && !username) throw fail("Isi user ID (angka) atau @username Telegram.");
    const exists = state.users.some((u) => (userId ? u.userId === userId : u.username?.toLowerCase() === username.toLowerCase()));
    if (exists) throw fail("Pengguna itu sudah ada di daftar.", 409);
    if (state.users.length >= MAX_USERS) throw fail("Daftar pengguna penuh.", 409);
    state.users.push(newUser({ userId: userId || null, username: username || null, name: cleanName(name), via: "manual" }));
    save();
    return status();
  }

  function removeUser(id) {
    assertLoaded();
    const before = state.users.length;
    state.users = state.users.filter((u) => u.id !== id);
    if (state.users.length === before) throw fail("Pengguna tidak ditemukan.", 404);
    save();
    return status();
  }

  /** Dipanggil host bot saat menerima "/start <kode>". */
  function pair({ code, userId, username, name } = {}) {
    assertLoaded();
    const uid = String(userId ?? "");
    if (!/^\d{4,15}$/.test(uid)) throw fail("Pengguna tidak dikenali.");
    fails = fails.filter((f) => now() - f.at < FAIL_WINDOW_MS);
    if (fails.length >= MAX_FAILS_TOTAL || fails.filter((f) => f.uid === uid).length >= MAX_FAILS_PER_USER) {
      return { paired: false };
    }
    const p = state.pairing;
    if (!state.token || !p || p.expiresAt <= now() || p.hash !== hashCode(code)) {
      fails.push({ uid, at: now() });
      return { paired: false };
    }
    state.pairing = null; // sekali pakai
    const uname = cleanUsername(username);
    const found = state.users.find((u) => u.userId === uid || (!u.userId && uname && u.username?.toLowerCase() === uname.toLowerCase()));
    if (found) Object.assign(found, { userId: uid, username: uname || found.username, name: cleanName(name) || found.name });
    else {
      if (state.users.length >= MAX_USERS) return { paired: false };
      state.users.push(newUser({ userId: uid, username: uname || null, name: cleanName(name), via: "pairing" }));
    }
    save();
    return { paired: true };
  }

  /** Entri yang ditambah lewat @username diikat ke user ID pada pesan pertama (username bisa berpindah tangan). */
  function bind({ userId, username, name } = {}) {
    assertLoaded();
    const uid = String(userId ?? "");
    const uname = cleanUsername(username);
    if (!/^\d{4,15}$/.test(uid)) return { allowed: false };
    if (state.users.some((u) => u.userId === uid)) return { allowed: true };
    const found = uname && state.users.find((u) => !u.userId && u.username?.toLowerCase() === uname.toLowerCase());
    if (!found) return { allowed: false };
    Object.assign(found, { userId: uid, name: found.name || cleanName(name) });
    save();
    return { allowed: true };
  }

  /** Sinkronisasi untuk host bot; sekaligus heartbeat. */
  function hostConfig({ hostName, mode, lastError, lastJob, botSecret } = {}) {
    assertLoaded();
    host = {
      name: cleanName(hostName) || "host bot",
      mode: mode === "webhook" ? "webhook" : "polling",
      lastSeenAt: iso(),
      lastError: scrubToken(cleanName(lastError)) || null,
      lastJob: cleanName(lastJob) || null,
    };
    return {
      version: state.version,
      connected: Boolean(state.token),
      botId: state.botId,
      botUsername: state.botUsername,
      token: state.token ? seal(token(), deriveKey(botSecret, TRANSIT_PURPOSE)) : null,
      users: state.users.map((u) => ({ userId: u.userId || null, username: u.username || null })),
    };
  }

  /** Untuk MCP (read-only): tanpa token, ID, atau username pengguna. */
  function summary() {
    if (loadError) return { ok: false, error: loadError };
    return {
      ok: true,
      connected: Boolean(state.token),
      botUsername: state.botUsername,
      allowedUsers: state.users.length,
      host: hostView(),
    };
  }

  return { status, saveToken, test, disconnect, createPairing, addUser, removeUser, pair, bind, hostConfig, summary };
}

/** Rute panel pemilik: /api/automation/bot/* (kunci sudah diperiksa pemanggil). Null = bukan rute bot. */
export async function handleBotAdmin({ method, route, bot, confirmedBody }) {
  if (route !== "bot" && !route.startsWith("bot/")) return null;
  if (method === "GET" && route === "bot/status") return bot.status();
  if (method === "POST" && route === "bot/token") return bot.saveToken((await confirmedBody()).token);
  if (method === "POST" && route === "bot/test") {
    await confirmedBody();
    return bot.test();
  }
  if (method === "POST" && route === "bot/disconnect") {
    await confirmedBody();
    return bot.disconnect();
  }
  if (method === "POST" && route === "bot/pairing") {
    await confirmedBody();
    return bot.createPairing();
  }
  if (method === "POST" && route === "bot/users") return bot.addUser(await confirmedBody());
  const m = route.match(/^bot\/users\/(usr-[a-f0-9]{8})$/);
  if (m && method === "DELETE") {
    await confirmedBody();
    return bot.removeUser(m[1]);
  }
  throw fail("Endpoint tidak ditemukan.", 404);
}

/** Rute host bot: /api/integration/telegram-bot/* (header rahasia bersama). */
export async function handleBotHost({ req, pathname, bot, secret, isAuthorized, readJsonBody, header }) {
  if (!isAuthorized(req.headers[header], secret)) return { status: 401, body: { ok: false, error: "Tidak diizinkan." } };
  const route = pathname.slice("/api/integration/telegram-bot/".length);
  try {
    const body = req.method === "POST" ? (await readJsonBody(req, 8 * 1024)) || {} : null;
    const ok = (extra) => ({ status: 200, body: { ok: true, ...extra } });
    if (route === "config" && body) return ok(bot.hostConfig({ ...body, botSecret: secret }));
    if (route === "pair" && body) return ok(bot.pair(body));
    if (route === "bind" && body) return ok(bot.bind(body));
    return { status: 404, body: { ok: false, error: "Endpoint tidak ditemukan." } };
  } catch (err) {
    return { status: err.status || 500, body: { ok: false, error: scrubToken(err.message) } };
  }
}
