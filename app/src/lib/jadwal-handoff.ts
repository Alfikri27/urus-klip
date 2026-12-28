/**
 * Handoff ke Urus Jadwal tanpa login ulang. HANYA untuk route handler server (memakai node:crypto dan env rahasia).
 * Format token harus sama dengan verifyHandoff() di urus-jadwal/app/src/lib/auth.ts:
 * <base64url(JSON)>.<hex HMAC-SHA256(base64url)>
 */
import { createHmac } from "node:crypto";
import { hasSession } from "./ownerAuth";

export const HANDOFF_TTL_MS = 180_000;
const DEFAULT_JADWAL_URL = "https://urus-jadwal.vercel.app";
const CLIP_KEYS = ["jobId", "file", "title", "caption", "videoUrl", "thumbnailUrl", "aspectRatio"] as const;

export type HandoffClip = Partial<Record<(typeof CLIP_KEYS)[number], string>>;
export type HandoffAction = "open" | "compose";

type Env = Record<string, string | undefined>;

/** Hanya field yang dikenal; URL selain http(s) dibuang. */
function cleanClip(value: unknown): HandoffClip | undefined {
  if (!value || typeof value !== "object") return undefined;
  const out: HandoffClip = {};
  for (const key of CLIP_KEYS) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v !== "string" || !v) continue;
    if ((key === "videoUrl" || key === "thumbnailUrl") && !/^https?:\/\//i.test(v)) continue;
    out[key] = v.slice(0, key === "caption" ? 2200 : 1000);
  }
  return Object.keys(out).length ? out : undefined;
}

export function createHandoffToken(secret: string, action: HandoffAction = "open", clip?: unknown, now = Date.now()): string {
  const cleaned = cleanClip(clip);
  const payload = { iss: "urus-klip", exp: now + HANDOFF_TTL_MS, action, ...(cleaned ? { clip: cleaned } : {}) };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function handoffUrl(token: string, env: Env = process.env): string {
  const base = (env.NEXT_PUBLIC_URUS_JADWAL_URL || DEFAULT_JADWAL_URL).trim().replace(/\/+$/, "");
  return `${base}/api/auth/handoff?token=${encodeURIComponent(token)}`;
}

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: NO_STORE });

const NOT_CONFIGURED = "URUS_HANDOFF_SECRET belum diisi di server.";

export function handoffRedirect(req: Request, env: Env = process.env): Response {
  if (!hasSession(req, env)) return fail(401, "Silakan login sebagai pemilik.");
  // Situs lain tidak boleh memicu handoff. Ini bukan autentikasi: klien non-browser tidak mengirim header ini.
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Origin tidak diizinkan.");
  const secret = env.URUS_HANDOFF_SECRET;
  if (!secret) return fail(503, NOT_CONFIGURED);
  const location = handoffUrl(createHandoffToken(secret), env);
  return new Response(null, { status: 302, headers: { ...NO_STORE, Location: location } });
}

export async function handoffJson(req: Request, env: Env = process.env): Promise<Response> {
  if (!hasSession(req, env)) return fail(401, "Silakan login sebagai pemilik.");
  const origin = req.headers.get("origin");
  let originHost: string | null = null;
  try {
    originHost = origin ? new URL(origin).host : null;
  } catch {
    // origin rusak = ditolak
  }
  if (!originHost || originHost !== req.headers.get("host")) return fail(403, "Origin tidak diizinkan.");
  const secret = env.URUS_HANDOFF_SECRET;
  if (!secret) return fail(503, NOT_CONFIGURED);
  let body: { action?: unknown; clip?: unknown };
  try {
    body = (await req.json()) || {};
  } catch {
    return fail(400, "Body harus JSON.");
  }
  const action: HandoffAction = body.action === "compose" ? "compose" : "open";
  return Response.json({ ok: true, url: handoffUrl(createHandoffToken(secret, action, body.clip), env) }, { headers: NO_STORE });
}
