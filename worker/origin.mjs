/**
 * Urus Klip — daftar Origin yang boleh memakai /api/chat, /api/manypage/*,
 * /api/streaming/ensure, dan /api/clip-caption.
 * Catatan: Origin bisa dipalsukan klien non-browser; ini bukan pengganti autentikasi.
 */
const ALLOWED_ORIGINS = [
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/,
  /^https:\/\/urus-klip(-[a-z0-9-]+)?\.vercel\.app$/,
  /^https:\/\/([a-z0-9-]+\.)+sabaksentral\.com$/,
];

export function isAllowedOrigin(origin) {
  return typeof origin === "string" && ALLOWED_ORIGINS.some((re) => re.test(origin));
}

const ORIGIN_GUARDED = new Set(["/api/chat", "/api/gemini-usage", "/api/streaming/ensure", "/api/clip-caption"]);

/** true = request harus ditolak 403. Hanya GET status yang boleh tanpa Origin. */
export function isOriginBlocked(method, pathname, origin) {
  if (!ORIGIN_GUARDED.has(pathname) && !pathname.startsWith("/api/manypage/")) return false;
  if (origin === undefined && method === "GET" && pathname === "/api/manypage/status") return false;
  return !isAllowedOrigin(origin);
}
