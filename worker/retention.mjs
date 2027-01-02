import fs from "node:fs";
import path from "node:path";
import { mustHoldSource } from "./streaming.mjs";

export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * 60;
export const DEFAULT_RETENTION_MINUTES = 10;
export const DEFAULT_RETENTION_DAYS = 7; // nilai lama, hanya untuk baca file pra-migrasi
export const MAX_RETENTION_MINUTES = 36500 * MINUTES_PER_DAY; // 100 tahun
export const VALID_RETENTION_DAYS = Object.freeze([0, 3, 7, 14]);
export const VALID_RETENTION_SET = new Set(VALID_RETENTION_DAYS);
export const CLEANUP_INTERVAL_MS = 2 * 60 * 1000; // 2 menit
export const STARTUP_CLEANUP_DELAY_MS = 8 * 1000; // 8 detik setelah startup

export const JOB_ID_RE = /^[a-zA-Z0-9_-]+$/;
export const ACTIVE_JOB_STATUSES = new Set([
  "queued",
  "downloading",
  "transcribing",
  "analyzing",
  "rendering",
  "uploading",
]);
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

export function minutesFromUnit(amount, unit) {
  const n = Number(amount);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error("Durasi harus bilangan bulat positif.");
  }
  const u = String(unit || "").trim().toLowerCase();
  if (u === "minutes" || u === "minute" || u === "menit") return n;
  if (u === "hours" || u === "hour" || u === "jam") return n * MINUTES_PER_HOUR;
  if (u === "days" || u === "day" || u === "hari") return n * MINUTES_PER_DAY;
  throw new Error("Satuan durasi tidak valid. Pilih Menit, Jam, atau Hari.");
}

export function formatRetentionDuration(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return "Nonaktif";
  if (m === MINUTES_PER_DAY) return "24 jam";
  if (m % MINUTES_PER_DAY === 0 && m >= 2 * MINUTES_PER_DAY) return `${m / MINUTES_PER_DAY} hari`;
  if (m % MINUTES_PER_HOUR === 0 && m >= MINUTES_PER_HOUR) return `${m / MINUTES_PER_HOUR} jam`;
  return `${m} menit`;
}

function parseInteger(raw) {
  if (typeof raw === "boolean" || raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isInteger(raw) ? raw : null;
  }
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    return Number(raw.trim());
  }
  return null;
}

export function validateRetentionMinutes(raw, { allowZero = true } = {}) {
  const parsed = parseInteger(raw);
  if (parsed === null) {
    throw new Error("Nilai retentionMinutes tidak valid. Isi bilangan bulat positif dalam menit, atau 0 untuk nonaktif.");
  }
  if (parsed === 0) {
    if (!allowZero) {
      throw new Error("Durasi retensi harus lebih dari 0. Untuk menonaktifkan, pilih Nonaktif.");
    }
    return 0;
  }
  if (parsed < 0) {
    throw new Error("Durasi retensi tidak boleh negatif.");
  }
  if (parsed > MAX_RETENTION_MINUTES) {
    throw new Error("Durasi retensi terlalu besar.");
  }
  return parsed;
}

export function validateRetentionDays(raw) {
  if (typeof raw === "boolean" || raw === null || raw === undefined) {
    throw new Error("Nilai retentionDays tidak valid. Isi bilangan bulat 0 atau lebih.");
  }
  const parsed = parseInteger(raw);
  if (parsed === null || parsed < 0) {
    throw new Error("Nilai retentionDays tidak valid. Isi bilangan bulat 0 atau lebih.");
  }
  if (parsed > 36500) {
    throw new Error("Nilai retentionDays terlalu besar.");
  }
  return parsed;
}

export function daysToMinutes(days) {
  const d = validateRetentionDays(days);
  return d === 0 ? 0 : d * MINUTES_PER_DAY;
}

export function minutesToDaysField(minutes) {
  const m = Number(minutes) || 0;
  if (m <= 0) return 0;
  return m / MINUTES_PER_DAY;
}

export function resolveRetentionMinutesFromPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Payload pengaturan retensi tidak valid.");
  }
  if (body.retentionMinutes !== undefined) {
    return validateRetentionMinutes(body.retentionMinutes);
  }
  if (body.retentionDays !== undefined) {
    return daysToMinutes(body.retentionDays);
  }
  throw new Error("Isi retentionMinutes (bilangan bulat menit) untuk menyimpan durasi retensi.");
}

function hasExplicitMinutes(raw) {
  return Boolean(raw && typeof raw === "object" && !Array.isArray(raw) && raw.retentionMinutes !== undefined);
}

function readLegacyDays(raw, fallback) {
  if (!raw || typeof raw !== "object") return fallback;
  if (raw.retentionDays === undefined) return fallback;
  try {
    return validateRetentionDays(raw.retentionDays);
  } catch {
    return fallback;
  }
}

