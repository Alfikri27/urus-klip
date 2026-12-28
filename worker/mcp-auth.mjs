/**
 * MCP privat Urus Klip. Fail closed: token kosong atau terlalu pendek menolak semua.
 * Token tidak pernah dikembalikan atau dicatat.
 */
import crypto from "node:crypto";
import fs from "node:fs";

export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

export function loadMcpToken({ envPath, env = process.env } = {}) {
  let file = {};
  try {
    if (envPath && fs.existsSync(envPath)) file = parseEnvText(fs.readFileSync(envPath, "utf-8"));
  } catch {
    file = {};
  }
  return String(env.URUS_KLIP_MCP_TOKEN || file.URUS_KLIP_MCP_TOKEN || "").trim();
}

export function bearerToken(header) {
  const raw = String(header || "");
  const match = raw.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : "";
}

export function isMcpAuthorized(provided, expected) {
  if (typeof expected !== "string" || expected.length < 16 || typeof provided !== "string" || !provided) return false;
  const hash = (s) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(hash(provided), hash(expected));
}
