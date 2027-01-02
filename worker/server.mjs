#!/usr/bin/env node
/**
 * Urus Klip — Worker HTTP API + MCP Server (port 3891)
 * Endpoints:
 *   GET    /health  (alias: /api/health)
 *   GET    /api/settings
 *   POST   /api/settings  (alias: POST /api/ai-key)
 *   DELETE /api/ai-key
 *   GET    /api/cookies/status
 *   POST   /api/cookies
 *   DELETE /api/cookies
 *   POST   /api/analyze         (JSON YouTube/Drive atau multipart/form-data upload)
 *   POST   /api/render          (Render 1 atau banyak klip terpilih)
 *   GET    /api/music
 *   GET    /api/music/:id/audio (Range streaming)
 *   POST   /api/music/upload    (multipart audio/video -> permanen)
 *   POST   /api/music/import-url (JSON { url, name? } -> yt-dlp + ffmpeg mp3 192k)
 *   POST   /api/music/defaults  (JSON { musicEnabled, musicId, musicVolume })
 *   DELETE /api/music/:id
 *   GET    /api/jobs            (?limit=20&page=1 atau ?offset=0)
 *   POST   /api/jobs/bulk-delete
 *   GET    /api/jobs/:id
 *   GET    /api/jobs/:id/clips/:file  (Range streaming + ?download=1)
 *   GET    /api/jobs/:id/zip
 *   DELETE /api/jobs/:id
 *   GET    /api/storage
 *   POST   /api/storage/retention
 *   POST   /api/storage/cleanup
 *   POST   /api/chat            (asisten Gemini: balasan + daftar aksi)
 *   GET    /api/gemini-usage    (pemakaian token Gemini tercatat; Origin dikenal)
 *   POST   /api/gemini-billing  (ubah status gratis/berbayar; wajib kunci pemilik)
 *   GET    /api/manypage/status
 *   GET    /api/manypage/channels
 *   POST   /api/manypage/prepare   (validasi + ringkasan, tanpa draft/jadwal)
 *   POST   /api/manypage/draft     (wajib confirmed === true)
 *   POST   /api/manypage/schedule  (wajib confirmed === true)
 *   *      /api/automation/*        (auto-posting + Auto-Clipper; wajib header X-Urus-Klip-Automation-Key)
 *   *      /api/automation/watch/*  (daftar channel YouTube per akun tujuan)
 *   GET    /media/automation/:file  (klip otomatisasi untuk ManyPage; nama acak)
 *   POST   /mcp  &  GET /mcp    (Streamable HTTP JSON-RPC 2.0 MCP)
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import {
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  VALID_MUSIC_MODES,
  clampMusicVolume,
  migrateMusicDefaults,
  normalizeMusicMode,
  normalizeMusicNiches,
  parseOptionalBool,
  resolveMusicSelectionForClip,
  validateMusicId,
} from "./music-niche.mjs";
import {
  CLEANUP_INTERVAL_MS,
  STARTUP_CLEANUP_DELAY_MS,
  getStorageSummary,
  loadRetentionSettings,
  resolveRetentionMinutesFromPayload,
  runRetentionCleanup,
  saveRetentionSettings,
} from "./retention.mjs";
import { createAutoExpire, resolveDownloadTtlMs } from "./auto-expire.mjs";
import { paginateJobsList } from "./jobs-pagination.mjs";
import { runChat } from "./chat.mjs";
import { defaultUsagePath, ensureUsageStarted, recordGeminiUsage, summarizeGeminiUsage } from "./gemini-usage.mjs";
import { defaultMetaPath, ensureMeta, readMeta, setBillingStatus } from "./gemini-meta.mjs";
import { maybeRefreshPricing } from "./gemini-pricing.mjs";
import { bearerToken, isMcpAuthorized, loadMcpToken } from "./mcp-auth.mjs";
import { createManyPageClient, loadBrankasConfig, parseEnvText } from "./manypage.mjs";
import { createManyPageService } from "./manypage-service.mjs";
import { createPotongMediaStore } from "./potong-media.mjs";
import { removeScheduledClip, sameContent } from "./scheduled-cleanup.mjs";
import { isOriginBlocked } from "./origin.mjs";
import { createAutomation, makeCaption } from "./automation-service.mjs";
import { createSegmentStore } from "./segment-cut.mjs";
import {
  channelIdFromHtml,
  channelIdFromYtDlpJson,
  createChannelWatch,
} from "./channel-watch.mjs";
import {
  composeClipCaption,
  createJobStreaming,
  createStreamingClient,
  createStreamingMap,
  dropSourceIfDone,
  isSourceBusy,
  isValidStreamingLink,
  isYoutubeJob,
  loadStreamingConfig,
  mustHoldSource,
  originRefForYoutube,
  parseYoutubeId,
  watchStreaming,
} from "./streaming.mjs";
import { handleAutomation, isAutomationPath, isAuthorized, loadAutomationKey, serveMedia } from "./automation-http.mjs";
import { listChannelVideos } from "./automation-youtube.mjs";
import { createSettingsStore } from "./telegram-clip-settings.mjs";
import { createPotongProducer } from "./telegram-potong.mjs";
import { SECRET_HEADER, createTelegramClip, extendTimeoutForStage, handleTelegramClip, loadBotSecret } from "./telegram-clip.mjs";
import { createClipProducer } from "./telegram-clip-produce.mjs";
import { createTelegramBot, handleBotHost } from "./telegram-bot.mjs";

const PORT = Number(process.env.URUS_KLIP_PORT || 3891);
const PUBLIC_BASE = process.env.URUS_KLIP_PUBLIC_BASE || "https://klip-api.sabaksentral.com";
const ROOT_DIR = path.resolve(import.meta.dirname, "..");
function resolvePythonExe(rootDir) {
  if (process.env.URUS_KLIP_PYTHON && fs.existsSync(process.env.URUS_KLIP_PYTHON)) return process.env.URUS_KLIP_PYTHON;
  if (process.platform === "win32") return path.join(rootDir, "engine", ".venv", "Scripts", "python.exe");
  const candidates = [
    path.join(rootDir, "engine", ".venv", "bin", "python3"),
    "/data/data/com.termux/files/usr/bin/python3",
    "/usr/bin/python3",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const found = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
    if (found) return found;
  } catch {}
  return "python3";
}
const PYTHON_EXE = resolvePythonExe(ROOT_DIR);
const CLIPPER_PY = path.join(ROOT_DIR, "engine", "clipper.py");
// Folder data bisa diarahkan ke tempat lain untuk uji lokal tanpa menyentuh data produksi.
const JOBS_DIR = process.env.URUS_KLIP_JOBS_DIR || path.join(ROOT_DIR, "worker", "jobs");
const RETENTION_SETTINGS_PATH = process.env.URUS_KLIP_JOBS_DIR
  ? path.join(JOBS_DIR, "..", "retention-settings.json")
  : path.join(ROOT_DIR, "worker", "retention-settings.json");
const AUTOMATION_DIR = process.env.URUS_KLIP_AUTOMATION_DIR || path.join(ROOT_DIR, "worker", "automation");
const AUTOMATION_ENV_PATH = path.join(ROOT_DIR, "secrets", "automation.env");
const MCP_ENV_PATH = path.join(ROOT_DIR, "secrets", "mcp.env");
const GEMINI_USAGE_PATH = defaultUsagePath(ROOT_DIR);
const GEMINI_META_PATH = defaultMetaPath(ROOT_DIR);
process.env.URUS_KLIP_GEMINI_USAGE_PATH = GEMINI_USAGE_PATH;
process.env.URUS_KLIP_GEMINI_META_PATH = GEMINI_META_PATH;
ensureUsageStarted(GEMINI_USAGE_PATH);
ensureMeta(GEMINI_META_PATH);
maybeRefreshPricing(GEMINI_META_PATH).catch(() => {});
setInterval(() => {
  maybeRefreshPricing(GEMINI_META_PATH).catch(() => {});
}, 6 * 60 * 60 * 1000).unref();
const MUSIC_DIR = path.join(ROOT_DIR, "worker", "music");
const MUSIC_INDEX_PATH = path.join(MUSIC_DIR, "index.json");
const MUSIC_DEFAULTS_PATH = path.join(MUSIC_DIR, "music-defaults.json");
const COOKIES_PATH = process.env.URUS_POTONG_COOKIES || (
  process.platform === "win32"
    ? "C:\\kerja\\urus-potong\\secrets\\youtube-cookies.txt"
    : path.resolve(ROOT_DIR, "..", "urus-potong", "secrets", "youtube-cookies.txt")
);
const FIREFOX_YT_PROFILE = process.env.URUS_YT_FIREFOX_PROFILE || "C:\\kerja\\firefox-yt-profile";
const YTDLP_PATHS = [
  path.join(ROOT_DIR, "bin", "yt-dlp.exe"),
  "C:\\kerja\\urus-potong\\bin\\yt-dlp.exe",
  "yt-dlp",
];
const GEMINI_ENV_PATH = path.join(ROOT_DIR, "secrets", "gemini.env");
const STREAMING_ENV_PATH = path.join(ROOT_DIR, "secrets", "streaming.env");
const STREAMING_MAP_PATH = process.env.URUS_KLIP_STREAMING_MAP || path.join(ROOT_DIR, "worker", "streaming-map.json");
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
// Integrasi bot Telegram: folder data dan file secret bersama (di luar git).
const TELEGRAM_CLIP_DIR = process.env.URUS_KLIP_TELEGRAM_DIR || path.join(ROOT_DIR, "worker", "telegram-clip");
const BOT_SECRET_ENV_PATH = path.join(ROOT_DIR, ".env.local");
const ALLOWED_GEMINI_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
]);

fs.mkdirSync(JOBS_DIR, { recursive: true });
fs.mkdirSync(MUSIC_DIR, { recursive: true });
if (!fs.existsSync(MUSIC_INDEX_PATH)) {
  fs.writeFileSync(MUSIC_INDEX_PATH, "[]\n", "utf-8");
}
if (!fs.existsSync(MUSIC_DEFAULTS_PATH)) {
  fs.writeFileSync(
    MUSIC_DEFAULTS_PATH,
    JSON.stringify(migrateMusicDefaults(null), null, 2) + "\n",
    "utf-8"
  );
}

const streamingMap = createStreamingMap(STREAMING_MAP_PATH);
const streaming = createStreamingClient({
  getConfig: () => loadStreamingConfig({ envPath: STREAMING_ENV_PATH }),
  map: streamingMap,
});

const runJobStreaming = createJobStreaming({
  saveJob,
  onSaved: (job) => {
    // Render yang selesai lebih dulu belum punya link: lengkapi caption sekarang.
    if (job.status === "done" && !job.externalCaptions) return fillClipCaptions(job);
  },
});

/** Unggahan yang sama dipakai bersama (analisis, render, kirim) sehingga tidak ganda. */
async function ensureJobStreaming(job) {
  if (!isYoutubeJob(job)) return null;
  return runJobStreaming(job, async (onProgress) => {
    if (job.streamingSaved && isValidStreamingLink(job.streamingLink) && (await streaming.verifyLink(job.streamingLink))) {
      return { link: job.streamingLink, code: job.streamingCode, originRef: job.streamingOriginRef, savedAt: job.streamingSavedAt, saved: true };
    }
    const videoId = parseYoutubeId(job.sourceUrl) || parseYoutubeId(job.meta?.id);
    if (!videoId) throw new Error("ID video YouTube sumber tidak dikenali.");
    const local = job.sourcePath && fs.existsSync(job.sourcePath) ? job.sourcePath : path.join(JOBS_DIR, job.id, "source.mp4");
    return ensureYoutubeSaved({
      originRef: originRefForYoutube(videoId),
      filePath: fs.existsSync(local) ? local : "",
      youtubeUrl: job.sourceUrl || `https://www.youtube.com/watch?v=${videoId}`,
      title: job.meta?.title || "Video Urus Klip",
      duration: job.meta?.duration || 0,
      onProgress,
    });
  });
}

async function downloadYoutubeTemp(youtubeUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-stream-"));
  const out = path.join(dir, "source.mp4");
  const args = ["--no-playlist", "--no-warnings", "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/18", "--merge-output-format", "mp4", "-o", out];
  if (fs.existsSync(COOKIES_PATH)) args.push("--cookies", COOKIES_PATH);
  args.push("--", youtubeUrl);
  const res = await runSpawnCapture(findYtDlpExe(), args, 15 * 60_000);
  if (res.code !== 0 || !fs.existsSync(out)) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error("Gagal mengunduh video sumber untuk disimpan ke Urus Streaming.");
  }
  return { filePath: out, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function ensureYoutubeSaved({ originRef, filePath, youtubeUrl, title, duration, onProgress }) {
  try {
    return await streaming.ensureFullVideo({ originRef, filePath, youtubeUrl, title, duration, onProgress });
  } catch (err) {
    if (filePath && fs.existsSync(filePath)) throw err;
    if (!youtubeUrl) throw err;
    const downloaded = await downloadYoutubeTemp(youtubeUrl);
    try {
      return await streaming.ensureFullVideo({
        originRef,
        filePath: downloaded.filePath,
        youtubeUrl,
        title,
        duration,
        onProgress,
      });
    } finally {
      downloaded.cleanup();
    }
  }
}

async function ensurePotongStreaming(post) {
  const videoId = parseYoutubeId(post.sourceUrl || post.videoId);
  if (!videoId) throw Object.assign(new Error("Sumber potong bukan video YouTube yang bisa disimpan."), { status: 409 });
  return ensureYoutubeSaved({
    originRef: originRefForYoutube(videoId),
    youtubeUrl: post.sourceUrl || `https://www.youtube.com/watch?v=${videoId}`,
    title: post.videoTitle || post.title || "Video Urus Potong",
  });
}

async function fillClipCaptions(job) {
  if (!job || !isYoutubeJob(job) || !isValidStreamingLink(job.streamingLink)) return;
  const highlights = new Map((job.highlights || []).map((h) => [h.id, h]));
  for (const clip of job.renderedClips || []) {
    if (clip.postCaption && clip.postCaption.startsWith(`${job.streamingLink}\n`)) continue;
    const h = highlights.get(clip.id);
    const shortTitle = await makeCaption({
      config: getGeminiConfigInternal(),
      videoTitle: job.meta?.title,
      clipTitle: clip.title,
      excerpt: h?.excerpt || "",
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-posting", model }),
    });
    clip.postTitle = shortTitle;
    clip.postCaption = composeClipCaption(job.streamingLink, shortTitle || clip.title);
  }
  saveJob(job);
}

async function resolveClipCaptionPayload(body) {
  if (body?.source === "potong") {
    const job = await potongMedia.readJobMeta(body.jobId);
    const file = String(body.filename || body.clipId || "");
    const part = (job.parts || []).find((p) => p.filename === file);
    const titleBase = String(job.title || "Video").replace(/\*/g, "").trim().slice(0, 120);
    const clipTitle = part ? `${titleBase} — Part ${part.index}` : titleBase;
    if (!parseYoutubeId(job.url || job.videoId)) {
      return { ok: true, caption: clipTitle, streamingLink: null, required: false };
    }
    const saved = await ensurePotongStreaming({
      sourceUrl: job.url,
      videoId: job.videoId,
      videoTitle: titleBase,
      title: clipTitle,
    });
    const shortTitle = await makeCaption({
      config: getGeminiConfigInternal(),
      videoTitle: titleBase,
      clipTitle,
      excerpt: "",
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-posting", model }),
    });
    return { ok: true, caption: composeClipCaption(saved.link, shortTitle || clipTitle), streamingLink: saved.link, required: true };
  }
  const job = jobs.get(String(body?.jobId || ""));
  if (!job) throw Object.assign(new Error("Job tidak ditemukan."), { status: 404 });
  const clip = (job.renderedClips || []).find((c) => c.id === body?.clipId);
  if (!clip) throw Object.assign(new Error("Klip tidak ditemukan."), { status: 404 });
  if (!isYoutubeJob(job)) return { ok: true, caption: clip.title, streamingLink: null, required: false };
  await ensureJobStreaming(job);
  await fillClipCaptions(job);
  const fresh = (job.renderedClips || []).find((c) => c.id === clip.id) || clip;
  if (!isValidStreamingLink(job.streamingLink)) {
    throw Object.assign(new Error(job.streamingError || "Link versi lengkap belum tersedia."), { status: 409 });
  }
  return {
    ok: true,
    caption: fresh.postCaption || composeClipCaption(job.streamingLink, fresh.postTitle || fresh.title),
    streamingLink: job.streamingLink,
    required: true,
  };
}

// In-memory job registry synced to job.json on disk
const jobs = new Map();

function loadExistingJobs() {
  if (!fs.existsSync(JOBS_DIR)) return;
  for (const entry of fs.readdirSync(JOBS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const jp = path.join(JOBS_DIR, entry.name, "job.json");
    if (!fs.existsSync(jp)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(jp, "utf-8"));
      if (data.status === "analyzing" || data.status === "rendering") {
        data.status = "error";
        data.error = "Worker restart saat proses berjalan — silakan ulangi.";
      }
      if (data.streamingStatus === "saving") {
        data.streamingStatus = "pending";
        data.streamingError = "Worker restart saat versi lengkap diunggah.";
      }
      jobs.set(data.id, data);
    } catch {
      // ignore corrupt job.json
    }
  }
}

function saveJob(job) {
  const dir = path.join(JOBS_DIR, job.id);
  fs.mkdirSync(dir, { recursive: true });
  job.updatedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job, null, 2), "utf-8");
  jobs.set(job.id, job);
}

