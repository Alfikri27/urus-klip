/**
 * Login pemilik + proxy otomatisasi. HANYA untuk route handler server (memakai node:crypto dan env rahasia).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "urus_klip_owner";
export const SESSION_TTL_SEC = 12 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 5;
const MAX_GLOBAL = 50;

type Env = Record<string, string | undefined>;

function config(env: Env) {
  const email = (env.URUS_KLIP_OWNER_EMAIL || "").trim().toLowerCase();
  const password = env.URUS_KLIP_OWNER_PASSWORD || "";
  const secret = env.URUS_KLIP_SESSION_SECRET || "";
  // Fail closed: kosong atau secret terlalu pendek = semua ditolak.
  return email && password && secret.length >= 32 ? { email, password, secret } : null;
}

function safeEqual(a: string, b: string): boolean {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}

function sign(cfg: NonNullable<ReturnType<typeof config>>, exp: number): string {
  // Password ikut ditandatangani: ganti password = semua sesi lama gugur.
  return createHmac("sha256", cfg.secret).update(`v1|${cfg.email}|${cfg.password}|${exp}`).digest("base64url");
}

export function hasSession(req: Request, env: Env = process.env, now = Date.now()): boolean {
  const cfg = config(env);
  if (!cfg) return false;
  const raw = (req.headers.get("cookie") || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!raw) return false;
  const [expText, sig] = raw.slice(SESSION_COOKIE.length + 1).split(".");
  const exp = Number(expText);
  if (!sig || !Number.isFinite(exp) || exp * 1000 <= now) return false;
  return safeEqual(sig, sign(cfg, exp));
}

function json(status: number, body: unknown, cookies: string[] = []): Response {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(JSON.stringify(body), { status, headers });
}

const COOKIE_FLAGS = "HttpOnly; Secure; SameSite=Strict";

/** Cookie sesi untuk seluruh aplikasi (Path=/). */
const cookie = (value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; ${COOKIE_FLAGS}`;

/** Cookie lama Path=/api/owner dikosongkan agar tidak ada dua cookie bernama sama. */
const clearLegacyCookie = () => `${SESSION_COOKIE}=; Path=/api/owner; Max-Age=0; ${COOKIE_FLAGS}`;

const sessionCookies = (value: string, maxAge: number) => [cookie(value, maxAge), clearLegacyCookie()];

/** Request yang mengubah data wajib berasal dari halaman yang sama. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Catatan: hitungan ini per instance server (di Vercel tidak dibagi antar instance).
const attempts = new Map<string, number[]>();

export function resetRateLimit() {
  attempts.clear();
}

function rateLimited(ip: string, now: number): boolean {
  const recent = (key: string) => (attempts.get(key) || []).filter((t) => now - t < WINDOW_MS);
  const mine = recent(`ip:${ip}`);
  const all = recent("all");
  if (mine.length >= MAX_PER_IP || all.length >= MAX_GLOBAL) return true;
  if (attempts.size > 1000) attempts.clear();
  attempts.set(`ip:${ip}`, [...mine, now]);
  attempts.set("all", [...all, now]);
  return false;
}

export function sessionStatus(req: Request, env: Env = process.env): Response {
  return json(200, { ok: true, loggedIn: hasSession(req, env), configured: Boolean(config(env)) });
}

export async function login(req: Request, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Origin tidak diizinkan." });
  const cfg = config(env);
  if (!cfg) return json(503, { ok: false, error: "Login pemilik belum dikonfigurasi di server." });
  const ip = req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "lokal";
  if (rateLimited(ip, now)) return json(429, { ok: false, error: "Terlalu banyak percobaan. Coba lagi 15 menit lagi." });
  let body: { email?: unknown; password?: unknown } = {};
  try {
    body = (await req.json()) || {};
  } catch {
    // body kosong/rusak = kredensial salah
  }
  // Keduanya selalu dibandingkan agar waktu respons tidak membocorkan mana yang salah.
  const emailOk = safeEqual(String(body.email || "").trim().toLowerCase(), cfg.email);
  const passwordOk = safeEqual(String(body.password || ""), cfg.password);
  if (!emailOk || !passwordOk) return json(401, { ok: false, error: "Email atau password salah." });
  attempts.delete(`ip:${ip}`);
  const exp = Math.floor(now / 1000) + SESSION_TTL_SEC;
  return json(200, { ok: true }, sessionCookies(`${exp}.${sign(cfg, exp)}`, SESSION_TTL_SEC));
}

export function logout(req: Request): Response {
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Origin tidak diizinkan." });
  return json(200, { ok: true }, sessionCookies("", 0));
}

const ROUTES: Record<string, RegExp> = {
  GET: /^(bot\/status|clip-settings|status|channels|watch\/status|watch\/channels|watch\/health)$/,
  POST: /^(bot\/(token|test|disconnect|pairing|users)|clip-settings|rules|run|rules\/rule-[a-f0-9]{8}\/enabled|watch\/lists|watch\/run|watch\/health|watch\/lists\/list-[a-f0-9]{8}\/enabled|watch\/lists\/list-[a-f0-9]{8}\/sources|watch\/lists\/list-[a-f0-9]{8}\/sources\/src-[a-f0-9]{8})$/,
  DELETE: /^(bot\/users\/usr-[a-f0-9]{8}|rules\/rule-[a-f0-9]{8}|watch\/lists\/list-[a-f0-9]{8}|watch\/lists\/list-[a-f0-9]{8}\/sources\/src-[a-f0-9]{8})$/,
};

const WATCH_BODY_MAX = 1024 * 1024;
const DEFAULT_BODY_MAX = 20000;

function workerBase(env: Env): string | null {
  const base = (env.URUS_KLIP_WORKER_URL || env.NEXT_PUBLIC_WORKER_URL || "https://klip-api.sabaksentral.com").trim().replace(/\/+$/, "");
  if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$)/.test(base)) return null;
  return base;
}

/** Ubah status gratis/berbayar Gemini. Hanya pemilik yang sudah login. */
export async function proxyGeminiBilling(
  req: Request,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!hasSession(req, env)) return json(401, { ok: false, error: "Silakan login sebagai pemilik." });
  if (req.method !== "POST") return json(405, { ok: false, error: "Metode tidak diizinkan." });
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Origin tidak diizinkan." });
  const key = (env.URUS_KLIP_AUTOMATION_KEY || "").trim();
  if (!key) return json(503, { ok: false, error: "URUS_KLIP_AUTOMATION_KEY belum diisi di server." });
  const base = workerBase(env);
  if (!base) return json(503, { ok: false, error: "URL worker harus HTTPS." });
  try {
    const res = await fetchImpl(`${base}/api/gemini-billing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Urus-Klip-Automation-Key": key },
      body: (await req.text()).slice(0, 4000),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401) return json(502, { ok: false, error: "Kunci otomatisasi worker tidak cocok." });
    const data = await res.json().catch(() => null);
    if (!data) return json(502, { ok: false, error: `Worker membalas tidak valid (HTTP ${res.status}).` });
    return json(res.status, data);
  } catch {
    return json(502, { ok: false, error: "Worker tidak terjangkau." });
  }
}

