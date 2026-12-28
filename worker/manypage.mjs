/**
 * Urus Klip — konektor ManyPage lewat Brankas MCP (JSON-RPC tools/call).
 * Token hanya hidup di sisi worker: tidak pernah di-log atau dikembalikan ke klien.
 */
import fs from "node:fs";

export const MANYPAGE_TOOLS = new Set([
  "manypage_list_channels",
  "manypage_get_content_calendar",
  "manypage_validate_post",
  "manypage_create_draft",
  "manypage_prepare_schedule",
  "manypage_schedule_post",
]);
export const DEFAULT_TIMEZONE = "Asia/Jakarta";

export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[t.slice(0, eq).trim()] = v;
  }
  return out;
}

export function loadBrankasConfig({ envPath, env = process.env } = {}) {
  let file = {};
  try {
    if (envPath && fs.existsSync(envPath)) file = parseEnvText(fs.readFileSync(envPath, "utf-8"));
  } catch {
    // file rusak: anggap belum dikonfigurasi
  }
  const url = String(env.BRANKAS_MCP_URL || file.BRANKAS_MCP_URL || "").trim();
  const token = String(env.BRANKAS_MCP_TOKEN || file.BRANKAS_MCP_TOKEN || "").trim();
  return { url, token, configured: Boolean(url.startsWith("https://") && token) };
}

/** Parse respons MCP: JSON biasa atau SSE (text/event-stream). */
export function parseMcpResponse(text, contentType = "") {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("Respons Brankas kosong.");
  const isSse = /text\/event-stream/i.test(contentType) || /^(event|data|id|retry|:)/.test(raw);
  if (!isSse) {
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error("Respons Brankas bukan JSON yang valid.");
    }
  }
  const messages = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // abaikan event non-JSON (ping)
    }
  }
  const reply = messages.reverse().find((m) => m && (m.result !== undefined || m.error !== undefined));
  if (!reply) throw new Error("Respons SSE Brankas tidak berisi hasil.");
  return reply;
}

/** Ambil hasil tool dari result.content[].text (berupa JSON). */
export function extractToolResult(rpc) {
  if (rpc?.error) throw new Error(`Brankas menolak permintaan: ${rpc.error.message || "kesalahan tidak dikenal"}`);
  const result = rpc?.result;
  const texts = (Array.isArray(result?.content) ? result.content : [])
    .filter((c) => c && typeof c.text === "string")
    .map((c) => c.text);
  if (result?.isError) throw new Error(`ManyPage: ${texts.join(" ").slice(0, 300) || "tool gagal"}`);
  if (texts.length === 0) throw new Error("Hasil tool ManyPage kosong.");
  let data;
  try {
    data = JSON.parse(texts.join("\n"));
  } catch {
    throw new Error("Hasil tool ManyPage bukan JSON.");
  }
  if (data && typeof data === "object" && (data.success === false || data.ok === false)) {
    throw new Error(`ManyPage: ${String(data.error?.message || data.error || data.message || "permintaan ditolak").slice(0, 300)}`);
  }
  return data;
}

export function createManyPageClient({ getConfig, fetchImpl = fetch, timeoutMs = 30000 }) {
  let seq = 0;

  async function callTool(name, args = {}) {
    if (!MANYPAGE_TOOLS.has(name)) throw new Error(`Tool ManyPage tidak diizinkan: ${name}`);
    const cfg = getConfig();
    if (!cfg.configured) throw new Error("Kredensial Brankas MCP belum dikonfigurasi di server worker.");
    const scrub = (s) => String(s).split(cfg.token).join("[REDACTED]");
    try {
      const res = await fetchImpl(cfg.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Brankas MCP membalas HTTP ${res.status}.`);
      return extractToolResult(parseMcpResponse(await res.text(), res.headers.get("content-type") || ""));
    } catch (err) {
      if (err?.name === "TimeoutError") throw new Error("Brankas MCP tidak merespons (timeout).");
      throw new Error(scrub(err?.message || err));
    }
  }

  return { callTool };
}

function firstArray(data) {
  if (Array.isArray(data)) return data;
  for (const key of ["channels", "data", "items", "results"]) {
    const v = data?.[key];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") {
      const nested = firstArray(v);
      if (nested) return nested;
    }
  }
  return null;
}

/** Ringkas daftar channel; hanya field aman yang diteruskan. */
export function normalizeChannels(data) {
  const list = firstArray(data);
  if (!list) throw new Error("Format daftar channel ManyPage tidak dikenali.");
  const total = [data?.paging?.totalDocs, data?.total, data?.pagination?.total, data?.meta?.total, data?.data?.total, data?.data?.pagination?.total]
    .find((n) => Number.isFinite(n));
  return {
    total: total ?? null,
    channels: list
      .filter((c) => c && c.id !== undefined)
      .map((c) => ({
        id: String(c.id),
        name: String(c.name || c.username || c.id),
        platformType: String(c.platformType || ""),
        isConnected: Boolean(c.isConnected),
      })),
  };
}

export function findDraftId(data) {
  const id = data?.draftId ?? data?.draft?.id ?? data?.data?.draftId ?? data?.data?.draft?.id ?? data?.data?.id ?? data?.id;
  return id === undefined || id === null ? "" : String(id);
}
