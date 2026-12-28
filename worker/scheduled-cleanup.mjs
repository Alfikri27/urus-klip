/**
 * Urus Klip — hapus file video klip segera setelah jadwalnya dikonfirmasi ManyPage.
 *
 * Aturan:
 * - Hanya dipanggil setelah manypage_schedule_post berhasil.
 * - Yang dihapus persis file yang dikirim ke ManyPage; hasil render ulang tidak disentuh.
 * - Riwayat teks (job.json, subtitle, thumbnail) dipertahankan.
 * - Sumber & zip baru dihapus bila tidak ada lagi klip hasil render yang tersisa.
 * - Tidak pernah melempar error: jadwal sudah berhasil, gagal hapus tidak boleh menggagalkannya.
 */
import fs from "node:fs";
import path from "node:path";
import { ACTIVE_JOB_STATUSES, listDeletableJobFiles, resolveSafeJobDir } from "./retention.mjs";
import { mustHoldSource } from "./streaming.mjs";

function tryUnlink(filePath) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false; // terkunci / sudah tidak ada: biar retensi yang membersihkan
  }
}

/**
 * fileName: file yang dikirim ke ManyPage (default: file klip saat ini).
 * matches(filePath, stat): pastikan isinya masih file yang dijadwalkan.
 */
export function removeScheduledClip({ jobsDir, jobs, jobId, clipId, fileName, matches, saveJob, now = () => Date.now() }) {
  const result = { fileRemoved: false, jobExpired: false };
  try {
    const job = jobs?.get(String(jobId || ""));
    const jobDir = resolveSafeJobDir(jobsDir, String(jobId || ""));
    if (!job || !jobDir) return result;
    const rendered = Array.isArray(job.renderedClips) ? job.renderedClips : [];
    const clip = rendered.find((c) => c?.id === clipId);
    const name = path.basename(String(fileName || clip?.fileName || ""));
    if (path.extname(name).toLowerCase() !== ".mp4") return result;

    const clipsDir = path.join(jobDir, "clips");
    const filePath = path.join(clipsDir, name);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || (matches && !matches(filePath, stat))) return result;
    if (!tryUnlink(filePath)) return result;
    result.fileRemoved = true;

    const at = new Date(now()).toISOString();
    if (clip && path.basename(String(clip.fileName || "")) === name) {
      clip.fileAvailable = false;
      clip.removedAfterScheduleAt = at;
    }

    // Sumber & zip hanya dibuang bila tidak ada render berjalan dan tidak ada klip tersisa.
    const clipLeft = rendered.some((c) => c?.fileName && fs.existsSync(path.join(clipsDir, path.basename(String(c.fileName)))));
    if (!clipLeft && !ACTIVE_JOB_STATUSES.has(job.status)) {
      const holdSource = mustHoldSource(job);
      for (const f of listDeletableJobFiles(jobsDir, job.id)) {
        if (f.relDir === "") {
          if (holdSource) continue;
          tryUnlink(f.filePath);
        }
      }
      if (listDeletableJobFiles(jobsDir, job.id).length === 0) {
        job.fileStatus = "expired";
        job.filesCleanedAt = at;
        result.jobExpired = true;
      }
    }

    if (saveJob) saveJob(job);
    else fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job, null, 2), "utf-8");
  } catch {
    // abaikan: lihat catatan di atas
  }
  return result;
}

/** Isi kedua file identik (dipakai untuk mencocokkan salinan media otomatisasi). */
export function sameContent(a, b) {
  try {
    if (fs.statSync(a).size !== fs.statSync(b).size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}
