/**
 * Urus Klip — HTTP untuk otomatisasi: /api/automation/* (wajib kunci) dan /media/automation/* (file klip).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { parseEnvText } from "./manypage.mjs";
import { handleBotAdmin } from "./telegram-bot.mjs";

export const KEY_HEADER = "x-urus-klip-automation-key";

export function loadAutomationKey({ envPath, env = process.env } = {}) {
  let file = {};
  try {
    if (envPath && fs.existsSync(envPath)) file = parseEnvText(fs.readFileSync(envPath, "utf-8"));
  } catch {
    // file rusak: anggap tidak ada kunci (fail closed)
  }
  return String(env.URUS_KLIP_AUTOMATION_KEY || file.URUS_KLIP_AUTOMATION_KEY || "").trim();
}

/** Fail closed: kunci server kosong/terlalu pendek = selalu ditolak. Perbandingan timing-safe. */
export function isAuthorized(provided, expected) {
  if (typeof expected !== "string" || expected.length < 16 || typeof provided !== "string" || !provided) return false;
  const hash = (s) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(hash(provided), hash(expected));
}

export function isAutomationPath(pathname) {
  return pathname === "/api/automation" || pathname.startsWith("/api/automation/");
}

const WATCH_BODY_MAX = 1024 * 1024;

/** Kembalikan { status, body }. Autentikasi diperiksa sebelum body dibaca. */
export async function handleAutomation({ req, pathname, automation, watch, clipSettings, bot, key, readJsonBody }) {
  if (!isAuthorized(req.headers[KEY_HEADER], key)) {
    return { status: 401, body: { ok: false, error: "Tidak diizinkan." } };
  }
  const route = pathname.slice("/api/automation/".length);
  const method = req.method;
  const confirmedBody = async (maxBytes = 64 * 1024) => {
    const body = await readJsonBody(req, maxBytes);
    if (body?.confirmed !== true) {
      throw Object.assign(new Error("Aksi ini memerlukan konfirmasi pengguna (confirmed: true)."), { status: 400 });
    }
    return body;
  };
  const ok = (extra = {}) => ({ status: 200, body: { ok: true, ...extra } });

  try {
    if (method === "GET" && route === "status") return { status: 200, body: automation.status() };
    if (method === "GET" && route === "channels") return ok({ channels: await automation.channels() });
    if (method === "POST" && route === "rules") {
      const body = await confirmedBody();
      return ok({ rule: await automation.saveRule(body) });
    }
    if (method === "POST" && route === "run") {
      await confirmedBody();
      if (automation.isRunning()) return ok({ started: false, message: "Pemeriksaan sedang berjalan." });
      automation.tick().catch((err) => console.error("[automation]", err.message));
      return ok({ started: true });
    }
    let m = route.match(/^rules\/([a-z0-9-]+)\/enabled$/);
    if (method === "POST" && m) {
      const body = await confirmedBody();
      return ok({ rule: await automation.setEnabled(m[1], body.enabled) });
    }
    m = route.match(/^rules\/([a-z0-9-]+)$/);
    if (method === "DELETE" && m) {
      await confirmedBody();
      automation.deleteRule(m[1]);
      return ok();
    }

    // Pengaturan klip default bersama bot Telegram (dibaca/ditulis web lewat proxy pemilik).
    if (route === "clip-settings" && clipSettings) {
      if (method === "GET") return ok(clipSettings.read());
      if (method === "POST") {
        const body = await confirmedBody();
        return ok(clipSettings.save(body.settings));
      }
    }

    // Panel "Hubungkan Bot Telegram" (token tidak pernah ikut di respons).
    if (bot) {
      const result = await handleBotAdmin({ method, route, bot, confirmedBody });
      if (result) return ok(result);
    }

    if (route === "watch" || route.startsWith("watch/")) {
      if (!watch) return { status: 404, body: { ok: false, error: "Endpoint tidak ditemukan." } };
      if (method === "GET" && route === "watch/status") return { status: 200, body: watch.status() };
      if (method === "GET" && route === "watch/channels") return ok({ channels: await watch.channels() });
      if (method === "GET" && route === "watch/health") return ok({ health: watch.status().health });
      if (method === "POST" && route === "watch/lists") {
        const body = await confirmedBody(WATCH_BODY_MAX);
        return ok({ list: await watch.saveList(body) });
      }
      if (method === "POST" && route === "watch/run") {
        await confirmedBody();
        if (watch.isRunning()) return ok({ started: false, message: "Pemeriksaan sedang berjalan." });
        watch.runNow().catch((err) => console.error("[channel-watch]", err.message));
        return ok({ started: true });
      }
      if (method === "POST" && route === "watch/health") {
        await confirmedBody();
        return ok({ health: await watch.refreshHealth() });
      }
      m = route.match(/^watch\/lists\/(list-[a-f0-9]{8})\/enabled$/);
      if (method === "POST" && m) {
        const body = await confirmedBody();
        return ok({ list: await watch.setEnabled(m[1], body.enabled) });
      }
      m = route.match(/^watch\/lists\/(list-[a-f0-9]{8})\/sources$/);
      if (method === "POST" && m) {
        const body = await confirmedBody(WATCH_BODY_MAX);
        return ok(await watch.addSources(m[1], body));
      }
      m = route.match(/^watch\/lists\/(list-[a-f0-9]{8})\/sources\/(src-[a-f0-9]{8})$/);
      if (method === "POST" && m) {
        const body = await confirmedBody();
        return ok({ source: await watch.editSource(m[1], m[2], body) });
      }
      if (method === "DELETE" && m) {
        await confirmedBody();
        watch.deleteSource(m[1], m[2]);
        return ok();
      }
      m = route.match(/^watch\/lists\/(list-[a-f0-9]{8})$/);
      if (method === "DELETE" && m) {
        await confirmedBody();
        watch.deleteList(m[1]);
        return ok();
      }
    }

    return { status: 404, body: { ok: false, error: "Endpoint tidak ditemukan." } };
  } catch (err) {
    return { status: err.status || 502, body: { ok: false, error: err.message || "Otomatisasi gagal." } };
  }
}

/** GET/HEAD + Range untuk file klip otomatisasi (nama acak 128-bit; dipakai ManyPage). */
export function serveMedia(req, res, filePath) {
  if (!filePath) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: false, error: "File tidak ditemukan." }));
  }
  const total = fs.statSync(filePath).size;
  const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes" };
  let start = 0;
  let end = total - 1;
  let code = 200;
  const range = String(req.headers.range || "").match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, total - Number(range[2]));
    }
    if (start >= total || end < start) {
      res.writeHead(416, { "Content-Range": `bytes */${total}` });
      return res.end();
    }
    code = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
  }
  headers["Content-Length"] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(filePath, { start, end }).pipe(res);
}
