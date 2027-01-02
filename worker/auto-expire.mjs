import fs from "node:fs";
import path from "node:path";
import { mustHoldSource } from "./streaming.mjs";

/**
 * Urus Klip — hitung mundur unduh & hapus otomatis.
 *
 * Aturan:
 * - Hanya job yang render-nya selesai SETELAH fitur aktif (markRenderDone) yang diberi
 *   autoDeleteAfterDownload=true + downloadDeadlineAt. Job lama tanpa flag TIDAK PERNAH disentuh.
 * - Deadline selalu disimpan di job.json sehingga timer dapat dipulihkan setelah worker restart.
 * - Unduhan sungguhan (?download=1 tanpa Range, atau ZIP) menghentikan timer 60 detik. Setelah
 *   transfer selesai penuh: ZIP -> hapus job setelah jeda singkat; klip satuan -> jendela aman
 *   (TTL sejak unduhan terakhir) atau hapus cepat bila semua klip sudah diunduh.
 * - Preview/Range tidak dihitung unduh; hanya menahan penghapusan selama stream masih berjalan.
 */

export const DEFAULT_DOWNLOAD_TTL_MS = 60000;
export const FINISH_GRACE_MAX_MS = 5000;
export const BUSY_RETRY_MS = 5000;

export function resolveDownloadTtlMs(env = process.env) {
  const raw = env && env.URUS_KLIP_DOWNLOAD_TTL_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_DOWNLOAD_TTL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 10) return DEFAULT_DOWNLOAD_TTL_MS;
  return Math.floor(n);
}

const JOB_ID_RE = /^[a-zA-Z0-9_-]+$/;
const ACTIVE = new Set(["analyzing", "rendering"]);