let nextCleanupAt = null;

function runScheduledRetentionCleanup() {
  try {
    const settings = loadRetentionSettings(RETENTION_SETTINGS_PATH);
    if (settings.retentionMinutes > 0) {
      runRetentionCleanup({
        jobsDir: JOBS_DIR,
        settingsPath: RETENTION_SETTINGS_PATH,
        jobsMap: jobs,
        manual: false,
        isTransferActive: (id) => autoExpire.hasActiveTransfer(id),
      });
    }
  } catch {
    // Jangan ganggu worker bila terjadi error IO saat cleanup terjadwal
  } finally {
    const cur = loadRetentionSettings(RETENTION_SETTINGS_PATH);
    nextCleanupAt = cur.retentionMinutes > 0 ? new Date(Date.now() + CLEANUP_INTERVAL_MS).toISOString() : null;
  }
}

loadExistingJobs();

// Hitung mundur unduh 60 detik + hapus otomatis (hanya job berflag autoDeleteAfterDownload)
const DOWNLOAD_TTL_MS = resolveDownloadTtlMs();
const autoExpire = createAutoExpire({ jobs, jobsDir: JOBS_DIR, saveJob, ttlMs: DOWNLOAD_TTL_MS });
autoExpire.restore();

// Jalankan pembersihan retensi sekali setelah startup (ditunda agar tidak mengganggu startup), lalu berkala setiap 2 menit
const initialRetention = loadRetentionSettings(RETENTION_SETTINGS_PATH);
nextCleanupAt =
  initialRetention.retentionMinutes > 0 ? new Date(Date.now() + STARTUP_CLEANUP_DELAY_MS).toISOString() : null;
setTimeout(runScheduledRetentionCleanup, STARTUP_CLEANUP_DELAY_MS).unref();
setInterval(runScheduledRetentionCleanup, CLEANUP_INTERVAL_MS).unref();

// --- Gemini AI Secret Storage Helpers (NEVER return or log raw GEMINI_API_KEY) ---
function readGeminiEnvFile() {
  const out = {};
  if (!fs.existsSync(GEMINI_ENV_PATH)) return out;
  try {
    const raw = fs.readFileSync(GEMINI_ENV_PATH, "utf-8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
  } catch {
    // ignore corrupt env file
  }
  return out;
}

function validateEnvValueNoInjection(val, fieldName) {
  const s = String(val ?? "");
  if (/[\r\n\0]/.test(s)) {
    throw new Error(`Nilai ${fieldName} tidak valid (tidak boleh mengandung baris baru atau karakter kontrol).`);
  }
  return s.trim();
}

function validateGeminiModel(model) {
  const m = validateEnvValueNoInjection(model, "aiModel");
  if (!m) return DEFAULT_GEMINI_MODEL;
  if (ALLOWED_GEMINI_MODELS.has(m)) return m;
  if (!/^[a-zA-Z0-9._-]{2,80}$/.test(m)) {
    throw new Error("Nama model Gemini tidak valid.");
  }
  return m;
}

function getGeminiConfigInternal() {
  const fileCfg = readGeminiEnvFile();
  const envKey = String(process.env.GEMINI_API_KEY || "").trim();
  const fileKey = String(fileCfg.GEMINI_API_KEY || "").trim();
  const apiKey = envKey || fileKey;
  const hasGeminiKey = Boolean(apiKey);

  const rawModel = String(fileCfg.GEMINI_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const aiModel =
    ALLOWED_GEMINI_MODELS.has(rawModel) || /^[a-zA-Z0-9._-]{2,80}$/.test(rawModel)
      ? rawModel
      : DEFAULT_GEMINI_MODEL;

  const fileEnabled = parseOptionalBool(fileCfg.AI_ENABLED);
  const envEnabled = parseOptionalBool(process.env.URUS_KLIP_AI_ENABLED);
  const prefEnabled = fileEnabled !== undefined ? fileEnabled : envEnabled !== undefined ? envEnabled : true;
  const aiEnabled = hasGeminiKey && prefEnabled;

  return {
    apiKey,
    hasGeminiKey,
    aiModel,
    aiEnabled,
    prefEnabled,
  };
}

function getAiSettingsStatus() {
  const cfg = getGeminiConfigInternal();
  return {
    ok: true,
    aiEnabled: cfg.aiEnabled,
    hasGeminiKey: cfg.hasGeminiKey,
    aiModel: cfg.aiModel,
    aiProvider: "gemini",
  };
}

function writeGeminiEnvFile({ apiKey, aiModel, aiEnabled }) {
  const safeModel = validateGeminiModel(aiModel || DEFAULT_GEMINI_MODEL);
  const safeKey = apiKey ? validateEnvValueNoInjection(apiKey, "geminiApiKey") : "";
  const lines = [];
  if (safeKey) {
    lines.push(`GEMINI_API_KEY=${safeKey}`);
  }
  lines.push(`GEMINI_MODEL=${safeModel}`);
  lines.push(`AI_ENABLED=${aiEnabled ? "true" : "false"}`);

  fs.mkdirSync(path.dirname(GEMINI_ENV_PATH), { recursive: true });
  fs.writeFileSync(GEMINI_ENV_PATH, lines.join("\n") + "\n", { encoding: "utf-8", mode: 0o600 });
}

function updateGeminiSettings(payload = {}) {
  const currentFile = readGeminiEnvFile();
  const currentCfg = getGeminiConfigInternal();

  let nextKey = String(currentFile.GEMINI_API_KEY || "").trim();
  let nextModel = currentCfg.aiModel;
  let nextPrefEnabled = currentCfg.prefEnabled;

  if (payload.aiModel !== undefined && payload.aiModel !== null && String(payload.aiModel).trim() !== "") {
    nextModel = validateGeminiModel(payload.aiModel);
  }

  if (payload.deleteKey === true) {
    nextKey = "";
    nextPrefEnabled = false;
  } else if (payload.geminiApiKey !== undefined && payload.geminiApiKey !== null) {
    const cleanedKey = validateEnvValueNoInjection(payload.geminiApiKey, "geminiApiKey");
    if (cleanedKey) {
      if (cleanedKey.length < 10 || /\s/.test(cleanedKey)) {
        throw new Error("Format Gemini API Key tidak valid.");
      }
      nextKey = cleanedKey;
      if (payload.aiEnabled === undefined) {
        nextPrefEnabled = true;
      }
    }
  }

  const reqEnabled = parseOptionalBool(payload.aiEnabled);
  if (reqEnabled !== undefined) {
    nextPrefEnabled = reqEnabled;
  }

  writeGeminiEnvFile({
    apiKey: nextKey,
    aiModel: nextModel,
    aiEnabled: nextPrefEnabled,
  });

  return getAiSettingsStatus();
}

function scrubSecretText(text, secret) {
  const s = String(text ?? "");
  if (!secret || secret.length < 6) return s;
  return s.split(secret).join("[REDACTED]");
}

// --- Cookies helpers (NEVER return raw cookie values) ---
function getCookiesStatus() {
  if (!fs.existsSync(COOKIES_PATH)) {
    return { ok: true, configured: false, count: 0, updatedAt: null, sharedWith: "Urus Potong & Urus Klip" };
  }
  try {
    const stat = fs.statSync(COOKIES_PATH);
    const raw = fs.readFileSync(COOKIES_PATH, "utf-8");
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && l.includes("\t"));
    return {
      ok: true,
      configured: lines.length > 0,
      count: lines.length,
      updatedAt: stat.mtime.toISOString(),
      sharedWith: "Urus Potong & Urus Klip",
    };
  } catch {
    return { ok: true, configured: false, count: 0, updatedAt: null, sharedWith: "Urus Potong & Urus Klip" };
  }
}

function parseAndConvertCookies(inputText) {
  const trimmed = String(inputText || "").trim();
  if (!trimmed) throw new Error("Isi cookies kosong.");

  // 1. Try JSON (Cookie-Editor / EditThisCookie format)
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("Format JSON cookies tidak valid.");
    }
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.cookies) ? parsed.cookies : null;
    if (!arr || arr.length === 0) throw new Error("Array cookies JSON kosong.");

    const outLines = ["# Netscape HTTP Cookie File", "# Converted by Urus Klip"];
    let count = 0;
    for (const c of arr) {
      if (!c || !c.domain || !c.name) continue;
      const domain = String(c.domain).trim();
      const includeSub = domain.startsWith(".") ? "TRUE" : "FALSE";
      const cpath = String(c.path || "/");
      const secure = c.secure ? "TRUE" : "FALSE";
      const exp = Number.isFinite(Number(c.expirationDate)) ? Math.floor(Number(c.expirationDate)) : 0;
      const name = String(c.name).replace(/[\t\r\n]/g, "");
      const val = String(c.value ?? "").replace(/[\t\r\n]/g, "");
      outLines.push([domain, includeSub, cpath, secure, String(exp), name, val].join("\t"));
      count++;
    }
    if (count === 0) throw new Error("Tidak ada entri cookie valid di dalam JSON.");
    return { netscape: outLines.join("\n") + "\n", count, formatDetected: "json" };
  }

  // 2. Netscape cookies.txt format
  const rawLines = trimmed.split(/\r?\n/);
  const validLines = [];
  for (const line of rawLines) {
    const l = line.trim();
    if (!l || l.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length >= 7) {
      validLines.push(cols.slice(0, 7).join("\t"));
    }
  }
  if (validLines.length === 0) {
    throw new Error("Format tidak dikenali. Tempel hasil ekspor JSON dari Cookie-Editor atau isi file Netscape cookies.txt.");
  }
  return {
    netscape: "# Netscape HTTP Cookie File\n" + validLines.join("\n") + "\n",
    count: validLines.length,
    formatDetected: "netscape",
  };
}

// --- HTTP Helpers ---
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, Range");
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, Mcp-Session-Id, Accept-Ranges, Content-Range, Content-Length");
}

// --- Permanent Background Music Helpers ---
const ALLOWED_AUDIO_EXTS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".aac"]);
const ALLOWED_VIDEO_EXTS = new Set([".mp4", ".mov", ".webm"]);
const AUDIO_MIME_BY_EXT = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
};

