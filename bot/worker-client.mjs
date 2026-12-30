/**
 * Klien worker Urus Klip (CPU Box). Jalur publik (Cloudflare Tunnel) bisa terputus sebentar.
 * Setiap error membawa `transient`: true berarti aman dipantau/dicoba lagi nanti.
 */
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HEADER = "x-urus-clip-bot-secret";
/** 408, 429, dan 5xx (termasuk 520-530 Cloudflare) dianggap sementara; 501/505 tidak. */
export const isTransientStatus = (status) => status === 408 || status === 429 || (status >= 500 && status < 600 && status !== 501 && status !== 505);
export const isTransient = (err) => (typeof err?.transient === "boolean" ? err.transient : isTransientStatus(err?.status));

const UNREACHABLE = "Server Urus Klip belum bisa dihubungi. Coba lagi sebentar.";
const unreachable = (status = 502) => Object.assign(new Error(UNREACHABLE), { status, transient: true });
// Gangguan di disk bot sendiri: mengulang unduhan tidak menolong.
const DISK_ERRORS = ["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS", "ENOENT", "EMFILE"];

export function createWorkerClient({ base, secret, fetchImpl = fetch, retryMs = 3000, tries = 4 }) {
  const root = String(base).replace(/\/+$/, "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function raw(path, { method = "GET", body, retry = method === "GET", timeoutMs = 30_000 } = {}) {
    for (let attempt = 1; ; attempt++) {
      let res = null;
      try {
        res = await fetchImpl(`${root}${path}`, {
          method,
          headers: { [HEADER]: secret, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // jaringan: dicoba lagi di bawah
      }
      if (res && !isTransientStatus(res.status)) return res;
      if (!retry || attempt >= tries) {
        if (res) return res;
        throw unreachable();
      }
      await sleep(retryMs);
    }
  }

  async function json(path, opts) {
    const res = await raw(path, opts);
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.ok !== false) return data;
    // fromWorker: jawaban datang dari worker sendiri, bukan dari Cloudflare/tunnel.
    const fromWorker = data?.ok === false && Boolean(data.error);
    // 200 tanpa JSON utuh = jawaban terpotong di jalan.
    const transient = isTransientStatus(res.status) || (res.ok && !data);
    const message = fromWorker ? data.error : transient ? UNREACHABLE : `Server Urus Klip menolak (HTTP ${res.status}).`;
    throw Object.assign(new Error(message), { status: res.status, transient, fromWorker });
  }

  const CLIP = "/api/integration/telegram-clip";
  const BOT = "/api/integration/telegram-bot";

  return {
    config: (info) => json(`${BOT}/config`, { method: "POST", body: info, retry: true }),
    pair: (info) => json(`${BOT}/pair`, { method: "POST", body: info }),
    bind: (info) => json(`${BOT}/bind`, { method: "POST", body: info, retry: true }),
    settings: () => json(`${CLIP}/settings`),
    accounts: async () => (await json(`${CLIP}/accounts`, { timeoutMs: 60_000 })).accounts,
    // start/job/cancel/download: satu percobaan saja; alur bot yang mengatur backoff dan masa tenggang.
    // requestId membuat pengulangan start aman: job yang sama tidak dibuat dua kali.
    start: async (body) => (await json(`${CLIP}/jobs`, { method: "POST", body })).job,
    job: async (id) => (await json(`${CLIP}/jobs/${id}`, { retry: false })).job,
    post: async (id, body) => (await json(`${CLIP}/jobs/${id}/post`, { method: "POST", body, timeoutMs: 60_000 })).job,
    cancel: async (id) => (await json(`${CLIP}/jobs/${id}/cancel`, { method: "POST", body: {} })).job,
    async download(jobId, clipId, dest) {
      const res = await raw(`${CLIP}/jobs/${jobId}/clips/${encodeURIComponent(clipId)}/file`, { retry: false, timeoutMs: 10 * 60_000 });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw Object.assign(new Error(`File klip tidak bisa diambil (HTTP ${res.status}).`), { status: res.status, transient: isTransientStatus(res.status) });
      }
      try {
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
      } catch (err) {
        if (DISK_ERRORS.includes(err.code)) throw Object.assign(err, { transient: false });
        throw unreachable();
      }
      const size = fs.statSync(dest).size;
      const expected = Number(res.headers.get("content-length")) || 0;
      if (expected && size !== expected) throw unreachable();
      return size;
    },
  };
}
