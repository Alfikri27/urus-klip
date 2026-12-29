/** Klien worker Urus Klip (CPU Box). Jalur publik kadang 502 sebentar, jadi permintaan aman diulang. */
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HEADER = "x-urus-clip-bot-secret";
const TRANSIENT = [502, 503, 504, 520, 521, 522, 523, 524, 530];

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
      if (res && !TRANSIENT.includes(res.status)) return res;
      if (!retry || attempt >= tries) throw Object.assign(new Error("Server Urus Klip belum bisa dihubungi. Coba lagi sebentar."), { status: 502 });
      await sleep(retryMs);
    }
  }

  async function json(path, opts) {
    const res = await raw(path, opts);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok === false) {
      throw Object.assign(new Error(data?.error || `Server Urus Klip menolak (HTTP ${res.status}).`), { status: res.status });
    }
    return data;
  }

  const CLIP = "/api/integration/telegram-clip";
  const BOT = "/api/integration/telegram-bot";

  return {
    config: (info) => json(`${BOT}/config`, { method: "POST", body: info, retry: true }),
    pair: (info) => json(`${BOT}/pair`, { method: "POST", body: info }),
    bind: (info) => json(`${BOT}/bind`, { method: "POST", body: info, retry: true }),
    settings: () => json(`${CLIP}/settings`),
    accounts: async () => (await json(`${CLIP}/accounts`, { timeoutMs: 60_000 })).accounts,
    // requestId membuat pengulangan aman: job yang sama tidak dibuat dua kali.
    start: async (body) => (await json(`${CLIP}/jobs`, { method: "POST", body, retry: true })).job,
    job: async (id) => (await json(`${CLIP}/jobs/${id}`)).job,
    post: async (id, body) => (await json(`${CLIP}/jobs/${id}/post`, { method: "POST", body, timeoutMs: 60_000 })).job,
    cancel: async (id) => (await json(`${CLIP}/jobs/${id}/cancel`, { method: "POST", body: {}, retry: true })).job,
    async download(jobId, clipId, dest) {
      const res = await raw(`${CLIP}/jobs/${jobId}/clips/${encodeURIComponent(clipId)}/file`, { timeoutMs: 10 * 60_000 });
      if (!res.ok || !res.body) throw new Error(`File klip tidak bisa diambil (HTTP ${res.status}).`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
      return fs.statSync(dest).size;
    },
  };
}
