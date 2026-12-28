import fs from "node:fs";
import path from "node:path";
import { mustHoldSource } from "./streaming.mjs";

export const VALID_RETENTION_DAYS = Object.freeze([0, 3, 7, 14]);
export const VALID_RETENTION_SET = new Set(VALID_RETENTION_DAYS);
export const DEFAULT_RETENTION_DAYS = 7;
export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 jam
export const STARTUP_CLEANUP_DELAY_MS = 8 * 1000; // 8 detik setelah startup

export const JOB_ID_RE = /^[a-zA-Z0-9_-]+$/;
export const ACTIVE_JOB_STATUSES = new Set(["analyzing", "rendering"]);

// Ekstensi file video fisik & arsip zip yang dibersihkan saat melewati batas retensi
export const VIDEO_FILE_EXTENSIONS = new Set([
  ".mp4",
  ".mkv",
  ".webm",
  ".mov",
  ".avi",
  ".m4v",
  ".tmp",
  ".zip",
]);

// Ekstensi catatan riwayat teks, subtitle, overlay & thumbnail yang WAJIB dipertahankan
export const PRESERVED_FILE_EXTENSIONS = new Set([
  ".json",
  ".json3",
  ".ass",
  ".srt",
  ".vtt",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".txt",
]);

export function roundMB(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  return Math.round((b / (1024 * 1024)) * 100) / 100;
}

export function validateRetentionDays(raw) {
  if (typeof raw === "boolean" || raw === null || raw === undefined) {
    throw new Error("Nilai retentionDays tidak valid. Pilihan yang diizinkan: 3, 7, 14 hari, atau 0 (nonaktif).");
  }
  let parsed;
  if (typeof raw === "number") {
    parsed = raw;
  } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    parsed = Number(raw.trim());
  } else {
    throw new Error("Nilai retentionDays tidak valid. Pilihan yang diizinkan: 3, 7, 14 hari, atau 0 (nonaktif).");
  }
  if (!Number.isInteger(parsed) || !VALID_RETENTION_SET.has(parsed)) {
    throw new Error("Nilai retentionDays tidak valid. Pilihan yang diizinkan: 3, 7, 14 hari, atau 0 (nonaktif).");
  }
  return parsed;
}

export function defaultRetentionSettings() {
  return {
    retentionDays: DEFAULT_RETENTION_DAYS,
    lastActiveRetentionDays: DEFAULT_RETENTION_DAYS,
    lastCleanupAt: null,
    lastCleanupResult: null,
    updatedAt: null,
  };
}

export function normalizeRetentionSettings(raw) {
  const base = defaultRetentionSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;

  let retentionDays = base.retentionDays;
  try {
    if (raw.retentionDays !== undefined) {
      retentionDays = validateRetentionDays(raw.retentionDays);
    }
  } catch {
    retentionDays = base.retentionDays;
  }

  let lastActiveRetentionDays = base.lastActiveRetentionDays;
  try {
    if (raw.lastActiveRetentionDays !== undefined) {
      const candidate = validateRetentionDays(raw.lastActiveRetentionDays);
      if (candidate > 0) lastActiveRetentionDays = candidate;
    } else if (retentionDays > 0) {
      lastActiveRetentionDays = retentionDays;
    }
  } catch {
    lastActiveRetentionDays = retentionDays > 0 ? retentionDays : base.lastActiveRetentionDays;
  }

  const lastCleanupAt =
    typeof raw.lastCleanupAt === "string" && raw.lastCleanupAt.trim() ? raw.lastCleanupAt.trim() : null;

  const lastCleanupResult =
    raw.lastCleanupResult && typeof raw.lastCleanupResult === "object" && !Array.isArray(raw.lastCleanupResult)
      ? raw.lastCleanupResult
      : null;

  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt.trim() ? raw.updatedAt.trim() : null;

  return {
    retentionDays,
    lastActiveRetentionDays,
    lastCleanupAt,
    lastCleanupResult,
    updatedAt,
  };
}

export function loadRetentionSettings(settingsPath) {
  if (!settingsPath || !fs.existsSync(settingsPath)) {
    return defaultRetentionSettings();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
    return normalizeRetentionSettings(parsed);
  } catch {
    return defaultRetentionSettings();
  }
}

export function saveRetentionSettings(settingsPath, patch = {}) {
  const current = loadRetentionSettings(settingsPath);
  const next = { ...current };

  if (patch.retentionDays !== undefined) {
    const valid = validateRetentionDays(patch.retentionDays);
    next.retentionDays = valid;
    if (valid > 0) {
      next.lastActiveRetentionDays = valid;
    }
  }

  if (patch.lastCleanupAt !== undefined) {
    next.lastCleanupAt = patch.lastCleanupAt ? String(patch.lastCleanupAt) : null;
  }
  if (patch.lastCleanupResult !== undefined) {
    next.lastCleanupResult = patch.lastCleanupResult || null;
  }
  next.updatedAt = new Date().toISOString();

  if (settingsPath) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2) + "\n", "utf-8");
  }
  return next;
}

