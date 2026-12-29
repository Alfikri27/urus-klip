/**
 * Urus Klip — jalur "Urus Potong" untuk bot Telegram, memakai mesin Urus Potong yang asli (port 3890).
 * Worker Potong menghapus hasil 60 detik setelah selesai, jadi setiap part langsung disalin ke disk
 * Urus Klip begitu job selesai. Unduhan memakai ?download=1: hitung mundur dijeda selama transfer.
 */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseYoutubeId } from "./streaming.mjs";

export const POTONG_LOCAL_BASE = "http://127.0.0.1:3890";
const JOB_ID_RE = /^[A-Za-z0-9_-]+$/;
const FILE_RE = /^part-\d{1,5}\.mp4$/;
const MAX_WAIT_MS = 6 * 60 * 60_000;

export function createPotongProducer({ dir, base = POTONG_LOCAL_BASE, apiKey = "", ensureStreaming, fetchImpl = fetch, pollMs = 3000, now = () => Date.now() }) {
  const headers = apiKey ? { "x-api-key": apiKey } : {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Sisa salinan dari proses yang terputus restart tidak dipakai lagi.
  fs.rmSync(dir, { recursive: true, force: true });

  async function api(route, { method = "GET", body, timeoutMs = 60_000 } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}${route}`, {
        method,
        headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error("Worker Urus Potong belum bisa dihubungi. Coba lagi sebentar.");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw Object.assign(new Error(data?.error || `Worker Urus Potong menolak (HTTP ${res.status}).`), { status: res.status });
    return data;
  }

  async function downloadPart(jobId, filename, dest) {
    const res = await fetchImpl(`${base}/api/jobs/${jobId}/parts/${encodeURIComponent(filename)}?download=1`, {
      headers,
      signal: AbortSignal.timeout(30 * 60_000),
    });
    if (!res.ok || !res.body) throw new Error(`File ${filename} dari Urus Potong tidak bisa diambil (HTTP ${res.status}).`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
    if (!fs.statSync(dest).size) throw new Error(`File ${filename} dari Urus Potong kosong.`);
  }

  async function produce({ url, settings, onProgress, isCancelled = () => false }) {
    const videoId = parseYoutubeId(url);
    if (!videoId) throw new Error("Urus Potong hanya bisa memotong link YouTube.");
    const segmentSeconds = settings.potongDurasi;

    onProgress("Membaca info video", 3);
    const info = (await api("/api/info", { method: "POST", body: { url, segmentSeconds }, timeoutMs: 3 * 60_000 })).info || {};
    const videoTitle = String(info.title || "Video Urus Potong").replace(/\*/g, "").trim().slice(0, 120);

    // Versi lengkap disimpan dulu: bila gagal, tidak ada hasil potong yang terbuang.
    onProgress("Menyimpan versi lengkap ke Urus Streaming", 8);
    const saved = await ensureStreaming({ sourceUrl: url, videoId, videoTitle, title: videoTitle });
    if (!saved?.link) throw new Error("Versi lengkap belum tersimpan di Urus Streaming.");
    if (isCancelled()) return null;

    onProgress("Menyiapkan pemotongan", 30);
    const started = await api("/api/split", {
      method: "POST",
      body: { url, segmentSeconds, quality: settings.potongResolusi, title: info.title, channel: info.channel, thumbnail: info.thumbnail, durationSec: info.duration },
    });
    const potongId = String(started.jobId || "");
    if (!JOB_ID_RE.test(potongId)) throw new Error("Worker Urus Potong tidak mengembalikan ID job.");

    const startedAt = now();
    let job = started.job;
    let errors = 0;
    while (job?.status !== "done") {
      if (job?.status === "error") throw new Error(job.error || "Pemotongan gagal di Urus Potong.");
      if (isCancelled()) {
        // Job yang masih berjalan di Potong tidak bisa dihentikan; hasilnya terhapus sendiri.
        return null;
      }
      if (now() - startedAt > MAX_WAIT_MS) throw new Error("Pemotongan terlalu lama. Coba video lain.");
      await sleep(pollMs);
      try {
        job = (await api(`/api/jobs/${potongId}`)).job;
        errors = 0;
      } catch (err) {
        if (err.status === 404) throw new Error("Job Urus Potong sudah terhapus sebelum hasilnya sempat diambil.");
        if (++errors >= 10) throw err;
        continue;
      }
      onProgress(job?.message || "Memotong video", 30 + (Number(job?.percent) || 0) * 0.5);
    }

    const parts = (job.parts || []).filter((p) => FILE_RE.test(p.filename)).sort((a, b) => a.index - b.index);
    if (!parts.length) throw new Error("Urus Potong tidak menghasilkan part.");
    const outDir = path.join(dir, potongId);
    fs.mkdirSync(outDir, { recursive: true });
    const cleanup = () => fs.rmSync(outDir, { recursive: true, force: true });
    try {
      const clips = [];
      for (const [i, part] of parts.entries()) {
        if (isCancelled()) {
          cleanup();
          return null;
        }
        onProgress(`Mengambil part ${i + 1}/${parts.length}`, 80 + ((i + 1) / parts.length) * 14);
        const filePath = path.join(outDir, part.filename);
        await downloadPart(potongId, part.filename, filePath);
        clips.push({ clipId: part.filename.replace(/\.mp4$/, ""), title: `${videoTitle} — Part ${part.index}`, excerpt: "", filePath });
      }
      return { jobId: potongId, videoTitle, streamingLink: saved.link, clips, cleanup };
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  return produce;
}