/** Teruskan ke worker dengan kunci rahasia; kunci tidak pernah sampai ke browser. */
export async function proxyAutomation(
  req: Request,
  segments: string[],
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!hasSession(req, env)) return json(401, { ok: false, error: "Silakan login sebagai pemilik." });
  const path = segments.join("/");
  if (!ROUTES[req.method]?.test(path)) return json(404, { ok: false, error: "Endpoint tidak ditemukan." });
  if (req.method !== "GET" && !sameOrigin(req)) return json(403, { ok: false, error: "Origin tidak diizinkan." });
  const key = (env.URUS_KLIP_AUTOMATION_KEY || "").trim();
  if (!key) return json(503, { ok: false, error: "URUS_KLIP_AUTOMATION_KEY belum diisi di server." });
  const base = workerBase(env);
  if (!base) {
    return json(503, { ok: false, error: "URL worker harus HTTPS." });
  }
  try {
    const watchPath = path === "watch" || path.startsWith("watch/");
    const res = await fetchImpl(`${base}/api/automation/${path}`, {
      method: req.method,
      headers: { "Content-Type": "application/json", "X-Urus-Klip-Automation-Key": key },
      body: req.method === "GET" ? undefined : (await req.text()).slice(0, watchPath ? WATCH_BODY_MAX : DEFAULT_BODY_MAX),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(55000),
    });
    // 401 dari worker berarti kunci tidak cocok, bukan sesi habis.
    if (res.status === 401) return json(502, { ok: false, error: "Kunci otomatisasi worker tidak cocok." });
    const data = await res.json().catch(() => null);
    if (!data) return json(502, { ok: false, error: `Worker membalas tidak valid (HTTP ${res.status}).` });
    return json(res.status, data);
  } catch {
    return json(502, { ok: false, error: "Worker tidak terjangkau." });
  }
}
