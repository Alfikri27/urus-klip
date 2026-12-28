/**
 * Urus Klip — Auto-Clipper mode "potong berurutan per 3 menit".
 * Pembagian part (murni) + folder kerja per video, terpisah dari folder job
 * supaya pembersihan job tidak menghapus sumber di tengah proses bertahap.
 */
import fs from "node:fs";
import path from "node:path";
import { clipTitleLine } from "./streaming.mjs";

export const SEGMENT_SECONDS = 180;
export const MIN_SEGMENT_SECONDS = 10;
export const MAX_SEGMENTS_PER_VIDEO = 60;
export const SEGMENT_BATCH = 4;
const ITEM_ID_RE = /^item-[a-f0-9]{12}$/;

/** Part 1 = 0-180, Part 2 = 180-360, dst. Sisa terakhir < minSeconds dibuang. */
export function splitSegments(duration, segmentSeconds = SEGMENT_SECONDS, minSeconds = MIN_SEGMENT_SECONDS, maxParts = MAX_SEGMENTS_PER_VIDEO) {
  const total = Number(duration);
  const step = Number(segmentSeconds);
  if (!Number.isFinite(total) || !Number.isFinite(step) || step <= 0) return [];
  const parts = [];
  for (let start = 0; start < total && parts.length < maxParts; start += step) {
    const end = Math.min(total, start + step);
    if (end - start < minSeconds) break;
    parts.push({ partNumber: parts.length + 1, startSec: start, endSec: Math.round(end * 100) / 100 });
  }
  return parts;
}

export const isEvenPart = (partNumber) => Number(partNumber) % 2 === 0;

/** Judul selalu memuat "Part N" walau judul video panjang. */
export function partTitle(videoTitle, partNumber) {
  const suffix = ` - Part ${partNumber}`;
  return `${clipTitleLine(videoTitle, "Video").slice(0, 80 - suffix.length).trim()}${suffix}`;
}

/**
 * analyze(url) -> job selesai dianalisis (sourcePath, meta)
 * ensureStreaming(job) -> menyimpan versi lengkap, mengembalikan { link, code }
 * render(workDir, sourcePath, parts) -> [{ clipId, filePath }]
 * discardSource(job) -> buang sumber di folder job setelah disalin
 */
export function createSegmentStore({ dir, analyze, ensureStreaming, render, discardSource }) {
  function workDir(itemId) {
    if (!ITEM_ID_RE.test(String(itemId))) throw new Error("ID antrean tidak valid.");
    return path.join(dir, itemId);
  }

  /** Idempoten: sumber yang sudah disiapkan dipakai lagi pada tahap berikutnya. */
  async function prepare({ url, itemId }) {
    const work = workDir(itemId);
    const metaPath = path.join(work, "segment.json");
    const source = path.join(work, "source.mp4");
    if (fs.existsSync(metaPath) && fs.existsSync(source)) {
      return JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    }
    const job = await analyze(url);
    const saved = await ensureStreaming(job);
    if (!saved?.link) throw new Error("Versi lengkap belum tersimpan di Urus Streaming.");
    fs.mkdirSync(work, { recursive: true });
    fs.copyFileSync(job.sourcePath, source);
    for (const name of ["transcript.json", "analysis.json"]) {
      const from = path.join(path.dirname(job.sourcePath), name);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(work, name));
    }
    const meta = {
      jobId: job.id,
      videoTitle: job.meta?.title || "",
      duration: Number(job.meta?.duration) || 0,
      streamingLink: saved.link,
      streamingCode: saved.code || null,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf-8");
    discardSource?.(job);
    return meta;
  }

  function renderParts({ itemId, parts }) {
    const work = workDir(itemId);
    return render(work, path.join(work, "source.mp4"), parts);
  }

  function cleanup(itemId) {
    try {
      fs.rmSync(workDir(itemId), { recursive: true, force: true });
    } catch {
      // terkunci (render masih berjalan): biarkan
    }
  }

  return { prepare, render: renderParts, cleanup };
}