export function defaultRetentionSettings() {
  return {
    retentionMinutes: DEFAULT_RETENTION_MINUTES,
    lastActiveRetentionMinutes: DEFAULT_RETENTION_MINUTES,
    retentionDays: minutesToDaysField(DEFAULT_RETENTION_MINUTES),
    lastActiveRetentionDays: minutesToDaysField(DEFAULT_RETENTION_MINUTES),
    retentionUnit: "minutes",
    lastCleanupAt: null,
    lastCleanupResult: null,
    updatedAt: null,
  };
}

export function normalizeRetentionSettings(raw) {
  const base = defaultRetentionSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { settings: base, migrated: false };
  }

  let retentionMinutes = base.retentionMinutes;
  let migrated = false;

  if (hasExplicitMinutes(raw)) {
    try {
      retentionMinutes = validateRetentionMinutes(raw.retentionMinutes);
    } catch {
      retentionMinutes = base.retentionMinutes;
    }
  } else {
    // File lama hanya punya retentionDays. Migrasi satu kali ke default 10 menit,
    // kecuali pengguna sudah menonaktifkan retensi (0).
    const legacyDays = readLegacyDays(raw, DEFAULT_RETENTION_DAYS);
    retentionMinutes = legacyDays === 0 ? 0 : DEFAULT_RETENTION_MINUTES;
    migrated = true;
  }

  let lastActiveRetentionMinutes = base.lastActiveRetentionMinutes;
  if (raw.lastActiveRetentionMinutes !== undefined) {
    try {
      const candidate = validateRetentionMinutes(raw.lastActiveRetentionMinutes, { allowZero: false });
      lastActiveRetentionMinutes = candidate;
    } catch {
      lastActiveRetentionMinutes = retentionMinutes > 0 ? retentionMinutes : base.lastActiveRetentionMinutes;
    }
  } else if (migrated) {
    lastActiveRetentionMinutes = retentionMinutes > 0 ? retentionMinutes : DEFAULT_RETENTION_MINUTES;
  } else if (raw.lastActiveRetentionDays !== undefined) {
    try {
      const legacyLast = validateRetentionDays(raw.lastActiveRetentionDays);
      lastActiveRetentionMinutes = legacyLast > 0 ? daysToMinutes(legacyLast) : base.lastActiveRetentionMinutes;
    } catch {
      lastActiveRetentionMinutes = retentionMinutes > 0 ? retentionMinutes : base.lastActiveRetentionMinutes;
    }
  } else if (retentionMinutes > 0) {
    lastActiveRetentionMinutes = retentionMinutes;
  }

  const lastCleanupAt =
    typeof raw.lastCleanupAt === "string" && raw.lastCleanupAt.trim() ? raw.lastCleanupAt.trim() : null;

  const lastCleanupResult =
    raw.lastCleanupResult && typeof raw.lastCleanupResult === "object" && !Array.isArray(raw.lastCleanupResult)
      ? raw.lastCleanupResult
      : null;

  const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt.trim() ? raw.updatedAt.trim() : null;

  const settings = {
    retentionMinutes,
    lastActiveRetentionMinutes,
    retentionDays: minutesToDaysField(retentionMinutes),
    lastActiveRetentionDays: minutesToDaysField(lastActiveRetentionMinutes),
    retentionUnit: "minutes",
    lastCleanupAt,
    lastCleanupResult,
    updatedAt,
  };

  return { settings, migrated };
}

function writeSettingsFile(settingsPath, settings) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
}

export function loadRetentionSettings(settingsPath) {
  if (!settingsPath || !fs.existsSync(settingsPath)) {
    return defaultRetentionSettings();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
    const { settings, migrated } = normalizeRetentionSettings(parsed);
    if (migrated) {
      const persisted = { ...settings, updatedAt: settings.updatedAt || new Date().toISOString() };
      writeSettingsFile(settingsPath, persisted);
      return persisted;
    }
    return settings;
  } catch {
    return defaultRetentionSettings();
  }
}