function resolveMusicFilePath(filename) {
  if (typeof filename !== "string" || !filename.trim()) return null;
  const base = path.basename(filename);
  if (base !== filename || base.startsWith(".") || base === "index.json" || base === "music-defaults.json") {
    return null;
  }
  const resolvedDir = path.resolve(MUSIC_DIR);
  const resolvedFile = path.resolve(resolvedDir, base);
  const rel = path.relative(resolvedDir, resolvedFile);
  if (!rel || rel !== base || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return resolvedFile;
}

function loadMusicIndex() {
  if (!fs.existsSync(MUSIC_INDEX_PATH)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(MUSIC_INDEX_PATH, "utf-8"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const id = validateMusicId(item.id);
      const absPath = resolveMusicFilePath(item.filename);
      if (!id || !absPath || !fs.existsSync(absPath)) continue;
      out.push({
        id,
        name: String(item.name || id).trim().slice(0, 140) || id,
        filename: String(item.filename),
        durationSec: Math.max(0, Math.round((Number(item.durationSec) || 0) * 100) / 100),
        sizeBytes: Math.max(0, Number(item.sizeBytes) || fs.statSync(absPath).size || 0),
        sourceUrl: item.sourceUrl ? String(item.sourceUrl) : null,
        createdAt: item.createdAt || new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function saveMusicIndex(items) {
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  fs.writeFileSync(MUSIC_INDEX_PATH, JSON.stringify(items, null, 2) + "\n", "utf-8");
}

function loadMusicDefaults() {
  if (!fs.existsSync(MUSIC_DEFAULTS_PATH)) return migrateMusicDefaults(null);
  try {
    const raw = JSON.parse(fs.readFileSync(MUSIC_DEFAULTS_PATH, "utf-8"));
    return migrateMusicDefaults(raw);
  } catch {
    return migrateMusicDefaults(null);
  }
}

function saveMusicDefaults(payload = {}) {
  const current = loadMusicDefaults();
  const items = loadMusicIndex();
  const validMusicIds = new Set(items.map((x) => x.id));
  let nextEnabled = current.musicEnabled;
  let nextMode = current.musicMode;
  let nextId = current.musicId;
  let nextVol = current.musicVolume;
  let nextNiches = current.niches;

  if (payload.musicEnabled !== undefined) {
    const parsed = parseOptionalBool(payload.musicEnabled);
    nextEnabled = parsed !== undefined ? parsed : Boolean(payload.musicEnabled);
  }
  if (payload.musicMode !== undefined && payload.musicMode !== null && payload.musicMode !== "") {
    const candidate = String(payload.musicMode).trim().toLowerCase();
    if (!VALID_MUSIC_MODES.has(candidate)) {
      throw new Error("Mode musik tidak valid (gunakan 'auto_niche' atau 'manual').");
    }
    nextMode = normalizeMusicMode(candidate, DEFAULT_MUSIC_MODE);
  }
  if (payload.musicVolume !== undefined && payload.musicVolume !== null && payload.musicVolume !== "") {
    nextVol = clampMusicVolume(payload.musicVolume, DEFAULT_MUSIC_VOLUME);
  }
  if (payload.musicId !== undefined) {
    if (payload.musicId === null || payload.musicId === "") {
      nextId = null;
    } else {
      const validId = validateMusicId(String(payload.musicId));
      if (!validId) throw new Error("ID musik tidak valid.");
      if (!validMusicIds.has(validId)) {
        throw new Error("Musik yang dipilih tidak ditemukan.");
      }
      nextId = validId;
    }
  }
  if (payload.niches !== undefined) {
    if (!Array.isArray(payload.niches)) {
      throw new Error("Daftar niches harus berupa array.");
    }
    const normalized = normalizeMusicNiches(payload.niches, {
      validMusicIds,
      strictMusicIds: true,
    });
    // Jika payload tidak menyertakan 'umum', pertahankan konfigurasi 'umum' lama bila ada
    const hasUmumInPayload = payload.niches.some(
      (n) => n && typeof n === "object" && String(n.id || "").trim().toLowerCase() === "umum"
    );
    if (!hasUmumInPayload) {
      const existingUmum = current.niches.find((n) => n.id === "umum");
      if (existingUmum) {
        const idx = normalized.findIndex((n) => n.id === "umum");
        if (idx >= 0) normalized[idx] = { ...existingUmum };
      }
    }
    nextNiches = normalized;
  }

  const next = {
    musicEnabled: Boolean(nextEnabled),
    musicMode: normalizeMusicMode(nextMode, DEFAULT_MUSIC_MODE),
    musicId: nextId,
    musicVolume: clampMusicVolume(nextVol, DEFAULT_MUSIC_VOLUME),
    niches: nextNiches,
  };
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
  fs.writeFileSync(MUSIC_DEFAULTS_PATH, JSON.stringify(next, null, 2) + "\n", "utf-8");
  return next;
}

function findYtDlpExe() {
  for (const candidate of YTDLP_PATHS) {
    if (candidate === "yt-dlp" || fs.existsSync(candidate)) return candidate;
  }
  return "yt-dlp";
}

function runSpawnCapture(exe, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true, shell: false });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {}
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf-8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`Proses ${path.basename(exe)} melebihi batas waktu.`));
      resolve({ code, stdout, stderr });
    });
  });
}

async function probeAudioDuration(filePath) {
  const { code, stdout, stderr } = await runSpawnCapture(
    "ffprobe",
    ["-v", "error", "-show_format", "-show_streams", "-of", "json", filePath],
    30000
  );
  if (code !== 0) {
    throw new Error(`File audio tidak valid: ${stderr.trim().slice(-240)}`);
  }
  const data = JSON.parse(stdout || "{}");
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const audioStream = streams.find((s) => s && s.codec_type === "audio");
  if (!audioStream) {
    throw new Error("File tidak memiliki trek audio yang valid.");
  }
  const dur = Number(data.format?.duration || audioStream.duration || 0);
  return Math.max(0, Math.round((Number.isFinite(dur) ? dur : 0) * 100) / 100);
}

async function extractAudioToMp3(inputPath, outputMp3Path) {
  const { code, stderr } = await runSpawnCapture(
    "ffmpeg",
    ["-y", "-i", inputPath, "-vn", "-c:a", "libmp3lame", "-b:a", "192k", outputMp3Path],
    180000
  );
  if (code !== 0 || !fs.existsSync(outputMp3Path)) {
    throw new Error(`Gagal mengekstrak audio ke MP3: ${stderr.trim().slice(-300)}`);
  }
}

function isYouTubeUrlForMusic(rawUrl) {
  return /(?:youtube\.com|youtu\.be)/i.test(String(rawUrl || ""));
}

function getYtCookieArgsForMusic(tmpDir, preferFileOnly = false) {
  const mode = String(process.env.URUS_YT_COOKIE_MODE || "").trim().toLowerCase();
  const ffDb = path.join(FIREFOX_YT_PROFILE, "cookies.sqlite");
  if (!preferFileOnly && mode !== "file" && fs.existsSync(ffDb)) {
    return ["--cookies-from-browser", `firefox:${FIREFOX_YT_PROFILE}`];
  }
  if (fs.existsSync(COOKIES_PATH)) {
    const tmpCookie = path.join(tmpDir, "_yt_ck_tmp.txt");
    fs.copyFileSync(COOKIES_PATH, tmpCookie);
    return ["--cookies", tmpCookie];
  }
  return [];
}