export function isSafeChildPath(parentDir, targetPath) {
  if (!parentDir || !targetPath) return false;
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Menentukan apakah file di dalam folder job (root atau clips/) termasuk file video fisik / zip
 * yang boleh dihapus oleh retensi. File metadata, transkrip, subtitle, overlay PNG, dan thumbnail JPG
 * TIDAK PERNAH ditandai untuk dihapus.
 */
export function isDeletableJobFile(relDir, fileName) {
  if (typeof fileName !== "string" || !fileName.trim()) return false;
  const base = path.basename(fileName);
  if (base !== fileName || base === "." || base === "..") return false;

  const ext = path.extname(base).toLowerCase();
  if (PRESERVED_FILE_EXTENSIONS.has(ext)) {
    return false;
  }

  if (VIDEO_FILE_EXTENSIONS.has(ext)) {
    return true;
  }

  // Video mentah dengan prefix source.* atau upload_raw.* (mis. source.part, upload_raw.ts, dsb.)
  if (relDir === "") {
    const lower = base.toLowerCase();
    if (lower.startsWith("source.") || lower.startsWith("upload_raw.")) {
      return true;
    }
  }

  return false;
}

export function resolveSafeJobDir(jobsDir, jobId) {
  if (typeof jobId !== "string" || !JOB_ID_RE.test(jobId)) return null;
  const candidate = path.resolve(jobsDir, jobId);
  if (!isSafeChildPath(jobsDir, candidate)) return null;
  return candidate;
}

export function listDeletableJobFiles(jobsDir, jobId) {
  const jobDir = resolveSafeJobDir(jobsDir, jobId);
  if (!jobDir || !fs.existsSync(jobDir)) return [];

  let dirStat;
  try {
    dirStat = fs.lstatSync(jobDir);
  } catch {
    return [];
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return [];

  const found = [];
  const scanDirs = [
    { relDir: "", absDir: jobDir },
    { relDir: "clips", absDir: path.join(jobDir, "clips") },
  ];

  for (const { relDir, absDir } of scanDirs) {
    if (!fs.existsSync(absDir)) continue;
    let st;
    try {
      st = fs.lstatSync(absDir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;

    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (!isDeletableJobFile(relDir, entry.name)) continue;

      const fullPath = path.resolve(absDir, entry.name);
      if (!isSafeChildPath(jobDir, fullPath)) continue;

      let fileStat;
      try {
        fileStat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) continue;

      found.push({
        filePath: fullPath,
        fileName: entry.name,
        relDir,
        sizeBytes: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
      });
    }
  }

  return found;
}

function readJobFromDisk(jobDir) {
  const jp = path.join(jobDir, "job.json");
  if (!fs.existsSync(jp)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(jp, "utf-8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function writeJobToDisk(jobDir, job) {
  const jp = path.join(jobDir, "job.json");
  fs.writeFileSync(jp, JSON.stringify(job, null, 2), "utf-8");
}

function collectJobIds(jobsDir, jobsMap) {
  const ids = new Set();
  if (jobsMap && typeof jobsMap.keys === "function") {
    for (const id of jobsMap.keys()) {
      if (typeof id === "string" && JOB_ID_RE.test(id)) ids.add(id);
    }
  }
  if (jobsDir && fs.existsSync(jobsDir)) {
    try {
      for (const entry of fs.readdirSync(jobsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (JOB_ID_RE.test(entry.name)) ids.add(entry.name);
      }
    } catch {
      // ignore read errors
    }
  }
  return Array.from(ids);
}

export function getStorageSummary({ jobsDir, settingsPath, jobsMap = null, nextCleanupAt = null } = {}) {
  const settings = loadRetentionSettings(settingsPath);
  const jobIds = collectJobIds(jobsDir, jobsMap);

  let activeFileCount = 0;
  let activeBytes = 0;
  let historyCount = 0;
  let cleanedJobsCount = 0;

  for (const jobId of jobIds) {
    const jobDir = resolveSafeJobDir(jobsDir, jobId);
    const job = (jobsMap && jobsMap.get(jobId)) || (jobDir ? readJobFromDisk(jobDir) : null);
    if (job) {
      historyCount += 1;
      if (job.fileStatus === "expired") {
        cleanedJobsCount += 1;
      }
    }

    const files = listDeletableJobFiles(jobsDir, jobId);
    for (const f of files) {
      activeFileCount += 1;
      activeBytes += f.sizeBytes;
    }
  }

  return {
    ok: true,
    activeFileCount,
    activeBytes,
    activeMB: roundMB(activeBytes),
    historyCount,
    retentionDays: settings.retentionDays,
    retentionEnabled: settings.retentionDays > 0,
    lastActiveRetentionDays: settings.lastActiveRetentionDays,
    lastCleanupAt: settings.lastCleanupAt,
    lastCleanupResult: settings.lastCleanupResult,
    nextCleanupAt: settings.retentionDays > 0 ? nextCleanupAt || null : null,
    cleanedJobsCount,
  };
}

export function runRetentionCleanup({
  jobsDir,
  settingsPath,
  jobsMap = null,
  manual = false,
  nowMs = Date.now(),
  retentionDaysOverride = undefined,
} = {}) {
  const settings = loadRetentionSettings(settingsPath);

  let effectiveDays;
  if (retentionDaysOverride !== undefined) {
    effectiveDays = validateRetentionDays(retentionDaysOverride);
  } else if (!manual) {
    if (settings.retentionDays === 0) {
      return {
        ok: true,
        skipped: true,
        reason: "retention_disabled",
        deletedFiles: 0,
        freedBytes: 0,
        freedMB: 0,
        cleanedJobs: 0,
        retentionDaysUsed: 0,
        manual: false,
        note: "Auto-hapus sedang nonaktif; tidak ada file yang dihapus.",
        ranAt: new Date(nowMs).toISOString(),
      };
    }
    effectiveDays = settings.retentionDays;
  } else {
    // Manual cleanup: gunakan retensi aktif; bila nonaktif (0), gunakan nilai terakhir yang aktif atau 7 hari
    effectiveDays =
      settings.retentionDays > 0
        ? settings.retentionDays
        : settings.lastActiveRetentionDays > 0
          ? settings.lastActiveRetentionDays
          : DEFAULT_RETENTION_DAYS;
  }

  if (effectiveDays === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "retention_disabled",
      deletedFiles: 0,
      freedBytes: 0,
      freedMB: 0,
      cleanedJobs: 0,
      retentionDaysUsed: 0,
      manual: Boolean(manual),
      note: "Auto-hapus sedang nonaktif; tidak ada file yang dihapus.",
      ranAt: new Date(nowMs).toISOString(),
    };
  }

  const cutoffMs = effectiveDays * 24 * 60 * 60 * 1000;
  const nowIso = new Date(nowMs).toISOString();
  const jobIds = collectJobIds(jobsDir, jobsMap);

  let deletedFiles = 0;
  let freedBytes = 0;
  let cleanedJobs = 0;

  for (const jobId of jobIds) {
    const jobDir = resolveSafeJobDir(jobsDir, jobId);
    if (!jobDir || !fs.existsSync(jobDir)) continue;

    const job = (jobsMap && jobsMap.get(jobId)) || readJobFromDisk(jobDir);
    if (!job) continue;

    // Lewati job yang sedang berjalan (analyzing / rendering)
    if (ACTIVE_JOB_STATUSES.has(job.status)) continue;

    const candidateFiles = listDeletableJobFiles(jobsDir, jobId);
    if (candidateFiles.length === 0) continue;

    let jobDeletedCount = 0;
    for (const file of candidateFiles) {
      if (!isSafeChildPath(jobsDir, file.filePath)) continue;
      const ageMs = nowMs - file.mtimeMs;
      if (ageMs >= cutoffMs) {
        if (file.relDir === "" && mustHoldSource(job)) continue;
        try {
          fs.unlinkSync(file.filePath);
          deletedFiles += 1;
          freedBytes += file.sizeBytes;
          jobDeletedCount += 1;
        } catch {
          // Abaikan bila file terkunci atau sudah tidak ada
        }
      }
    }

    if (jobDeletedCount > 0) {
      const remainingFiles = listDeletableJobFiles(jobsDir, jobId);

      // Perbarui status ketersediaan file per klip hasil render (tanpa menghapus metadata klip)
      if (Array.isArray(job.renderedClips) && job.renderedClips.length > 0) {
        job.renderedClips = job.renderedClips.map((clip) => {
          if (!clip || typeof clip !== "object") return clip;
          const base = clip.fileName ? path.basename(String(clip.fileName)) : "";
          const clipFilePath = base ? path.join(jobDir, "clips", base) : "";
          const exists = Boolean(clipFilePath && isSafeChildPath(jobDir, clipFilePath) && fs.existsSync(clipFilePath));
          return {
            ...clip,
            fileAvailable: exists,
          };
        });
      }

      if (remainingFiles.length === 0) {
        if (job.fileStatus !== "expired") {
          cleanedJobs += 1;
        }
        job.fileStatus = "expired";
        job.filesCleanedAt = nowIso;
      }

      // Jangan mengubah job.status; hanya simpan metadata retensi terbaru ke job.json & registry in-memory
      try {
        writeJobToDisk(jobDir, job);
      } catch {
        // ignore write failure
      }
      if (jobsMap && typeof jobsMap.set === "function") {
        jobsMap.set(job.id || jobId, job);
      }
    }
  }

  const note =
    manual && settings.retentionDays === 0
      ? `Auto-hapus sedang nonaktif, pembersihan manual memakai batas ${effectiveDays} hari.`
      : `Pembersihan memakai batas retensi ${effectiveDays} hari.`;

  const result = {
    ok: true,
    deletedFiles,
    freedBytes,
    freedMB: roundMB(freedBytes),
    cleanedJobs,
    retentionDaysUsed: effectiveDays,
    manual: Boolean(manual),
    note,
    ranAt: nowIso,
  };

  if (settingsPath) {
    saveRetentionSettings(settingsPath, {
      lastCleanupAt: nowIso,
      lastCleanupResult: result,
    });
  }

  return result;
}