export function saveRetentionSettings(settingsPath, patch = {}) {
  const current = loadRetentionSettings(settingsPath);
  const next = { ...current };
  const incoming = typeof patch === "number" ? { retentionDays: patch } : patch || {};

  if (incoming.retentionMinutes !== undefined) {
    const valid = validateRetentionMinutes(incoming.retentionMinutes);
    next.retentionMinutes = valid;
    if (valid > 0) next.lastActiveRetentionMinutes = valid;
  } else if (incoming.retentionDays !== undefined) {
    const validDays = validateRetentionDays(incoming.retentionDays);
    const valid = daysToMinutes(validDays);
    next.retentionMinutes = valid;
    if (valid > 0) next.lastActiveRetentionMinutes = valid;
  }

  next.retentionDays = minutesToDaysField(next.retentionMinutes);
  next.lastActiveRetentionDays = minutesToDaysField(next.lastActiveRetentionMinutes);
  next.retentionUnit = "minutes";

  if (incoming.lastCleanupAt !== undefined) {
    next.lastCleanupAt = incoming.lastCleanupAt ? String(incoming.lastCleanupAt) : null;
  }
  if (incoming.lastCleanupResult !== undefined) {
    next.lastCleanupResult = incoming.lastCleanupResult || null;
  }
  next.updatedAt = new Date().toISOString();

  if (settingsPath) {
    writeSettingsFile(settingsPath, next);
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

export function isProtectedActiveJob(job, { isTransferActive } = {}) {
  if (!job || typeof job !== "object") return false;
  if (ACTIVE_JOB_STATUSES.has(job.status)) return true;
  // Hanya transfer yang benar-benar sedang berjalan di memori. Flag persisten
  // seperti filesHeld atau downloadState lama tidak menahan retensi.
  if (typeof isTransferActive === "function" && job.id && isTransferActive(job.id)) return true;
  return false;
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
    retentionMinutes: settings.retentionMinutes,
    retentionDays: settings.retentionDays,
    retentionEnabled: settings.retentionMinutes > 0,
    lastActiveRetentionMinutes: settings.lastActiveRetentionMinutes,
    lastActiveRetentionDays: settings.lastActiveRetentionDays,
    lastCleanupAt: settings.lastCleanupAt,
    lastCleanupResult: settings.lastCleanupResult,
    nextCleanupAt: settings.retentionMinutes > 0 ? nextCleanupAt || null : null,
    cleanedJobsCount,
  };
}

export function runRetentionCleanup({
  jobsDir,
  settingsPath,
  jobsMap = null,
  manual = false,
  nowMs = Date.now(),
  retentionMinutesOverride = undefined,
  retentionDaysOverride = undefined,
  isTransferActive = undefined,
} = {}) {
  const settings = loadRetentionSettings(settingsPath);

  let effectiveMinutes;
  if (retentionMinutesOverride !== undefined) {
    effectiveMinutes = validateRetentionMinutes(retentionMinutesOverride);
  } else if (retentionDaysOverride !== undefined) {
    effectiveMinutes = daysToMinutes(retentionDaysOverride);
  } else if (!manual) {
    if (settings.retentionMinutes === 0) {
      return {
        ok: true,
        skipped: true,
        reason: "retention_disabled",
        deletedFiles: 0,
        freedBytes: 0,
        freedMB: 0,
        cleanedJobs: 0,
        retentionMinutesUsed: 0,
        retentionDaysUsed: 0,
        manual: false,
        note: "Auto-hapus sedang nonaktif; tidak ada file yang dihapus.",
        ranAt: new Date(nowMs).toISOString(),
      };
    }
    effectiveMinutes = settings.retentionMinutes;
  } else {
    // Manual cleanup: gunakan retensi aktif; bila nonaktif (0), gunakan nilai terakhir yang aktif atau 10 menit
    effectiveMinutes =
      settings.retentionMinutes > 0
        ? settings.retentionMinutes
        : settings.lastActiveRetentionMinutes > 0
          ? settings.lastActiveRetentionMinutes
          : DEFAULT_RETENTION_MINUTES;
  }

  if (effectiveMinutes === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "retention_disabled",
      deletedFiles: 0,
      freedBytes: 0,
      freedMB: 0,
      cleanedJobs: 0,
      retentionMinutesUsed: 0,
      retentionDaysUsed: 0,
      manual: Boolean(manual),
      note: "Auto-hapus sedang nonaktif; tidak ada file yang dihapus.",
      ranAt: new Date(nowMs).toISOString(),
    };
  }

  const cutoffMs = effectiveMinutes * 60 * 1000;
  const durationLabel = formatRetentionDuration(effectiveMinutes);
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

    // Jangan hapus file job aktif atau transfer unduhan yang sedang berjalan di memori.
    if (isProtectedActiveJob(job, { isTransferActive })) continue;

    // Fold 4 menahan job web sampai unggahan VPS terverifikasi, paling lama 24 jam.
    if (String(process.env.URUS_RUNTIME || "").startsWith("Fold4") && job.source !== "telegram" && job.automation !== true) {
      const created = Date.parse(job.createdAt || 0) || 0;
      if (!created || nowMs - created < 24 * 60 * 60 * 1000) continue;
    }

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
    manual && settings.retentionMinutes === 0
      ? `Auto-hapus sedang nonaktif, pembersihan manual memakai batas ${durationLabel}.`
      : `Pembersihan memakai batas retensi ${durationLabel}.`;

  const result = {
    ok: true,
    deletedFiles,
    freedBytes,
    freedMB: roundMB(freedBytes),
    cleanedJobs,
    retentionMinutesUsed: effectiveMinutes,
    retentionDaysUsed: minutesToDaysField(effectiveMinutes),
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