function cleanMusicDisplayName(rawName, fallback = "Musik Latar") {
  const cleaned = String(rawName || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

async function saveUploadedMusic(tempInputPath, originalName, customName) {
  const ext = path.extname(originalName || "").toLowerCase();
  const isAudio = ALLOWED_AUDIO_EXTS.has(ext);
  const isVideo = ALLOWED_VIDEO_EXTS.has(ext);
  if (!isAudio && !isVideo) {
    throw new Error("Format tidak didukung. Gunakan audio (.mp3, .m4a, .wav, .ogg, .aac) atau video (.mp4, .mov, .webm).");
  }

  const id = "mus-" + crypto.randomBytes(4).toString("hex");
  const finalExt = isVideo ? ".mp3" : ext;
  const filename = `${id}${finalExt}`;
  const finalPath = resolveMusicFilePath(filename);
  if (!finalPath) throw new Error("Nama file musik tidak valid.");

  try {
    if (isVideo) {
      await extractAudioToMp3(tempInputPath, finalPath);
    } else {
      await probeAudioDuration(tempInputPath);
      fs.copyFileSync(tempInputPath, finalPath);
    }
    const durationSec = await probeAudioDuration(finalPath);
    const stat = fs.statSync(finalPath);
    const baseName = path.basename(originalName || id, ext);
    const item = {
      id,
      name: cleanMusicDisplayName(customName || baseName, id),
      filename,
      durationSec,
      sizeBytes: stat.size,
      sourceUrl: null,
      createdAt: new Date().toISOString(),
    };
    const items = loadMusicIndex();
    items.unshift(item);
    saveMusicIndex(items);
    return { item, items, defaults: loadMusicDefaults() };
  } catch (err) {
    try {
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    } catch {}
    throw err;
  }
}

async function importMusicFromUrl(rawUrl, customName) {
  const urlStr = String(rawUrl || "").trim();
  if (!urlStr) throw new Error("Link URL musik/video wajib diisi.");
  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    throw new Error("Format URL tidak valid.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("URL harus diawali http:// atau https://.");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-music-dl-"));
  const id = "mus-" + crypto.randomBytes(4).toString("hex");
  const filename = `${id}.mp3`;
  const finalPath = resolveMusicFilePath(filename);
  if (!finalPath) throw new Error("Gagal menentukan lokasi simpan musik.");

  try {
    const ytdlp = findYtDlpExe();
    const outTpl = path.join(tmpDir, "dl.%(ext)s");
    const isYt = isYouTubeUrlForMusic(urlStr);

    const buildArgs = (cookieArgs) => {
      const args = ["--no-playlist", "--no-warnings", "--write-info-json", "-f", "bestaudio/best", "-o", outTpl];
      if (isYt) {
        args.push("--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1");
      }
      if (cookieArgs.length > 0) args.push(...cookieArgs);
      args.push("--", urlStr);
      return args;
    };

    const cookieArgs = isYt ? getYtCookieArgsForMusic(tmpDir, false) : [];
    let res = await runSpawnCapture(ytdlp, buildArgs(cookieArgs), 180000);
    if (res.code !== 0 && isYt) {
      const fallbackCookieArgs = getYtCookieArgsForMusic(tmpDir, true);
      res = await runSpawnCapture(ytdlp, buildArgs(fallbackCookieArgs), 180000);
    }
    if (res.code !== 0) {
      const cleanErr = String(res.stderr || res.stdout || "")
        .replace(/--cookies(?:-from-browser)?\s+\S+/gi, "--cookies [REDACTED]")
        .trim()
        .slice(-320);
      throw new Error(`Gagal mengambil audio dari link: ${cleanErr || "yt-dlp gagal."}`);
    }

    const files = fs.readdirSync(tmpDir);
    const mediaFile = files.find((f) => {
      if (!f.startsWith("dl.")) return false;
      const lower = f.toLowerCase();
      return !lower.endsWith(".json") && !lower.endsWith(".part") && !lower.endsWith(".txt") && !lower.endsWith(".ytdl");
    });
    if (!mediaFile) {
      throw new Error("File audio/video hasil unduhan tidak ditemukan.");
    }

    let extractedTitle = "";
    const infoFile = files.find((f) => f.endsWith(".info.json"));
    if (infoFile) {
      try {
        const info = JSON.parse(fs.readFileSync(path.join(tmpDir, infoFile), "utf-8"));
        extractedTitle = String(info.track || info.title || info.fulltitle || "").trim();
      } catch {}
    }

    await extractAudioToMp3(path.join(tmpDir, mediaFile), finalPath);
    const durationSec = await probeAudioDuration(finalPath);
    const stat = fs.statSync(finalPath);

    const item = {
      id,
      name: cleanMusicDisplayName(customName || extractedTitle, `Musik ${parsedUrl.hostname}`),
      filename,
      durationSec,
      sizeBytes: stat.size,
      sourceUrl: urlStr,
      createdAt: new Date().toISOString(),
    };
    const items = loadMusicIndex();
    items.unshift(item);
    saveMusicIndex(items);
    return { item, items, defaults: loadMusicDefaults() };
  } catch (err) {
    try {
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    } catch {}
    throw err;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

function deleteMusicById(rawId) {
  const id = validateMusicId(rawId);
  if (!id) throw new Error("ID musik tidak valid.");
  const items = loadMusicIndex();
  const idx = items.findIndex((x) => x.id === id);
  if (idx === -1) return null;

  const [removed] = items.splice(idx, 1);
  const absPath = resolveMusicFilePath(removed.filename);
  if (absPath && fs.existsSync(absPath)) {
    fs.unlinkSync(absPath);
  }
  saveMusicIndex(items);

  let defaults = loadMusicDefaults();
  let defaultsChanged = false;
  if (defaults.musicId === id) {
    defaults = { ...defaults, musicId: null };
    defaultsChanged = true;
  }
  if (Array.isArray(defaults.niches) && defaults.niches.some((n) => n.musicId === id)) {
    defaults = {
      ...defaults,
      niches: defaults.niches.map((n) => (n.musicId === id ? { ...n, musicId: null } : n)),
    };
    defaultsChanged = true;
  }
  if (defaultsChanged) {
    fs.writeFileSync(MUSIC_DEFAULTS_PATH, JSON.stringify(defaults, null, 2) + "\n", "utf-8");
  }
  return { deleted: id, items, defaults };
}

function resolveClipMusicConfig(clip, requestMusic = {}, defaults = null, musicItems = null) {
  const def = defaults || loadMusicDefaults();
  const items = musicItems || loadMusicIndex();
  const resolved = resolveMusicSelectionForClip({
    clip,
    requestMusic,
    defaults: def,
    musicItems: items,
  });

  let musicPath = "";
  if (resolved.musicEnabled && resolved.musicId) {
    const found = items.find((x) => x.id === resolved.musicId);
    if (found) {
      const absPath = resolveMusicFilePath(found.filename);
      if (absPath && fs.existsSync(absPath)) {
        musicPath = absPath;
      }
    }
  }

  return {
    musicEnabled: Boolean(resolved.musicEnabled && musicPath),
    musicMode: resolved.musicMode,
    musicId: musicPath ? resolved.musicId : null,
    musicPath,
    musicVolume: resolved.musicVolume,
    niche: resolved.niche,
    musicSource: musicPath ? resolved.source : "none",
  };
}

function sendJson(res, status, obj) {
  setCors(res);
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Payload terlalu besar"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const txt = Buffer.concat(chunks).toString("utf-8").trim();
      if (!txt) return resolve({});
      try {
        resolve(JSON.parse(txt));
      } catch {
        reject(new Error("Body JSON tidak valid"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Simple reliable multipart/form-data parser for uploading local video files.
 * Streams file directly into jobDir without corrupting binary bytes.
 */
async function parseMultipartUpload(req, jobDir) {
  const ct = req.headers["content-type"] || "";
  const m = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) throw new Error("Header multipart boundary tidak ditemukan.");
  const boundary = m[1] || m[2];
  const rawBuf = await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const limit = 1024 * 1024 * 1024; // 1 GB max upload
    req.on("data", (c) => {
      total += c.length;
      if (total > limit) {
        req.destroy();
        reject(new Error("Ukuran video upload melebihi batas 1 GB."));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

  const sep = Buffer.from("--" + boundary);
  const fields = {};
  let uploadedFile = null;
  let originalName = "video-upload.mp4";

  let pos = rawBuf.indexOf(sep);
  while (pos !== -1) {
    const start = pos + sep.length;
    if (rawBuf.slice(start, start + 2).toString() === "--") break;
    const headerStart = rawBuf[start] === 13 && rawBuf[start + 1] === 10 ? start + 2 : start;
    const headerEnd = rawBuf.indexOf(Buffer.from("\r\n\r\n"), headerStart);
    if (headerEnd === -1) break;
    const headerStr = rawBuf.slice(headerStart, headerEnd).toString("utf-8");
    const bodyStart = headerEnd + 4;
    const nextPos = rawBuf.indexOf(sep, bodyStart);
    if (nextPos === -1) break;
    // Strip trailing CRLF before boundary
    let bodyEnd = nextPos;
    if (rawBuf[bodyEnd - 2] === 13 && rawBuf[bodyEnd - 1] === 10) bodyEnd -= 2;

    const nameMatch = headerStr.match(/name="([^"]+)"/i);
    const fileMatch = headerStr.match(/filename="([^"]*)"/i);
    if (nameMatch) {
      const fieldName = nameMatch[1];
      if (fileMatch && fileMatch[1]) {
        originalName = path.basename(fileMatch[1]);
        const ext = path.extname(originalName) || ".mp4";
        const dest = path.join(jobDir, "upload_raw" + ext);
        fs.writeFileSync(dest, rawBuf.subarray(bodyStart, bodyEnd));
        uploadedFile = dest;
      } else {
        fields[fieldName] = rawBuf.subarray(bodyStart, bodyEnd).toString("utf-8");
      }
    }
    pos = nextPos;
  }

  return { fields, uploadedFile, originalName };
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32" && child.pid) {
      const killer = spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.unref?.();
      return;
    }
  } catch {
    // fallback below
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // already exited
  }
}

function runPythonClipper(subcmd, cfgObj, onLog, onProgress, extraEnv = null, secretToScrub = "", opts = {}) {
  return new Promise((resolve, reject) => {
    const cfgPath = path.join(cfgObj.jobDir, `${subcmd}-${Date.now()}.json`);
    fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), "utf-8");

    const childEnv = extraEnv ? { ...process.env, ...extraEnv } : process.env;
    const child = spawn(PYTHON_EXE, [CLIPPER_PY, subcmd, "--config", cfgPath], {
      cwd: path.join(ROOT_DIR, "engine"),
      env: childEnv,
      windowsHide: true,
    });

    const {
      signal = null,
      stallTimeoutMs = 0,
      totalTimeoutMs = 0,
      resolveTotalTimeoutMs = null,
      getStage = null,
    } = opts || {};
    let settled = false;
    const startAt = Date.now();
    let lastActivityAt = startAt;
    let lastStage = "";
    let currentTotalTimeoutMs = totalTimeoutMs;
    let stallTimer = null;
    let onAbort = null;

    const updateTotalTimeout = (stage) => {
      if (typeof resolveTotalTimeoutMs !== "function") return;
      const next = resolveTotalTimeoutMs({ stage, currentTotalMs: currentTotalTimeoutMs });
      if (Number.isFinite(next) && next > currentTotalTimeoutMs) {
        currentTotalTimeoutMs = next;
      }
    };

    const cleanup = () => {
      if (stallTimer) clearInterval(stallTimer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };

    const failAndKill = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      killProcessTree(child);
      reject(new Error(scrubSecretText(message, secretToScrub)));
    };

    if (signal) {
      if (signal.aborted) {
        failAndKill(signal.reason?.message || "Proses dibatalkan.");
        return;
      }
      onAbort = () => failAndKill(signal.reason?.message || "Proses dibatalkan.");
      signal.addEventListener("abort", onAbort, { once: true });
    }

    if (stallTimeoutMs > 0 || totalTimeoutMs > 0 || typeof resolveTotalTimeoutMs === "function") {
      const base = Math.min(
        stallTimeoutMs > 0 ? stallTimeoutMs : Infinity,
        totalTimeoutMs > 0 ? totalTimeoutMs : Infinity
      );
      const checkEvery = Number.isFinite(base) ? Math.min(15_000, Math.max(1000, Math.floor(base / 4))) : 15_000;
      stallTimer = setInterval(() => {
        if (settled) return;
        const st = (typeof getStage === "function" ? getStage() : "") || lastStage || subcmd;
        updateTotalTimeout(st);
        const t = Date.now();
        if (stallTimeoutMs > 0 && t - lastActivityAt >= stallTimeoutMs) {
          const mins = Math.max(1, Math.round(stallTimeoutMs / 60_000));
          failAndKill(`Proses berhenti tanpa progres selama ${mins} menit pada tahap "${st}". Kirim link lagi untuk mencoba ulang.`);
        } else if (currentTotalTimeoutMs > 0 && t - startAt >= currentTotalTimeoutMs) {
          const mins = Math.max(1, Math.round(currentTotalTimeoutMs / 60_000));
          failAndKill(`Proses melebihi batas waktu total ${mins} menit pada tahap "${st}". Kirim link lagi untuk mencoba ulang.`);
        }
      }, checkEvery);
      stallTimer.unref?.();
    }

    let stdout = "";
    let stderr = "";
    let lastProgressPct = -1;
    let lastProgressStage = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf-8");
    });
    let errBuf = "";
    const handleErrLine = (line) => {
      const t = scrubSecretText(line.trim(), secretToScrub);
      if (!t) return;
      const pm = t.match(/^PROGRESS\|(\d+(?:\.\d+)?)\|(.*)$/);
      if (pm) {
        const pct = Number(pm[1]);
        const st = pm[2].trim();
        if (pct > lastProgressPct || (st && st !== lastProgressStage)) {
          lastProgressPct = Math.max(lastProgressPct, pct);
          if (st) lastProgressStage = st;
          lastStage = lastProgressStage;
          lastActivityAt = Date.now();
          updateTotalTimeout(lastStage);
        }
        if (onProgress) onProgress(pct, st);
        return; // jangan masukkan baris PROGRESS mentah ke log
      }
      if (onLog) onLog(t);
    };
    child.stderr.on("data", (d) => {
      const s = scrubSecretText(d.toString("utf-8"), secretToScrub);
      stderr += s;
      errBuf += s;
      const parts = errBuf.split(/\r?\n/);
      errBuf = parts.pop() || "";
      for (const line of parts) handleErrLine(line);
    });
    child.stderr.on("end", () => {
      if (errBuf) handleErrLine(errBuf);
      errBuf = "";
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(scrubSecretText(err.message || String(err), secretToScrub)));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const lastLine = stdout.trim().split(/\r?\n/).pop() || "";
      try {
        const parsed = JSON.parse(lastLine);
        if (code === 0 && parsed.ok) return resolve(parsed);
        return reject(new Error(scrubSecretText(parsed.error || stderr.slice(-400) || `Exit code ${code}`, secretToScrub)));
      } catch {
        return reject(new Error(scrubSecretText(stderr.slice(-500) || stdout.slice(-300) || `Proses gagal (code ${code})`, secretToScrub)));
      }
    });
  });
}

const progressWriteAt = new Map();
function applyProgress(job, pct, stage) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  job.progress = Math.max(Number(job.progress) || 0, p);
  if (stage) job.stage = stage;
  const now = Date.now();
  const last = progressWriteAt.get(job.id) || 0;
  if (p >= 100 || now - last >= 500) {
    progressWriteAt.set(job.id, now);
    saveJob(job);
  } else {
    job.updatedAt = new Date().toISOString();
    jobs.set(job.id, job);
  }
}

const VALID_TITLE_FORMATS = new Set(["bottom_white_card", "top_quote", "none"]);
const VALID_TITLE_SIZES = new Set(["small", "medium", "large"]);

function normalizeRenderClip(clip) {
  const c = clip && typeof clip === "object" ? { ...clip } : {};
  const rawShow =
    c.showTitleOverlay !== undefined && c.showTitleOverlay !== null
      ? Boolean(c.showTitleOverlay)
      : c.showTitle !== undefined && c.showTitle !== null
        ? Boolean(c.showTitle)
        : true;
  const rawTitleFormat = typeof c.titleFormat === "string" ? c.titleFormat.trim() : "";
  let titleFormat = VALID_TITLE_FORMATS.has(rawTitleFormat)
    ? rawTitleFormat
    : rawShow
      ? "bottom_white_card"
      : "none";
  if (rawShow === false && !rawTitleFormat) {
    titleFormat = "none";
  }
  const rawTitleSize = typeof c.titleSize === "string" ? c.titleSize.trim().toLowerCase() : "";
  const titleSize = VALID_TITLE_SIZES.has(rawTitleSize) ? rawTitleSize : "medium";
  const showTitle = titleFormat !== "none";
  const defaultAccent = titleFormat === "top_quote" ? "#FFD600" : "#C81E1E";
  const cleanHex = (val, fallback) => (typeof val === "string" && val.trim() ? val.trim() : fallback);
  return {
    ...c,
    showTitle,
    showTitleOverlay: showTitle,
    titleFormat,
    titleSize,
    titleBgColor: cleanHex(c.titleBgColor, "#FFFFFF"),
    titleTextColor: cleanHex(c.titleTextColor, "#111111"),
    titleAccentColor: cleanHex(c.titleAccentColor, defaultAccent),
    customTitle: typeof c.customTitle === "string" ? c.customTitle : "",
    frameEnabled: c.frameEnabled !== undefined && c.frameEnabled !== null ? Boolean(c.frameEnabled) : true,
    frameColor: cleanHex(c.frameColor, "#047857"),
  };
}

function formatClipUrls(jobId, clips) {
  return (clips || []).map((c) => ({
    ...c,
    fileAvailable: c.fileAvailable !== undefined ? Boolean(c.fileAvailable) : true,
    streamUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.fileName)}`,
    downloadUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.fileName)}?download=1`,
    ...(c.thumbnailFileName
      ? { thumbnailUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.thumbnailFileName)}` }
      : {}),
  }));
}

function vpsClipUrl(jobId, fileName, download) {
  return "https://klip.sabaksentral.com/hasil-klip/" + encodeURIComponent(jobId) + "/" + encodeURIComponent(fileName) + (download ? "?download=1" : "");
}

function webHostedMarker(jobId) {
  return fs.existsSync(path.join(JOBS_DIR, jobId, "web-vps.json"));
}

function enrichJobClipsForResponse(job) {
  const jobDir = path.join(JOBS_DIR, job.id);
  const rawClips = Array.isArray(job.renderedClips) ? job.renderedClips : [];
  const clips = rawClips.map((c) => {
    const base = c && c.fileName ? path.basename(String(c.fileName)) : "";
    const clipPath = base ? path.join(jobDir, "clips", base) : "";
    const existsOnDisk = Boolean(clipPath && fs.existsSync(clipPath));
    const hosted = webHostedMarker(job.id) || job.webHosted === true;
    const file = base;
    return {
      ...c,
      fileAvailable: existsOnDisk || hosted,
      ...(hosted && file ? {
        streamUrl: vpsClipUrl(job.id, file, false),
        downloadUrl: vpsClipUrl(job.id, file, true),
        ...(c.thumbnailFileName ? { thumbnailUrl: vpsClipUrl(job.id, path.basename(String(c.thumbnailFileName)), false) } : {}),
      } : {}),
    };
  });
  const hasAnyAvailableClip = clips.some((c) => c.fileAvailable);
  const fileStatus = job.fileStatus || "active";
  return {
    ...job,
    ...autoExpire.info(job),
    fileStatus,
    filesCleanedAt: job.filesCleanedAt || null,
    renderedClips: clips,
    sourcePath: undefined,
    zipUrl: fileStatus !== "expired" && hasAnyAvailableClip ? `${PUBLIC_BASE}/api/jobs/${job.id}/zip` : null,
    streamingLink: isValidStreamingLink(job.streamingLink) ? job.streamingLink : null,
    streamingStatus: job.streamingStatus || (isYoutubeJob(job) ? "pending" : null),
    streamingError: job.streamingError || null,
    streamingSaved: job.streamingSaved === true,
  };
}

async function startAnalyzeJob(params, waitSync = false) {
  const jobId = params.jobId || "klip-" + crypto.randomBytes(4).toString("hex");
  const jobDir = path.join(JOBS_DIR, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const aiCfg = getGeminiConfigInternal();
  const explicitAiEnabled = parseOptionalBool(params.aiEnabled);
  const effectiveAiEnabled = explicitAiEnabled !== undefined ? explicitAiEnabled : aiCfg.aiEnabled;

  const job = {
    id: jobId,
    status: "analyzing",
    stage: "Memulai analisis video...",
    progress: 0,
    sourceType: params.sourceType || "youtube",
    source: params.automation === true ? "telegram" : "web",
    sourceUrl: params.url || "",
    focusTopics: params.focusTopics || "",
    targetDuration: Number(params.targetDuration || 60),
    downloadQuality: params.downloadQuality || "720p",
    analysisSource: undefined,
    automation: params.automation === true ? true : undefined,
    fileStatus: "active",
    filesCleanedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    meta: null,
    highlights: [],
    transcript: [],
    renderedClips: [],
    logs: [],
    error: null,
  };
  saveJob(job);

  const aiChildEnv = {
    GEMINI_API_KEY: aiCfg.apiKey || "",
    GEMINI_MODEL: aiCfg.aiModel || DEFAULT_GEMINI_MODEL,
    URUS_KLIP_AI_ENABLED: effectiveAiEnabled ? "true" : "false",
  };

  const activeNiches = loadMusicDefaults().niches.map(({ id, label }) => ({ id, label }));

  const work = runPythonClipper(
    "analyze",
    {
      jobDir,
      sourceType: job.sourceType,
      url: params.url || "",
      filePath: params.filePath || "",
      originalName: params.originalName || "",
      downloadQuality: job.downloadQuality,
      language: params.language || "auto",
      whisperModel: params.whisperModel || "base",
      focusTopics: job.focusTopics,
      targetDuration: job.targetDuration,
      maxHighlights: Number(params.maxHighlights || 6),
      aiEnabled: effectiveAiEnabled,
      niches: activeNiches,
    },
    (line) => {
      const clean = line.replace(/^\[urus-klip\]\s*/, "");
      job.logs.push(clean);
      if (job.logs.length > 40) job.logs.shift();
      // Jangan timpa tahap PROGRESS real-time dengan baris debug mentah.
      if (!job.stage || job.stage === "Memulai analisis video...") job.stage = clean;
      saveJob(job);
    },
    (pct, stage) => applyProgress(job, pct, stage),
    aiChildEnv,
    aiCfg.apiKey,
    {
      signal: params.signal || null,
      stallTimeoutMs: 10 * 60_000,
      totalTimeoutMs: 25 * 60_000,
      resolveTotalTimeoutMs: ({ stage, currentTotalMs }) => extendTimeoutForStage(stage, currentTotalMs),
      getStage: () => job.stage,
    }
  )
    .then((res) => {
      const analysisSource = res.analysisSource || res.meta?.analysisSource || "local";
      job.status = "ready";
      job.progress = 100;
      job.stage = "Analisis selesai — pilih poin penting untuk dirender";
      job.sourcePath = res.sourcePath;
      job.analysisSource = analysisSource;
      job.meta = res.meta ? { ...res.meta, analysisSource } : { analysisSource };
      job.highlights = res.highlights || [];
      job.transcript = res.transcript || [];
      saveJob(job);
      if (isYoutubeJob(job) && !params.deferStreaming) {
        ensureJobStreaming(job).catch((err) => {
          job.streamingStatus = "pending";
          job.streamingError = err.message || String(err);
          saveJob(job);
        });
      }
      return job;
    })
    .catch((err) => {
      job.status = "error";
      job.stage = "Analisis gagal";
      job.error = scrubSecretText(err.message || String(err), aiCfg.apiKey);
      saveJob(job);
      return job;
    });

  if (waitSync) {
    return await work;
  }
  return job;
}

async function startRenderJob(jobId, clips, deleteSourceAfter = false, waitSync = false, requestMusic = {}, opts = {}) {
  const job = jobs.get(jobId);
  if (!job) throw new Error(`Job tidak ditemukan: ${jobId}`);
  if (job.fileStatus === "expired") {
    throw new Error("File video sumber sudah dibersihkan otomatis, riwayat tetap tersimpan. Analisis ulang video untuk merender lagi.");
  }
  if (!job.sourcePath || !fs.existsSync(job.sourcePath)) {
    throw new Error("File video sumber sudah tidak ada (kemungkinan sudah dibersihkan). Analisis ulang video.");
  }
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new Error("Daftar klip yang akan dirender kosong.");
  }

  job.status = "rendering";
  job.deleteSourceAfterSave = false;
  job.progress = 0;
  job.stage = `Merender ${clips.length} klip...`;
  job.error = null;
  saveJob(job);
  // Versi lengkap diunggah di latar; render tidak menunggunya.
  if (isYoutubeJob(job) && !opts.streamingHandled) ensureJobStreaming(job).catch(() => {});

  const musicDefaults = loadMusicDefaults();
  const musicItems = loadMusicIndex();
  const highlightsById = new Map((job.highlights || []).map((h) => [h.id, h]));
  const normalizedClips = clips.map((clip) => {
    const norm = normalizeRenderClip(clip);
    const matchedHighlight = clip && clip.id ? highlightsById.get(clip.id) : null;
    const clipWithNiche =
      clip && clip.niche !== undefined
        ? clip
        : { ...clip, niche: matchedHighlight?.niche || "umum" };
    const musicCfg = resolveClipMusicConfig(clipWithNiche, requestMusic, musicDefaults, musicItems);
    return {
      ...norm,
      niche: musicCfg.niche,
      musicEnabled: musicCfg.musicEnabled,
      musicId: musicCfg.musicId,
      musicPath: musicCfg.musicPath,
      musicVolume: musicCfg.musicVolume,
    };
  });

  const work = runPythonClipper(
    "render",
    {
      jobDir: path.join(JOBS_DIR, jobId),
      sourcePath: job.sourcePath,
      clips: normalizedClips,
      // Sumber dihapus di sini (dropSourceIfDone), setelah render DAN unggahan selesai.
      deleteSourceAfter: false,
    },
    (line) => {
      const clean = line.replace(/^\[urus-klip\]\s*/, "");
      job.logs.push(clean);
      if (job.logs.length > 60) job.logs.shift();
      if (!/^\[clip-\d+\]\s*Shot plan/i.test(clean) && !job.stage) job.stage = clean;
      saveJob(job);
    },
    (pct, stage) => applyProgress(job, pct, stage),
    null,
    "",
    {
      signal: opts.signal || null,
      stallTimeoutMs: 8 * 60_000,
      totalTimeoutMs: Math.max(15 * 60_000, 10 * 60_000 + clips.length * 6 * 60_000),
      getStage: () => job.stage,
    }
  )
    .then((res) => {
      const newClips = formatClipUrls(jobId, res.clips);
      // Merge or replace by id
      const existing = job.renderedClips || [];
      for (const nc of newClips) {
        const idx = existing.findIndex((e) => e.id === nc.id);
        if (idx >= 0) existing[idx] = nc;
        else existing.push(nc);
      }
      job.renderedClips = existing;
      job.fileStatus = "active";
      job.filesCleanedAt = null;
      job.status = "done";
      job.progress = 100;
      job.stage = `Selesai merender ${newClips.length} klip!`;
      job.deleteSourceAfterSave = Boolean(deleteSourceAfter);
      autoExpire.markRenderDone(job);
      dropSourceIfDone(job, saveJob);
      if (!job.externalCaptions) fillClipCaptions(job).catch(() => {});
      return { job, newClips };
    })
    .catch((err) => {
      job.status = "error";
      job.stage = "Render gagal";
      job.error = err.message || String(err);
      saveJob(job);
      throw err;
    });

  if (waitSync) {
    return await work;
  }
  work.catch(() => {});
  return { job };
}

// --- ManyPage (lewat Brankas MCP) ---
const BRANKAS_ENV_PATH = path.join(ROOT_DIR, "secrets", "brankas.env");
const POTONG_MEDIA_DIR = process.env.URUS_KLIP_POTONG_MEDIA_DIR || path.join(ROOT_DIR, "worker", "potong-media");
const potongMedia = createPotongMediaStore({ dir: POTONG_MEDIA_DIR, publicBase: PUBLIC_BASE });
const manyPage = createManyPageService({
  client: createManyPageClient({ getConfig: () => loadBrankasConfig({ envPath: BRANKAS_ENV_PATH }) }),
  jobs,
  jobsDir: JOBS_DIR,
  publicBase: PUBLIC_BASE,
  draftsPath: path.join(ROOT_DIR, "worker", "manypage-drafts.json"),
  holdJobFiles: (jobId) => autoExpire.hold(jobId),
  saveJob,
  potongMedia,
  ensureStreaming: async (post) => (post.potong ? ensurePotongStreaming(post) : ensureJobStreaming(post.job)),
  makeClipTitle: (input) =>
    makeCaption({
      ...input,
      config: getGeminiConfigInternal(),
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-posting", model }),
    }),
  verifyStreaming: (link) => streaming.verifyLink(link),
});

function buildDefaultClips(job, wanted, args = {}) {
  return wanted.map((cid) => {
    const h = (job.highlights || []).find((x) => x.id === cid) || job.highlights?.[0];
    return {
      id: h ? h.id : cid,
      niche: h ? h.niche || "umum" : "umum",
      startSec: h ? h.startSec : 0,
      endSec: h ? h.endSec : 60,
      title: h ? h.title : "Klip Utama",
      customTitle: args.customTitle || "",
      showTitle: args.showTitle !== false,
      titleFormat: args.titleFormat || (args.showTitle === false ? "none" : "bottom_white_card"),
      titleSize: args.titleSize || "medium",
      titleBgColor: args.titleBgColor || "#FFFFFF",
      titleTextColor: args.titleTextColor || "#111111",
      titleAccentColor: args.titleAccentColor,
      frameEnabled: args.frameEnabled !== false,
      frameColor: args.frameColor || "#047857",
      subtitleEnabled: true,
      subtitleStyle: args.subtitleStyle || "hijau",
      customSubtitles: h ? h.subtitles : undefined,
      ratio: args.ratio || "9:16",
      quality: args.quality || "720p",
      faceFocus: args.faceFocus || "auto",
    };
  });
}

// --- Otomatisasi auto-posting (nonaktif sampai pemilik mengaktifkan sebuah aturan) ---
async function produceAutomationClips({ url, focusTopics, count, targetDuration }) {
  const analyzed = await startAnalyzeJob(
    {
      sourceType: "youtube",
      url,
      focusTopics,
      maxHighlights: Math.max(6, count),
      targetDuration: targetDuration || 60,
      aiEnabled: true,
      automation: true,
    },
    true
  );
  if (analyzed.status !== "ready") throw new Error(analyzed.error || "Analisis video gagal.");
  const ids = [...(analyzed.highlights || [])]
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .slice(0, count)
    .map((h) => h.id);
  if (!ids.length) throw new Error("Analisis tidak menemukan momen yang bisa dijadikan klip.");
  const upload = watchStreaming(() => ensureJobStreaming(analyzed));
  const { job, newClips } = await startRenderJob(analyzed.id, buildDefaultClips(analyzed, ids), true, true);
  const { error } = await upload.done;
  if (error) throw new Error(error);
  if (!isValidStreamingLink(job.streamingLink)) {
    throw new Error(job.streamingError || "Versi lengkap belum tersimpan di Urus Streaming.");
  }
  const byId = new Map((job.highlights || []).map((h) => [h.id, h]));
  return {
    jobId: job.id,
    videoTitle: job.meta?.title,
    streamingLink: job.streamingLink,
    streamingCode: job.streamingCode,
    clips: newClips.map((c) => ({
      clipId: c.id,
      title: c.title || byId.get(c.id)?.title,
      excerpt: byId.get(c.id)?.excerpt,
      filePath: path.join(JOBS_DIR, job.id, "clips", path.basename(c.fileName)),
    })),
  };
}

// Auto-Clipper mode berurutan: sumber + transkrip lewat alur analisis (tanpa AI), render per part.
async function renderSegmentParts(workDir, sourcePath, parts) {
  const defaults = loadMusicDefaults();
  const items = loadMusicIndex();
  const highlights = parts.map((p) => ({ id: p.clipId, startSec: p.startSec, endSec: p.endSec, title: p.title }));
  const clips = buildDefaultClips({ highlights }, parts.map((p) => p.clipId)).map((clip) => ({
    ...normalizeRenderClip({ ...clip, customTitle: clip.title }),
    ...resolveClipMusicConfig(clip, {}, defaults, items),
  }));
  const res = await runPythonClipper("render", { jobDir: workDir, sourcePath, clips, deleteSourceAfter: false });
  return (res.clips || []).map((c) => ({ clipId: c.id, filePath: path.join(workDir, "clips", path.basename(c.fileName)) }));
}

const segmentStore = createSegmentStore({
  dir: path.join(AUTOMATION_DIR, "segments"),
  analyze: async (url) => {
    const job = await startAnalyzeJob({ sourceType: "youtube", url, aiEnabled: false, automation: true }, true);
    if (job.status !== "ready") throw new Error(job.error || "Unduh/analisis video gagal.");
    return job;
  },
  ensureStreaming: ensureJobStreaming,
  render: renderSegmentParts,
  discardSource: (job) => {
    if (mustHoldSource(job)) return;
    try {
      fs.rmSync(job.sourcePath, { force: true });
    } catch {
      // terkunci: biar retensi yang membersihkan
    }
  },
});

const automation = createAutomation({
  dir: AUTOMATION_DIR,
  publicBase: PUBLIC_BASE,
  listVideos: (sourceUrl, limit) => listChannelVideos({ exe: findYtDlpExe(), run: runSpawnCapture, sourceUrl, limit }),
  produceClips: produceAutomationClips,
  caption: (input) =>
    makeCaption({
      ...input,
      config: getGeminiConfigInternal(),
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-posting", model }),
    }),
  client: createManyPageClient({ getConfig: () => loadBrankasConfig({ envPath: BRANKAS_ENV_PATH }) }),
  removeClipFiles: ({ jobId, clipId, mediaPath }) =>
    removeScheduledClip({ jobsDir: JOBS_DIR, jobs, saveJob, jobId, clipId, matches: (file) => sameContent(file, mediaPath) }),
  verifyStreaming: (link) => streaming.verifyLink(link),
  dryRun: process.env.URUS_KLIP_AUTOMATION_DRY_RUN === "1",
});

async function resolveWatchChannelId(sourceUrl) {
  const exe = findYtDlpExe();
  const attempts = [
    ["--flat-playlist", "--playlist-items", "0", "--dump-single-json", "--no-warnings", "--", sourceUrl],
    ["--flat-playlist", "--playlist-end", "1", "--dump-single-json", "--no-warnings", "--", sourceUrl],
  ];
  for (const args of attempts) {
    try {
      const res = await runSpawnCapture(exe, args, 120000);
      if (res.code === 0) return channelIdFromYtDlpJson(res.stdout);
    } catch {
      // coba cara berikutnya
    }
  }
  const htmlRes = await fetch(sourceUrl, {
    redirect: "follow",
    signal: AbortSignal.timeout(20000),
    headers: { "User-Agent": "UrusKlip-ChannelWatch/1.0" },
  });
  if (!htmlRes.ok) throw new Error(`Gagal membaca halaman channel (HTTP ${htmlRes.status}).`);
  return channelIdFromHtml(await htmlRes.text());
}

const channelWatch = createChannelWatch({
  dir: AUTOMATION_DIR,
  mediaDir: path.join(AUTOMATION_DIR, "media"),
  publicBase: PUBLIC_BASE,
  produceClips: produceAutomationClips,
  segments: segmentStore,
  caption: (input) =>
    makeCaption({
      ...input,
      config: getGeminiConfigInternal(),
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-clipper", model }),
    }),
  client: createManyPageClient({ getConfig: () => loadBrankasConfig({ envPath: BRANKAS_ENV_PATH }) }),
  removeClipFiles: ({ jobId, clipId, mediaPath }) =>
    removeScheduledClip({ jobsDir: JOBS_DIR, jobs, saveJob, jobId, clipId, matches: (file) => sameContent(file, mediaPath) }),
  verifyStreaming: (link) => streaming.verifyLink(link),
  dryRun: process.env.URUS_KLIP_AUTOMATION_DRY_RUN === "1",
  resolveChannelId: resolveWatchChannelId,
  listLiveVideos: (sourceUrl) => listChannelVideos({ exe: findYtDlpExe(), run: runSpawnCapture, sourceUrl, limit: 20 }),
  legacyOccupiedSlots: (channelId) => automation.occupiedPostTimes(channelId),
  legacyKnownVideos: (channelId) => automation.knownVideoIds(channelId),
});

function startAutomationLoop() {
  const minutes = Math.min(120, Math.max(5, Number(process.env.URUS_KLIP_AUTOMATION_INTERVAL_MIN) || 20));
  const run = () => automation.tick().catch((err) => console.error("[automation]", err.message));
  setTimeout(run, 30_000).unref();
  setInterval(run, minutes * 60_000).unref();
}

function startChannelWatchLoop() {
  const run = () => channelWatch.tick().catch((err) => console.error("[channel-watch]", err.message));
  setTimeout(run, 45_000).unref();
  setInterval(run, 5 * 60_000).unref();
}

// --- Bot Telegram: link -> klip -> pilih akun -> posting ---
const clipSettings = createSettingsStore(path.join(TELEGRAM_CLIP_DIR, "settings.json"), {
  // Musik yang belum pernah diatur dari web/bot mengikuti "Simpan Seterusnya".
  baseDefaults: () => musicAsClipSettings(loadMusicDefaults()),
});

function musicAsClipSettings(def) {
  return { musik: Boolean(def.musicEnabled), modeMusik: def.musicMode, lagu: def.musicId || "", volumeMusik: def.musicVolume };
}

const listMusicForForm = () => loadMusicIndex().map((m) => ({ id: m.id, name: m.name }));

/** Versi lengkap ke Urus Streaming; YouTube memakai jalur lama, Google Drive diunggah dari file lokal. */
async function ensureTelegramStreaming(job) {
  if (isYoutubeJob(job)) return ensureJobStreaming(job);
  const driveId = String(job.sourceUrl || "").match(/(?:\/d\/|[?&]id=)([A-Za-z0-9_-]{10,128})/)?.[1];
  const key = driveId || crypto.createHash("sha1").update(String(job.sourceUrl || job.id)).digest("hex");
  return runJobStreaming(job, (onProgress) =>
    streaming.ensureFullVideo({
      originRef: `gd:${key}`.slice(0, 80),
      filePath: job.sourcePath,
      title: job.meta?.title || "Video Google Drive",
      duration: job.meta?.duration || 0,
      onProgress,
    }),
  );
}

/** Ringkasan token Gemini untuk ditampilkan di atas pesan bot. */
function geminiHeadline() {
  const u = summarizeGeminiUsage(GEMINI_USAGE_PATH, Date.now(), GEMINI_META_PATH);
  const billing = readMeta(GEMINI_META_PATH).billing.status;
  return {
    tokens: Number(u.tokens?.total ?? u.tokens) || 0,
    costUsd: u.estimateCostUsd || 0,
    costIdr: u.estimateCostIdr || 0,
    billing,
  };
}

const telegramClip = createTelegramClip({
  dir: TELEGRAM_CLIP_DIR,
  publicBase: PUBLIC_BASE,
  settingsStore: clipSettings,
  produce: createClipProducer({
    jobsDir: JOBS_DIR,
    jobs,
    saveJob,
    newJobId: () => "klip-" + crypto.randomBytes(4).toString("hex"),
    analyze: (params) => startAnalyzeJob({ ...params, deferStreaming: true }, true),
    ensureStreaming: ensureTelegramStreaming,
    buildClips: (job, ids) => buildDefaultClips(job, ids),
    render: (jobId, clips, requestMusic, { deleteSource = true, signal = null } = {}) =>
      startRenderJob(jobId, clips, deleteSource, true, requestMusic, { signal, streamingHandled: true }),
  }),
  producePotong: createPotongProducer({
    dir: path.join(TELEGRAM_CLIP_DIR, "potong-src"),
    base: process.env.URUS_KLIP_POTONG_LOCAL_BASE || undefined,
    apiKey: process.env.URUS_POTONG_API_KEY || "",
    ensureStreaming: ensurePotongStreaming,
  }),
  listMusic: listMusicForForm,
  caption: (input) =>
    makeCaption({
      ...input,
      config: getGeminiConfigInternal(),
      onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "auto-clipper", model }),
    }),
  client: createManyPageClient({ getConfig: () => loadBrankasConfig({ envPath: BRANKAS_ENV_PATH }) }),
  verifyStreaming: (link) => streaming.verifyLink(link),
  occupiedSlots: (channelId) => [...automation.occupiedPostTimes(channelId), ...channelWatch.occupiedPostTimes(channelId)],
  intervalFor: (channelId) => channelWatch.intervalFor(channelId),
  removeClipFiles: ({ jobId, clipId, mediaPath }) =>
    removeScheduledClip({ jobsDir: JOBS_DIR, jobs, saveJob, jobId, clipId, matches: (file) => sameContent(file, mediaPath) }),
  geminiSummary: geminiHeadline,
  dryRun: process.env.URUS_CLIP_TG_DRY_RUN === "1",
});
setInterval(() => telegramClip.cleanup(), 60 * 60_000).unref();

// --- Panel "Hubungkan Bot Telegram" (host penerima update: folder bot/, di VPS) ---
const telegramBot = createTelegramBot({
  dir: process.env.URUS_KLIP_TELEGRAM_BOT_DIR || path.join(ROOT_DIR, "worker", "telegram-bot"),
  keyPath: process.env.URUS_KLIP_TG_KEY_PATH || path.join(ROOT_DIR, "secrets", "telegram-bot.key"),
  settingsStore: clipSettings,
  listMusic: listMusicForForm,
});

// --- MCP JSON-RPC 2.0 ---
const MCP_TOOLS = [
  {
    name: "urus_klip_analyze",
    description: "Analisis video YouTube atau Google Drive: unduh, transkrip otomatis (faster-whisper), dan deteksi poin/momen penting (bisa diarahkan topik/kata kunci).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Link YouTube atau Google Drive (publik)" },
        sourceType: { type: "string", enum: ["youtube", "gdrive"], description: "Otomatis terdeteksi dari URL jika dikosongkan" },
        focusTopics: { type: "string", description: "Opsional: topik/kata kunci penting dipisah koma, mis. 'tips jualan, modal kecil'" },
        targetDuration: { type: "number", description: "Target durasi klip dalam detik (default 60)" },
        downloadQuality: { type: "string", enum: ["480p", "720p", "1080p"], description: "Resolusi unduh (default 720p)" },
        aiEnabled: { type: "boolean", description: "Gunakan AI Gemini untuk analisis highlight & judul (default true jika API key tersedia)" },
        wait: { type: "boolean", description: "Tunggu sampai analisis selesai (default true)" },
      },
      required: ["url"],
    },
  },
  {
    name: "urus_klip_render",
    description: "Render klip AI dari job hasil analisis dengan fokus pembicara aktif (auto/center/blur_bg), judul hook, subtitle (kasual/tegas/minimal), ratio (9:16, 16:9, 1:1, 4:5), dan kualitas (480p, 720p, 1080p).",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "ID job dari urus_klip_analyze" },
        clipIds: { type: "array", items: { type: "string" }, description: "Opsional: ID highlight yg dirender, mis. ['clip-1']. Default klip #1." },
        ratio: { type: "string", enum: ["9:16", "16:9", "1:1", "4:5"], description: "Rasio klip (default 9:16)" },
        quality: { type: "string", enum: ["480p", "720p", "1080p"], description: "Kualitas video (default 720p)" },
        faceFocus: { type: "string", enum: ["auto", "center", "blur_bg"], description: "Mode fokus pembicara (default auto)" },
        subtitleStyle: { type: "string", enum: ["hijau", "kasual", "tegas", "minimal"], description: "Gaya subtitle (default hijau)" },
        showTitle: { type: "boolean", description: "Tampilkan judul overlay di video (default true)" },
        titleFormat: { type: "string", enum: ["bottom_white_card", "top_quote", "none"], description: "Format judul (default bottom_white_card)" },
        titleSize: { type: "string", enum: ["small", "medium", "large"], description: "Ukuran judul (default medium)" },
        titleBgColor: { type: "string", description: "Warna latar kotak judul hex (default #FFFFFF)" },
        titleTextColor: { type: "string", description: "Warna teks utama judul hex (default #111111)" },
        titleAccentColor: { type: "string", description: "Warna aksen/badge kutip hex (default #C81E1E / #FFD600)" },
        customTitle: { type: "string", description: "Opsional: teks judul kustom (dukung *kata* untuk aksen)" },
        frameEnabled: { type: "boolean", description: "Aktifkan bingkai warna gradasi tanpa teks (default true)" },
        frameColor: { type: "string", description: "Warna bingkai hex (default #047857)" },
        musicEnabled: { type: "boolean", description: "Opsional: aktifkan musik latar permanen (default mengikuti pengaturan server)" },
        musicMode: { type: "string", enum: ["auto_niche", "manual"], description: "Opsional: mode musik 'auto_niche' atau 'manual'" },
        musicId: { type: "string", description: "Opsional: ID musik latar tersimpan (default mengikuti pengaturan server)" },
        musicVolume: { type: "number", description: "Opsional: volume musik latar 0-100 (default 18)" },
        deleteSourceAfter: { type: "boolean", description: "Hapus file sumber mentah setelah render untuk hemat disk (default false)" },
        wait: { type: "boolean", description: "Tunggu sampai render selesai (default true)" },
      },
      required: ["jobId"],
    },
  },
  {
    name: "urus_klip_status",
    description: "Cek status, daftar poin penting (highlights), dan link download klip untuk suatu jobId.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"],
    },
  },
  {
    name: "urus_klip_list",
    description: "Daftar semua job Urus Klip terbaru di worker.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_delete",
    description: "Hapus job Urus Klip beserta file sementara dan klipnya untuk mengosongkan ruang disk.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"],
    },
  },
  {
    name: "urus_klip_storage",
    description: "Ringkasan penggunaan penyimpanan file video aktif, jumlah riwayat tersimpan, dan pengaturan retensi auto-hapus (read-only).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_ai_status",
    description: "Status AI Gemini dan chat asisten Urus Klip (read-only, tanpa API key).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_manypage_status",
    description: "Cek koneksi nyata konektor ManyPage (read-only, tanpa token).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_automation_status",
    description: "Status auto-posting ManyPage: aturan, ringkasan riwayat, dan error terakhir (read-only, tanpa rahasia).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_telegram_clip",
    description: "Integrasi bot Telegram: pengaturan klip default pemilik dan ringkasan job (read-only, tanpa rahasia).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_bot_opsi",
    description: "Daftar pilihan form Urus Clip dan Urus Potong (sumber yang sama dengan web dan bot Telegram) beserta nilai default terkini. Read-only, tanpa token.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_telegram_bot",
    description: "Status bot Telegram yang dihubungkan: terhubung atau tidak, @username, jumlah pengguna diizinkan, host, mode polling, job bot terakhir. Read-only, tanpa token.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "urus_klip_gemini_usage",
    description: "Pemakaian token Gemini API yang tercatat (chat, analisis, auto-posting), status gratis/berbayar, dan biaya. Read-only, tanpa API key.",
    inputSchema: { type: "object", properties: {} },
  },
];

async function handleMcpCall(body) {
  const { id, method, params } = body || {};
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "urus-klip", version: "1.0.0" },
      },
    };
  }
  if (method === "notifications/initialized" || method === "ping") {
    return id !== undefined ? { jsonrpc: "2.0", id, result: {} } : null;
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }
  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};
    try {
      let out;
      if (toolName === "urus_klip_analyze") {
        const url = String(args.url || "").trim();
        if (!url) throw new Error("url wajib diisi");
        const sourceType = args.sourceType || (url.includes("drive.google.com") ? "gdrive" : "youtube");
        const wait = args.wait !== false;
        const job = await startAnalyzeJob(
          {
            sourceType,
            url,
            focusTopics: args.focusTopics || "",
            targetDuration: args.targetDuration || 60,
            downloadQuality: args.downloadQuality || "720p",
            aiEnabled: args.aiEnabled,
          },
          wait
        );
        out = {
          jobId: job.id,
          status: job.status,
          analysisSource: job.analysisSource || job.meta?.analysisSource,
          error: job.error,
          meta: job.meta,
          highlights: (job.highlights || []).map((h) => ({
            id: h.id,
            title: h.title,
            niche: h.niche || "umum",
            score: h.score,
            reason: h.reason,
            startSec: h.startSec,
            endSec: h.endSec,
            durationSec: h.durationSec,
            matchedTopics: h.matchedTopics,
            excerpt: h.excerpt,
          })),
        };
      } else if (toolName === "urus_klip_render") {
        const job = jobs.get(args.jobId);
        if (!job) throw new Error(`Job ${args.jobId} tidak ditemukan`);
        const wanted = Array.isArray(args.clipIds) && args.clipIds.length > 0 ? args.clipIds : [job.highlights?.[0]?.id || "clip-1"];
        const clips = buildDefaultClips(job, wanted, args);
        const wait = args.wait !== false;
        const mcpMusic = {};
        if (args.musicEnabled !== undefined) mcpMusic.musicEnabled = args.musicEnabled;
        if (args.musicMode !== undefined) mcpMusic.musicMode = args.musicMode;
        if (args.musicId !== undefined) mcpMusic.musicId = args.musicId;
        if (args.musicVolume !== undefined) mcpMusic.musicVolume = args.musicVolume;
        const res = await startRenderJob(args.jobId, clips, Boolean(args.deleteSourceAfter), wait, mcpMusic);
        out = {
          jobId: res.job.id,
          status: res.job.status,
          renderedClips: res.job.renderedClips,
        };
      } else if (toolName === "urus_klip_status") {
        const job = jobs.get(args.jobId);
        if (!job) throw new Error(`Job ${args.jobId} tidak ditemukan`);
        const enriched = enrichJobClipsForResponse(job);
        out = {
          id: enriched.id,
          status: enriched.status,
          stage: enriched.stage,
          fileStatus: enriched.fileStatus,
          filesCleanedAt: enriched.filesCleanedAt,
          analysisSource: enriched.analysisSource || enriched.meta?.analysisSource,
          error: enriched.error,
          meta: enriched.meta,
          highlightsCount: (enriched.highlights || []).length,
          highlights: (enriched.highlights || []).map((h) => ({
            id: h.id, title: h.title, niche: h.niche || "umum", score: h.score, startSec: h.startSec, endSec: h.endSec, reason: h.reason,
          })),
          renderedClips: enriched.renderedClips,
          zipUrl: enriched.zipUrl,
        };
      } else if (toolName === "urus_klip_list") {
        out = Array.from(jobs.values())
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
          .slice(0, 20)
          .map((j) => ({
            id: j.id,
            status: j.status,
            fileStatus: j.fileStatus || "active",
            filesCleanedAt: j.filesCleanedAt || null,
            sourceType: j.sourceType,
            title: j.meta?.title || j.sourceUrl || j.id,
            highlightsCount: (j.highlights || []).length,
            renderedCount: (j.renderedClips || []).length,
            createdAt: j.createdAt,
          }));
      } else if (toolName === "urus_klip_delete") {
        const job = jobs.get(args.jobId);
        if (!job) throw new Error(`Job ${args.jobId} tidak ditemukan`);
        if (isSourceBusy(args.jobId)) throw new Error("Versi lengkap job ini masih diunggah. Coba hapus lagi setelah selesai.");
        fs.rmSync(path.join(JOBS_DIR, args.jobId), { recursive: true, force: true });
        jobs.delete(args.jobId);
        out = { ok: true, deleted: args.jobId };
      } else if (toolName === "urus_klip_storage") {
        out = getStorageSummary({
          jobsDir: JOBS_DIR,
          settingsPath: RETENTION_SETTINGS_PATH,
          jobsMap: jobs,
          nextCleanupAt,
        });
      } else if (toolName === "urus_klip_ai_status") {
        const ai = getAiSettingsStatus();
        out = { ...ai, chatAvailable: ai.aiEnabled };
      } else if (toolName === "urus_klip_manypage_status") {
        out = await manyPage.status();
      } else if (toolName === "urus_klip_automation_status") {
        out = automation.summary();
      } else if (toolName === "urus_klip_telegram_clip") {
        out = telegramClip.summary();
      } else if (toolName === "urus_klip_bot_opsi") {
        out = telegramClip.optionsInfo();
      } else if (toolName === "urus_klip_telegram_bot") {
        out = { ...telegramBot.summary(), lastJobs: telegramClip.summary().recentJobs };
      } else if (toolName === "urus_klip_gemini_usage") {
        out = summarizeGeminiUsage(GEMINI_USAGE_PATH, Date.now(), GEMINI_META_PATH);
      } else {
        throw new Error(`Tool tidak dikenal: ${toolName}`);
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true },
      };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

// --- Main HTTP Server ---
const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  const pathname = urlObj.pathname;

  // Klip otomatisasi untuk ManyPage (di luar folder job: tidak kena timer 60 detik / retensi)
  const mediaMatch = pathname.match(/^\/media\/automation\/([^/]+)$/);
  if (mediaMatch && (req.method === "GET" || req.method === "HEAD")) {
    return serveMedia(req, res, automation.mediaPath(mediaMatch[1]) || channelWatch.mediaPath(mediaMatch[1]));
  }
  const telegramMediaMatch = pathname.match(/^\/media\/telegram\/([^/]+)$/);
  if (telegramMediaMatch && (req.method === "GET" || req.method === "HEAD")) {
    return serveMedia(req, res, telegramClip.mediaPath(telegramMediaMatch[1]));
  }
  const potongMediaMatch = pathname.match(/^\/media\/potong\/([^/]+)$/);
  if (potongMediaMatch && (req.method === "GET" || req.method === "HEAD")) {
    return serveMedia(req, res, potongMedia.mediaPath(potongMediaMatch[1]));
  }

  // /api/chat, /api/manypage/*, /api/streaming/ensure, /api/clip-caption hanya untuk Origin yang dikenal
  if (isOriginBlocked(req.method, pathname, req.headers.origin)) {
    return sendJson(res, 403, { ok: false, error: "Origin tidak diizinkan." });
  }

  try {
    // Host bot Telegram (VPS): sinkron konfigurasi dan pairing, wajib secret bersama
    if (pathname.startsWith("/api/integration/telegram-bot/")) {
      const r = await handleBotHost({
        req,
        pathname,
        bot: telegramBot,
        secret: loadBotSecret({ envPath: BOT_SECRET_ENV_PATH, parse: parseEnvText }),
        isAuthorized,
        readJsonBody,
        header: SECRET_HEADER,
      });
      return sendJson(res, r.status, r.body);
    }

    // Bot Telegram: wajib secret bersama
    if (pathname.startsWith("/api/integration/telegram-clip/")) {
      const r = await handleTelegramClip({
        req,
        pathname,
        service: telegramClip,
        secret: loadBotSecret({ envPath: BOT_SECRET_ENV_PATH, parse: parseEnvText }),
        isAuthorized,
        readJsonBody,
      });
      if (r.file) return serveMedia(req, res, r.file);
      return sendJson(res, r.status, r.body);
    }

    // Otomatisasi: hanya untuk pemilik (lewat server Next.js yang memegang kunci)
    if (isAutomationPath(pathname)) {
      const r = await handleAutomation({
        req,
        pathname,
        automation,
        watch: channelWatch,
        clipSettings,
        bot: telegramBot,
        key: loadAutomationKey({ envPath: AUTOMATION_ENV_PATH }),
        readJsonBody,
      });
      return sendJson(res, r.status, r.body);
    }

    // Health (GET /health & alias GET /api/health)
    if (req.method === "GET" && (pathname === "/health" || pathname === "/api/health")) {
      const ai = getAiSettingsStatus();
      return sendJson(res, 200, {
        ok: true,
        service: "urus-klip-worker",
        version: "1.0.0",
        runtime: process.env.URUS_RUNTIME || (process.platform + "-" + process.arch),
        host: process.env.URUS_HOST_LABEL || os.hostname(),
        pythonReady: fs.existsSync(PYTHON_EXE),
        clipperReady: fs.existsSync(CLIPPER_PY),
        cookiesConfigured: getCookiesStatus().configured,
        aiEnabled: ai.aiEnabled,
        hasGeminiKey: ai.hasGeminiKey,
        aiModel: ai.aiModel,
        aiProvider: ai.aiProvider,
        jobsCount: jobs.size,
        timestamp: new Date().toISOString(),
      });
    }

    // AI Gemini Settings (NEVER returns raw key)
    if (req.method === "GET" && pathname === "/api/settings") {
      return sendJson(res, 200, getAiSettingsStatus());
    }
    if (req.method === "POST" && (pathname === "/api/settings" || pathname === "/api/ai-key")) {
      let body;
      try {
        body = await readJsonBody(req, 256 * 1024);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Body JSON tidak valid." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: "Payload pengaturan tidak valid." });
      }
      try {
        const status = updateGeminiSettings(body);
        return sendJson(res, 200, status);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Gagal menyimpan pengaturan AI." });
      }
    }
    if (req.method === "DELETE" && pathname === "/api/ai-key") {
      try {
        const status = updateGeminiSettings({ deleteKey: true });
        return sendJson(res, 200, status);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Gagal menghapus key AI." });
      }
    }

    // Cookies YouTube API (synced with Urus Potong)
    if (req.method === "GET" && pathname === "/api/cookies/status") {
      return sendJson(res, 200, getCookiesStatus());
    }
    if (req.method === "POST" && pathname === "/api/cookies") {
      const body = await readJsonBody(req, 5 * 1024 * 1024);
      const { netscape, count, formatDetected } = parseAndConvertCookies(body.content || body.cookies || "");
      fs.mkdirSync(path.dirname(COOKIES_PATH), { recursive: true });
      fs.writeFileSync(COOKIES_PATH, netscape, "utf-8");
      const st = getCookiesStatus();
      return sendJson(res, 200, { ...st, count, formatDetected });
    }
    if (req.method === "DELETE" && pathname === "/api/cookies") {
      if (fs.existsSync(COOKIES_PATH)) fs.unlinkSync(COOKIES_PATH);
      return sendJson(res, 200, getCookiesStatus());
    }

    // Analyze (YouTube / Google Drive JSON OR multipart direct file upload)
    if (req.method === "POST" && pathname === "/api/analyze") {
      const waitSync = urlObj.searchParams.get("wait") === "1";
      const ct = req.headers["content-type"] || "";
      if (ct.includes("multipart/form-data")) {
        const jobId = "klip-" + crypto.randomBytes(4).toString("hex");
        const jobDir = path.join(JOBS_DIR, jobId);
        fs.mkdirSync(jobDir, { recursive: true });
        const { fields, uploadedFile, originalName } = await parseMultipartUpload(req, jobDir);
        if (!uploadedFile) return sendJson(res, 400, { ok: false, error: "File video belum dipilih." });
        const job = await startAnalyzeJob(
          {
            jobId,
            sourceType: "upload",
            filePath: uploadedFile,
            originalName,
            focusTopics: fields.focusTopics || "",
            targetDuration: Number(fields.targetDuration || 60),
            maxHighlights: Number(fields.maxHighlights || 6),
            language: fields.language || "auto",
            aiEnabled: parseOptionalBool(fields.aiEnabled),
          },
          waitSync
        );
        return sendJson(res, 200, { ok: true, jobId: job.id, status: job.status, job });
      } else {
        const body = await readJsonBody(req);
        const url = String(body.url || "").trim();
        if (!url) return sendJson(res, 400, { ok: false, error: "URL YouTube atau Google Drive wajib diisi." });
        const sourceType = body.sourceType || (url.includes("drive.google.com") ? "gdrive" : "youtube");
        const job = await startAnalyzeJob(
          {
            sourceType,
            url,
            downloadQuality: body.downloadQuality || "720p",
            focusTopics: body.focusTopics || "",
            targetDuration: Number(body.targetDuration || 60),
            maxHighlights: Number(body.maxHighlights || 6),
            language: body.language || "auto",
            aiEnabled: parseOptionalBool(body.aiEnabled),
          },
          waitSync
        );
        return sendJson(res, 200, { ok: true, jobId: job.id, status: job.status, job });
      }
    }

    // Permanent Background Music API
    if (req.method === "GET" && pathname === "/api/music") {
      return sendJson(res, 200, {
        ok: true,
        items: loadMusicIndex(),
        defaults: loadMusicDefaults(),
      });
    }

    const musicAudioMatch = pathname.match(/^\/api\/music\/([^/]+)\/audio$/);
    if (req.method === "GET" && musicAudioMatch) {
      let decodedId;
      try {
        decodedId = decodeURIComponent(musicAudioMatch[1]);
      } catch {
        return sendJson(res, 400, { ok: false, error: "ID musik tidak valid." });
      }
      const id = validateMusicId(decodedId);
      if (!id) return sendJson(res, 400, { ok: false, error: "ID musik tidak valid." });

      const item = loadMusicIndex().find((x) => x.id === id);
      if (!item) return sendJson(res, 404, { ok: false, error: "Musik tidak ditemukan." });

      const filePath = resolveMusicFilePath(item.filename);
      if (!filePath || !fs.existsSync(filePath)) {
        return sendJson(res, 404, { ok: false, error: "File musik tidak ditemukan." });
      }

      const stat = fs.statSync(filePath);
      const total = stat.size;
      const ext = path.extname(item.filename).toLowerCase();
      const contentType = AUDIO_MIME_BY_EXT[ext] || "audio/mpeg";
      const headers = {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
      };

      const range = req.headers.range;
      const isMedia = contentType === "video/mp4";
      const transfer = isMedia
        ? autoExpire.beginTransfer(jobId, { kind: isDownload && !range ? "clip" : "preview", file: fileName })
        : null;
      if (transfer) {
        res.on("finish", () => transfer.finish());
        res.on("close", () => {
          if (!res.writableFinished) transfer.abort();
        });
      }
      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= total || end < start) {
          res.writeHead(416, { "Content-Range": `bytes */${total}` });
          return res.end();
        }
        res.writeHead(206, {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...headers, "Content-Length": total });
        fs.createReadStream(filePath).pipe(res);
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/music/upload") {
      const ct = req.headers["content-type"] || "";
      if (!ct.includes("multipart/form-data")) {
        return sendJson(res, 400, { ok: false, error: "Upload musik harus menggunakan multipart/form-data." });
      }
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-music-up-"));
      try {
        const { fields, uploadedFile, originalName } = await parseMultipartUpload(req, tmpDir);
        if (!uploadedFile) {
          return sendJson(res, 400, { ok: false, error: "File audio atau video belum dipilih." });
        }
        const saved = await saveUploadedMusic(uploadedFile, originalName, fields.name || "");
        return sendJson(res, 200, { ok: true, ...saved });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Gagal mengunggah musik." });
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {}
      }
    }

    if (req.method === "POST" && pathname === "/api/music/import-url") {
      let body;
      try {
        body = await readJsonBody(req, 256 * 1024);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Body JSON tidak valid." });
      }
      try {
        const imported = await importMusicFromUrl(body?.url, body?.name);
        return sendJson(res, 200, { ok: true, ...imported });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Gagal mengambil audio dari link." });
      }
    }

    if (req.method === "POST" && pathname === "/api/music/defaults") {
      let body;
      try {
        body = await readJsonBody(req, 128 * 1024);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Body JSON tidak valid." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: "Payload pengaturan musik tidak valid." });
      }
      try {
        const defaults = saveMusicDefaults(body);
        clipSettings.save(musicAsClipSettings(defaults));
        return sendJson(res, 200, { ok: true, defaults });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Gagal menyimpan default musik." });
      }
    }

    const musicIdMatch = pathname.match(/^\/api\/music\/([^/]+)$/);
    if (req.method === "DELETE" && musicIdMatch) {
      let decodedId;
      try {
        decodedId = decodeURIComponent(musicIdMatch[1]);
      } catch {
        return sendJson(res, 400, { ok: false, error: "ID musik tidak valid." });
      }
      const id = validateMusicId(decodedId);
      if (!id) return sendJson(res, 400, { ok: false, error: "ID musik tidak valid." });
      const removed = deleteMusicById(id);
      if (!removed) return sendJson(res, 404, { ok: false, error: "Musik tidak ditemukan." });
      return sendJson(res, 200, { ok: true, ...removed });
    }

    // Render clips
    if (req.method === "POST" && pathname === "/api/render") {
      const waitSync = urlObj.searchParams.get("wait") === "1";
      const body = await readJsonBody(req);
      if (!body.jobId) return sendJson(res, 400, { ok: false, error: "jobId wajib diisi." });
      const settingsObj = body.settings && typeof body.settings === "object" ? body.settings : {};
      const requestMusic = {};
      for (const k of ["musicEnabled", "musicMode", "musicId", "musicVolume", "niches"]) {
        if (body[k] !== undefined) requestMusic[k] = body[k];
        else if (settingsObj[k] !== undefined) requestMusic[k] = settingsObj[k];
      }
      const resData = await startRenderJob(
        body.jobId,
        body.clips || [],
        Boolean(body.deleteSourceAfter),
        waitSync,
        requestMusic
      );
      return sendJson(res, 200, { ok: true, jobId: resData.job.id, status: resData.job.status, job: resData.job });
    }

    // Storage & Retention API
    if (req.method === "GET" && pathname === "/api/storage") {
      return sendJson(
        res,
        200,
        getStorageSummary({
          jobsDir: JOBS_DIR,
          settingsPath: RETENTION_SETTINGS_PATH,
          jobsMap: jobs,
          nextCleanupAt,
        })
      );
    }

    if (req.method === "POST" && pathname === "/api/storage/retention") {
      let body;
      try {
        body = await readJsonBody(req, 64 * 1024);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Body JSON tidak valid." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: "Payload pengaturan retensi tidak valid." });
      }
      try {
        const validMinutes = resolveRetentionMinutesFromPayload(body);
        saveRetentionSettings(RETENTION_SETTINGS_PATH, { retentionMinutes: validMinutes });
        nextCleanupAt = validMinutes > 0 ? new Date(Date.now() + CLEANUP_INTERVAL_MS).toISOString() : null;
        const summary = getStorageSummary({
          jobsDir: JOBS_DIR,
          settingsPath: RETENTION_SETTINGS_PATH,
          jobsMap: jobs,
          nextCleanupAt,
        });
        return sendJson(res, 200, summary);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Nilai retentionMinutes tidak valid." });
      }
    }

    if (req.method === "POST" && pathname === "/api/storage/cleanup") {
      try {
        const result = runRetentionCleanup({
          jobsDir: JOBS_DIR,
          settingsPath: RETENTION_SETTINGS_PATH,
          jobsMap: jobs,
          manual: true,
          isTransferActive: (id) => autoExpire.hasActiveTransfer(id),
        });
        const summary = getStorageSummary({
          jobsDir: JOBS_DIR,
          settingsPath: RETENTION_SETTINGS_PATH,
          jobsMap: jobs,
          nextCleanupAt,
        });
        return sendJson(res, 200, { ...result, summary });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message || "Gagal menjalankan pembersihan penyimpanan." });
      }
    }

    // Chat asisten Gemini (hanya mengusulkan aksi; tidak mengeksekusi apa pun)
    if (req.method === "POST" && pathname === "/api/chat") {
      try {
        const body = await readJsonBody(req, 128 * 1024);
        const clientState = body?.state && typeof body.state === "object" && !Array.isArray(body.state) ? body.state : {};
        const result = await runChat({
          config: getGeminiConfigInternal(),
          message: body?.message,
          history: body?.history,
          state: {
            ...clientState,
            worker: {
              jobs: Array.from(jobs.values())
                .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
                .slice(0, 12)
                .map((j) => ({
                  id: j.id,
                  status: j.status,
                  title: j.meta?.title || j.sourceUrl || j.id,
                  highlights: (j.highlights || []).slice(0, 8).map((h) => ({ id: h.id, title: h.title })),
                })),
              automation: (() => {
                const s = automation.status();
                return {
                  ok: s.ok,
                  dryRun: s.dryRun,
                  running: s.running,
                  rules: (s.rules || []).map((r) => ({
                    id: r.id,
                    name: r.name,
                    source: r.source,
                    channelName: r.channelName,
                    platform: r.platform,
                    times: r.times,
                    clipsPerVideo: r.clipsPerVideo,
                    focusTopics: r.focusTopics,
                    targetDuration: r.targetDuration || 60,
                    enabled: r.enabled === true,
                  })),
                  history: (s.history || []).slice(0, 8).map((h) => ({
                    at: h.at,
                    source: h.source,
                    video: h.video,
                    clip: h.clip,
                    channel: h.channel,
                    postTime: h.postTime,
                    status: h.status,
                  })),
                  errors: (s.errors || []).slice(0, 5),
                };
              })(),
              geminiUsage: summarizeGeminiUsage(GEMINI_USAGE_PATH, Date.now(), GEMINI_META_PATH),
            },
          },
          onUsage: (data, model) => recordGeminiUsage(GEMINI_USAGE_PATH, data, { source: "chat", model }),
        });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, err.status || 400, { ok: false, error: err.message || "Chat gagal." });
      }
    }

    if (req.method === "GET" && pathname === "/api/gemini-usage") {
      maybeRefreshPricing(GEMINI_META_PATH).catch(() => {});
      return sendJson(res, 200, summarizeGeminiUsage(GEMINI_USAGE_PATH, Date.now(), GEMINI_META_PATH));
    }

    if (pathname === "/api/gemini-billing") {
      const key = loadAutomationKey({ envPath: AUTOMATION_ENV_PATH });
      if (!isAuthorized(req.headers["x-urus-klip-automation-key"], key)) {
        return sendJson(res, 401, { ok: false, error: "Tidak diizinkan." });
      }
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "Metode tidak diizinkan." });
      try {
        const body = await readJsonBody(req, 8 * 1024);
        if (body?.confirmed !== true) {
          return sendJson(res, 400, { ok: false, error: "Aksi ini memerlukan konfirmasi pengguna (confirmed: true)." });
        }
        setBillingStatus(GEMINI_META_PATH, String(body.status || ""), {
          note: typeof body.note === "string" ? body.note : undefined,
        });
        return sendJson(res, 200, { ok: true, ...summarizeGeminiUsage(GEMINI_USAGE_PATH, Date.now(), GEMINI_META_PATH) });
      } catch (err) {
        return sendJson(res, err.status || 400, { ok: false, error: err.message || "Status Gemini gagal diubah." });
      }
    }

    if (req.method === "POST" && pathname === "/api/streaming/ensure") {
      try {
        const body = await readJsonBody(req, 64 * 1024);
        if (body?.source === "potong") {
          const job = await potongMedia.readJobMeta(body.jobId);
          if (!parseYoutubeId(job.url || job.videoId)) {
            return sendJson(res, 200, { ok: true, required: false, streamingLink: null });
          }
          const saved = await ensurePotongStreaming({ sourceUrl: job.url, videoId: job.videoId, videoTitle: job.title, title: job.title });
          return sendJson(res, 200, { ok: true, required: true, streamingLink: saved.link, streamingStatus: "saved" });
        }
        const job = jobs.get(String(body?.jobId || ""));
        if (!job) return sendJson(res, 404, { ok: false, error: "Job tidak ditemukan." });
        if (!isYoutubeJob(job)) return sendJson(res, 200, { ok: true, required: false, streamingLink: null });
        const saved = await ensureJobStreaming(job);
        return sendJson(res, 200, { ok: true, required: true, streamingLink: saved.link, streamingStatus: "saved" });
      } catch (err) {
        return sendJson(res, err.status || 502, { ok: false, error: err.message || "Versi lengkap belum tersimpan.", streamingStatus: "pending" });
      }
    }

    if (req.method === "POST" && pathname === "/api/clip-caption") {
      try {
        const body = await readJsonBody(req, 64 * 1024);
        return sendJson(res, 200, await resolveClipCaptionPayload(body));
      } catch (err) {
        return sendJson(res, err.status || 502, { ok: false, error: err.message || "Caption belum siap." });
      }
    }

    // Konektor ManyPage
    if (pathname.startsWith("/api/manypage/")) {
      const route = `${req.method} ${pathname.slice("/api/manypage/".length)}`;
      try {
        if (route === "GET status") return sendJson(res, 200, await manyPage.status());
        if (route === "GET channels") return sendJson(res, 200, await manyPage.channels());
        const action = { "POST prepare": "prepare", "POST draft": "draft", "POST schedule": "schedule" }[route];
        if (action) {
          const body = await readJsonBody(req, 64 * 1024);
          return sendJson(res, 200, await manyPage[action](body));
        }
      } catch (err) {
        return sendJson(res, err.status || 502, { ok: false, error: err.message || "ManyPage gagal." });
      }
    }

    // List jobs (supports optional ?limit=20&page=1 or ?offset=0)
    if (req.method === "GET" && pathname === "/api/jobs") {
      const list = Array.from(jobs.values())
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((j) => ({
          id: j.id,
          status: j.status,
          stage: j.stage,
          fileStatus: j.fileStatus || "active",
          filesCleanedAt: j.filesCleanedAt || null,
          sourceType: j.sourceType,
          sourceUrl: j.sourceUrl,
          focusTopics: j.focusTopics,
          analysisSource: j.analysisSource || j.meta?.analysisSource,
          meta: j.meta,
          highlightsCount: (j.highlights || []).length,
          renderedCount: (j.renderedClips || []).length,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
          error: j.error,
        }));
      const paged = paginateJobsList(list, urlObj.searchParams);
      if (!paged.paginated) {
        return sendJson(res, 200, {
          ok: true,
          jobs: paged.jobs,
          total: paged.total,
          hasMore: false,
          failedCount: paged.failedCount,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        jobs: paged.jobs,
        total: paged.total,
        page: paged.page,
        limit: paged.limit,
        offset: paged.offset,
        hasMore: paged.hasMore,
        failedCount: paged.failedCount,
      });
    }

    // Bulk delete jobs (registered BEFORE /api/jobs/:id)
    if (req.method === "POST" && pathname === "/api/jobs/bulk-delete") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || "Body JSON tidak valid." });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 400, { ok: false, error: "Payload tidak valid." });
      }

      const ID_RE = /^[a-zA-Z0-9_-]+$/;
      const hasIds = body.ids !== undefined;
      let targetIds = [];

      if (hasIds) {
        if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === "string")) {
          return sendJson(res, 400, { ok: false, error: "Field ids harus berupa array string." });
        }
        for (const id of body.ids) {
          if (!ID_RE.test(id)) {
            return sendJson(res, 400, { ok: false, error: "Format id job tidak valid." });
          }
        }
        targetIds = Array.from(new Set(body.ids));
      } else if (body.status === "error") {
        targetIds = Array.from(jobs.values())
          .filter((j) => j.status === "error")
          .map((j) => j.id);
      } else if (body.status === "all") {
        targetIds = Array.from(jobs.keys());
      } else {
        return sendJson(res, 400, {
          ok: false,
          error: "Payload tidak valid: sertakan ids (array string) atau status ('error' | 'all').",
        });
      }

      const resolvedJobsDir = path.resolve(JOBS_DIR);
      const deletedIds = [];
      const skippedActiveIds = [];

      for (const id of targetIds) {
        if (!ID_RE.test(id)) continue;
        const job = jobs.get(id);
        if (!job) continue;
        if (job.status === "analyzing" || job.status === "rendering" || isSourceBusy(id)) {
          skippedActiveIds.push(id);
          continue;
        }
        const targetDir = path.resolve(resolvedJobsDir, id);
        const rel = path.relative(resolvedJobsDir, targetDir);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
        jobs.delete(id);
        deletedIds.push(id);
      }

      return sendJson(res, 200, {
        ok: true,
        deletedIds,
        skippedActiveIds,
        remainingCount: jobs.size,
      });
    }

    // Niat unduh dari UI: batalkan timer 60 detik sebelum browser mulai mengunduh
    const intentMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/download-intent$/);
    if (req.method === "POST" && intentMatch) {
      const r = autoExpire.downloadIntent(intentMatch[1]);
      if (r.notFound) {
        return sendJson(res, 410, { ok: false, deleted: true, error: "File dan data klip sudah dihapus otomatis." });
      }
      return sendJson(res, 200, { ok: true, ...autoExpire.info(jobs.get(intentMatch[1])) });
    }

    // Single job detail / delete
    const jobMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
    if (jobMatch) {
      const jobId = jobMatch[1];
      let job = jobs.get(jobId);
      // folder job sudah dipindah ke VPS: jangan pakai salinan memori yang filenya sudah hilang
      if (job && req.method === "GET" && !fs.existsSync(path.join(JOBS_DIR, jobId))) job = null;
      if (!job && req.method === "GET") {
        try {
          const remote = await fetch("https://klip.sabaksentral.com/hasil-klip/" + encodeURIComponent(jobId) + "/job.json");
          if (remote.ok) {
            const hostedJob = await remote.json();
            return sendJson(res, 200, { ok: true, job: hostedJob });
          }
        } catch {}
      }
      if (!job) return sendJson(res, 404, { ok: false, error: "Job tidak ditemukan." });
      if (req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          job: enrichJobClipsForResponse(job),
        });
      }
      if (req.method === "DELETE") {
        if (isSourceBusy(jobId)) return sendJson(res, 409, { ok: false, error: "Versi lengkap job ini masih diunggah. Coba hapus lagi setelah selesai." });
        fs.rmSync(path.join(JOBS_DIR, jobId), { recursive: true, force: true });
        jobs.delete(jobId);
        return sendJson(res, 200, { ok: true, deleted: jobId });
      }
    }

    // Stream / download rendered clip (with HTTP Range support)
    const clipMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/clips\/([^/]+)$/);
    if (req.method === "GET" && clipMatch) {
      const jobId = clipMatch[1];
      let decodedName;
      try {
        decodedName = decodeURIComponent(clipMatch[2]);
      } catch {
        return sendJson(res, 400, { ok: false, error: "Nama file klip tidak valid." });
      }
      const fileName = path.basename(decodedName);
      const filePath = path.join(JOBS_DIR, jobId, "clips", fileName);
      if (!fs.existsSync(filePath)) {
        const vps = "https://klip.sabaksentral.com/hasil-klip/" + encodeURIComponent(jobId) + "/" + encodeURIComponent(fileName) + (urlObj.searchParams.get("download") === "1" ? "?download=1" : "");
        try {
          const head = await fetch(vps, { method: "HEAD" });
          if (head.ok) {
            res.writeHead(302, { Location: vps, "Access-Control-Allow-Origin": "*" });
            return res.end();
          }
        } catch {}
        const job = jobs.get(jobId);
        if (!job) {
          return sendJson(res, 410, { ok: false, deleted: true, error: "File dan data klip sudah dihapus otomatis." });
        }
        const scheduledAway = (job.renderedClips || []).some((c) => c.fileName === fileName && c.removedAfterScheduleAt);
        if (scheduledAway || job.fileStatus === "expired" || Boolean(job.filesCleanedAt)) {
          return sendJson(res, 410, {
            ok: false,
            expired: true,
            error: "File sudah dibersihkan otomatis, riwayat tetap tersimpan.",
          });
        }
        return sendJson(res, 404, { ok: false, error: "File klip tidak ditemukan." });
      }

      const stat = fs.statSync(filePath);
      const total = stat.size;
      const isDownload = urlObj.searchParams.get("download") === "1";
      const ext = path.extname(fileName).toLowerCase();
      const contentType =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".png"
            ? "image/png"
            : ext === ".webp"
              ? "image/webp"
              : "video/mp4";
      const headers = {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
      };
      if (isDownload) {
        headers["Content-Disposition"] = `attachment; filename="${fileName}"`;
      }

      const range = req.headers.range;
      const isMedia = contentType === "video/mp4";
      const transfer = isMedia
        ? autoExpire.beginTransfer(jobId, { kind: isDownload && !range ? "clip" : "preview", file: fileName })
        : null;
      if (transfer) {
        res.on("finish", () => transfer.finish());
        res.on("close", () => {
          if (!res.writableFinished) transfer.abort();
        });
      }
      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        if (start >= total || end < start) {
          res.writeHead(416, { "Content-Range": `bytes */${total}` });
          return res.end();
        }
        res.writeHead(206, {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { ...headers, "Content-Length": total });
        fs.createReadStream(filePath).pipe(res);
      }
      return;
    }

    // Download all clips as ZIP
    const zipMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/zip$/);
    if (req.method === "GET" && zipMatch) {
      const jobId = zipMatch[1];
      const job = jobs.get(jobId);
      if (job && job.fileStatus === "expired") {
        return sendJson(res, 410, {
          ok: false,
          expired: true,
          error: "File sudah dibersihkan otomatis, riwayat tetap tersimpan.",
        });
      }
      const clipsDir = path.join(JOBS_DIR, jobId, "clips");
      if (!fs.existsSync(clipsDir)) {
        if (job && job.filesCleanedAt) {
          return sendJson(res, 410, {
            ok: false,
            expired: true,
            error: "File sudah dibersihkan otomatis, riwayat tetap tersimpan.",
          });
        }
        return sendJson(res, 404, { ok: false, error: "Belum ada klip." });
      }
      const mp4s = fs.readdirSync(clipsDir).filter((f) => f.endsWith(".mp4"));
      if (mp4s.length === 0) {
        if (job && (job.fileStatus === "expired" || job.filesCleanedAt)) {
          return sendJson(res, 410, {
            ok: false,
            expired: true,
            error: "File sudah dibersihkan otomatis, riwayat tetap tersimpan.",
          });
        }
        return sendJson(res, 404, { ok: false, error: "Belum ada klip MP4." });
      }

      const zipPath = path.join(JOBS_DIR, jobId, `urus-klip-${jobId}.zip`);
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

      await new Promise((resolve, reject) => {
        const ps = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Compress-Archive -Path '${clipsDir}\\*.mp4' -DestinationPath '${zipPath}' -Force`,
          ],
          { windowsHide: true }
        );
        ps.on("close", (code) => (code === 0 && fs.existsSync(zipPath) ? resolve() : reject(new Error("Gagal membuat ZIP"))));
        ps.on("error", reject);
      });

      const stat = fs.statSync(zipPath);
      const zipTransfer = autoExpire.beginTransfer(jobId, { kind: "zip" });
      res.on("finish", () => zipTransfer.finish());
      res.on("close", () => {
        if (!res.writableFinished) zipTransfer.abort();
      });
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": stat.size,
        "Content-Disposition": `attachment; filename="urus-klip-${jobId}.zip"`,
      });
      fs.createReadStream(zipPath).pipe(res);
      return;
    }

    // MCP endpoint (Streamable HTTP JSON-RPC 2.0). Wajib Bearer token.
    if (pathname === "/mcp" || pathname === "/api/mcp") {
      const expected = loadMcpToken({ envPath: MCP_ENV_PATH });
      if (!isMcpAuthorized(bearerToken(req.headers.authorization), expected)) {
        return sendJson(res, 401, { ok: false, error: "Tidak diizinkan." });
      }
      if (req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          name: "urus-klip",
          version: "1.0.0",
          protocol: "MCP Streamable HTTP (JSON-RPC 2.0)",
          tools: MCP_TOOLS.map((t) => t.name),
        });
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const resp = await handleMcpCall(body);
        if (!resp) {
          res.writeHead(202);
          res.end();
          return;
        }
        return sendJson(res, 200, resp);
      }
    }

    sendJson(res, 404, { ok: false, error: "Endpoint tidak ditemukan." });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[urus-klip-worker] Aktif di http://127.0.0.1:${PORT} (publik: ${PUBLIC_BASE})`);
  startAutomationLoop(); // hanya setelah port berhasil dipakai: proses kedua tidak ikut berjalan
  startChannelWatchLoop();
});