export function createAutoExpire({
  jobs,
  jobsDir,
  saveJob,
  ttlMs = DEFAULT_DOWNLOAD_TTL_MS,
  now = () => Date.now(),
  setTimer = (fn, ms) => {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === "function") t.unref();
    return t;
  },
  clearTimer = (t) => clearTimeout(t),
  onDeleted = null,
} = {}) {
  const timers = new Map(); // jobId -> timer handle
  const inflight = new Map(); // jobId -> number of active transfers (download + preview)
  const inflightDownloads = new Map(); // jobId -> number of active real downloads
  const graceMs = Math.min(FINISH_GRACE_MAX_MS, ttlMs);

  function isFlagged(job) {
    return Boolean(job && job.autoDeleteAfterDownload === true && job.downloadDeadlineAt);
  }

  function cancelTimer(id) {
    const t = timers.get(id);
    if (t !== undefined) {
      clearTimer(t);
      timers.delete(id);
    }
  }

  function schedule(id, delayMs) {
    cancelTimer(id);
    timers.set(
      id,
      setTimer(() => {
        timers.delete(id);
        fire(id);
      }, Math.max(0, delayMs))
    );
  }

  function setDeadline(job, ms, state) {
    job.downloadDeadlineAt = new Date(now() + ms).toISOString();
    if (state) job.downloadState = state;
    saveJob(job);
    schedule(job.id, ms);
  }

  function deleteJob(id) {
    cancelTimer(id);
    inflight.delete(id);
    inflightDownloads.delete(id);
    if (!JOB_ID_RE.test(id)) return false;
    const root = path.resolve(jobsDir);
    const target = path.resolve(root, id);
    const rel = path.relative(root, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    fs.rmSync(target, { recursive: true, force: true });
    jobs.delete(id);
    if (typeof onDeleted === "function") {
      try {
        onDeleted(id);
      } catch {
        // abaikan
      }
    }
    return true;
  }

  function fire(id) {
    const job = jobs.get(id);
    if (!isFlagged(job)) return false; // job lama / tidak berflag: tidak pernah dihapus
    if (ACTIVE.has(job.status)) return false; // sedang render ulang
    if ((inflight.get(id) || 0) > 0) {
      schedule(id, BUSY_RETRY_MS); // transfer berjalan: tunda
      return false;
    }
    if (mustHoldSource(job)) {
      schedule(id, BUSY_RETRY_MS); // sumber YouTube ditahan sampai versi lengkap tersimpan
      return false;
    }
    return deleteJob(id);
  }

  function clipNames(job) {
    return (Array.isArray(job.renderedClips) ? job.renderedClips : [])
      .filter((c) => c && c.fileName && c.fileAvailable !== false)
      .map((c) => path.basename(String(c.fileName)));
  }

  /** Dipanggil saat status render menjadi "done". */
  function markRenderDone(job) {
    // Fold 4: job web menunggu unggahan VPS terverifikasi, bukan hapus 60 detik.
    if (String(process.env.URUS_RUNTIME || "").startsWith("Fold4") && job.automation !== true && job.source !== "telegram") {
      cancelTimer(job.id);
      job.autoDeleteAfterDownload = false;
      job.downloadDeadlineAt = null;
      job.downloadState = null;
      saveJob(job);
      return job;
    }
    // Job otomatisasi tidak pernah diberi hapus otomatis.
    if (job.automation === true) {
      cancelTimer(job.id);
      job.autoDeleteAfterDownload = false;
      job.downloadDeadlineAt = null;
      job.downloadState = null;
      saveJob(job);
      return job;
    }
    job.autoDeleteAfterDownload = true;
    job.downloadState = "pending";
    job.downloadedClips = [];
    job.zipDownloaded = false;
    setDeadline(job, ttlMs, "pending");
    return job;
  }

  /** Batalkan hapus otomatis (mis. klip sedang disiapkan untuk ManyPage). */
  function hold(id) {
    const job = jobs.get(id);
    if (!isFlagged(job)) return false;
    cancelTimer(id);
    job.autoDeleteAfterDownload = false;
    job.downloadDeadlineAt = null;
    job.downloadState = null;
    saveJob(job);
    return true;
  }

  /** Pulihkan timer setelah worker restart. Job tanpa flag diabaikan. */
  function restore() {
    let restored = 0;
    for (const job of jobs.values()) {
      if (!isFlagged(job)) continue;
      if (ACTIVE.has(job.status)) continue;
      const deadline = Date.parse(job.downloadDeadlineAt);
      const delay = Number.isFinite(deadline) ? deadline - now() : 0;
      schedule(job.id, delay);
      restored += 1;
    }
    return restored;
  }

  /** Klik unduh dari UI (sebelum browser mulai mengunduh): batalkan expiry, beri grace. */
  function downloadIntent(id) {
    const job = jobs.get(id);
    if (!job) return { ok: false, notFound: true };
    if (!isFlagged(job)) return { ok: true, tracked: false };
    setDeadline(job, ttlMs, "downloading");
    return { ok: true, tracked: true, downloadDeadlineAt: job.downloadDeadlineAt, downloadState: job.downloadState };
  }

  /**
   * Mulai transfer. kind: "clip" | "zip" | "preview".
   * Mengembalikan handle { finish(), abort() }.
   */
  function beginTransfer(id, { kind = "preview", file = "" } = {}) {
    const job = jobs.get(id);
    const tracked = isFlagged(job);
    const isDownload = kind === "clip" || kind === "zip";
    inflight.set(id, (inflight.get(id) || 0) + 1);
    if (isDownload) inflightDownloads.set(id, (inflightDownloads.get(id) || 0) + 1);

    if (tracked && isDownload) {
      cancelTimer(id);
      setDeadline(job, ttlMs, "downloading");
    }

    let closed = false;
    function release() {
      inflight.set(id, Math.max(0, (inflight.get(id) || 1) - 1));
      if (isDownload) inflightDownloads.set(id, Math.max(0, (inflightDownloads.get(id) || 1) - 1));
    }

    return {
      finish() {
        if (closed) return;
        closed = true;
        release();
        const cur = jobs.get(id);
        if (!isFlagged(cur) || !isDownload) return;
        if (kind === "zip") {
          cur.zipDownloaded = true;
          cur.downloadState = "downloaded";
          setDeadline(cur, graceMs, "downloaded");
          return;
        }
        const list = Array.isArray(cur.downloadedClips) ? cur.downloadedClips : [];
        const name = path.basename(String(file));
        if (name && !list.includes(name)) list.push(name);
        cur.downloadedClips = list;
        const all = clipNames(cur);
        const allDone = all.length > 0 && all.every((n) => list.includes(n));
        if (allDone || cur.zipDownloaded) {
          setDeadline(cur, graceMs, "downloaded");
        } else {
          // sebagian klip: jendela aman diperpanjang sejak unduhan terakhir selesai
          setDeadline(cur, ttlMs, "partial");
        }
      },
      abort() {
        if (closed) return;
        closed = true;
        release();
        const cur = jobs.get(id);
        if (!isFlagged(cur) || !isDownload) return;
        // transfer putus: jangan hapus sekarang, jadwalkan ulang jendela aman
        setDeadline(cur, ttlMs, "downloading");
      },
    };
  }

  function info(job) {
    const flagged = isFlagged(job);
    return {
      autoDeleteAfterDownload: flagged,
      downloadDeadlineAt: flagged ? job.downloadDeadlineAt : null,
      downloadState: flagged ? job.downloadState || "pending" : null,
      downloadedClips: flagged && Array.isArray(job.downloadedClips) ? job.downloadedClips : [],
      downloadTtlMs: ttlMs,
      serverTime: new Date(now()).toISOString(),
    };
  }

  function pendingTimers() {
    return timers.size;
  }

  /** Transfer unduh/preview yang sedang berjalan di memori; hilang setelah proses selesai atau worker restart. */
  function hasActiveTransfer(id) {
    return (inflight.get(id) || 0) > 0;
  }

  return {
    hold,
    markRenderDone,
    restore,
    downloadIntent,
    beginTransfer,
    info,
    deleteJob,
    fire,
    pendingTimers,
    isFlagged,
    hasActiveTransfer,
    ttlMs,
  };
}
