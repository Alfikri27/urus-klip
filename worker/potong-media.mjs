/**
 * Salin part hasil Urus Potong ke worker Urus Clip agar ManyPage/Jadwal
 * memakai URL publik Clip. Tidak mengubah worker Potong.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_POTONG_BASE = "https://potong-api.sabaksentral.com";
const JOB_ID_RE = /^[a-zA-Z0-9_-]+$/;
const FILE_RE = /^[a-zA-Z0-9._-]+$/;
const MEDIA_RE = /^[a-f0-9]{32}\.mp4$/;
const MAX_BYTES = 800 * 1024 * 1024;

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function potongPublicBase(env = process.env) {
  return String(env.URUS_POTONG_PUBLIC_BASE || DEFAULT_POTONG_BASE).replace(/\/+$/, "");
}

export function createPotongMediaStore({ dir, publicBase, potongBase = potongPublicBase(), fetchImpl = fetch }) {
  fs.mkdirSync(dir, { recursive: true });

  function mediaPath(name) {
    if (!MEDIA_RE.test(String(name || ""))) return null;
    const file = path.join(dir, name);
    return fs.existsSync(file) ? file : null;
  }

  async function readJobMeta(jobId) {
    const id = String(jobId || "");
    if (!JOB_ID_RE.test(id)) throw fail("Job potong tidak valid.");
    const jobRes = await fetchImpl(`${potongBase}/api/jobs/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (jobRes.status === 404) throw fail("Job potong tidak ditemukan (mungkin sudah terhapus otomatis).", 404);
    if (!jobRes.ok) throw fail("Worker Urus Potong tidak bisa dibaca.", 502);
    const payload = await jobRes.json();
    const job = payload?.job;
    if (!job) throw fail("Job potong tidak ditemukan.", 404);
    return job;
  }

  async function holdPart({ jobId, filename }) {
    const id = String(jobId || "");
    const file = path.basename(String(filename || ""));
    if (!JOB_ID_RE.test(id) || !FILE_RE.test(file)) throw fail("Job atau file part potong tidak valid.");
    const jobRes = await fetchImpl(`${potongBase}/api/jobs/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (jobRes.status === 404) throw fail("Job potong tidak ditemukan (mungkin sudah terhapus otomatis).", 404);
    if (!jobRes.ok) throw fail("Worker Urus Potong tidak bisa dibaca.", 502);
    const payload = await jobRes.json();
    const job = payload?.job;
    const part = (job?.parts || []).find((p) => p.filename === file);
    if (!job || job.status !== "done" || !part) throw fail("Part hasil potong tidak ditemukan.", 404);

    const src = `${potongBase}/api/jobs/${encodeURIComponent(id)}/parts/${encodeURIComponent(file)}`;
    const videoRes = await fetchImpl(src);
    if (!videoRes.ok) throw fail("File part potong sudah tidak tersedia.", 410);
    const buf = Buffer.from(await videoRes.arrayBuffer());
    if (!buf.length) throw fail("File part potong kosong.", 410);
    if (buf.length > MAX_BYTES) throw fail("File part terlalu besar untuk disalin.", 413);

    const token = `${crypto.randomBytes(16).toString("hex")}.mp4`;
    const dest = path.join(dir, token);
    fs.writeFileSync(dest, buf);
    const title = String(job.title || "Video").replace(/\*/g, "").trim().slice(0, 120);
    return {
      jobId: id,
      clipId: file,
      fileName: file,
      mediaName: token,
      title: `${title} — Part ${part.index}`,
      videoUrl: `${publicBase}/media/potong/${token}`,
      size: buf.length,
      sourceUrl: job.url || "",
      videoId: job.videoId || "",
      sourceType: job.sourceType || "",
      videoTitle: title,
      excerpt: "",
    };
  }

  function removeMedia(name) {
    const file = mediaPath(name);
    if (!file) return false;
    try {
      fs.unlinkSync(file);
      return true;
    } catch {
      return false;
    }
  }

  return { holdPart, mediaPath, removeMedia, readJobMeta };
}
