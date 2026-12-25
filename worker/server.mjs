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
 *   GET    /api/jobs
 *   POST   /api/jobs/bulk-delete
 *   GET    /api/jobs/:id
 *   GET    /api/jobs/:id/clips/:file  (Range streaming + ?download=1)
 *   GET    /api/jobs/:id/zip
 *   DELETE /api/jobs/:id
 *   POST   /mcp  &  GET /mcp    (Streamable HTTP JSON-RPC 2.0 MCP)
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const PORT = Number(process.env.URUS_KLIP_PORT || 3891);
const PUBLIC_BASE = process.env.URUS_KLIP_PUBLIC_BASE || "https://klip-api.sabaksentral.com";
const ROOT_DIR = "C:\\kerja\\urus-klip";
const PYTHON_EXE = path.join(ROOT_DIR, "engine", ".venv", "Scripts", "python.exe");
const CLIPPER_PY = path.join(ROOT_DIR, "engine", "clipper.py");
const JOBS_DIR = path.join(ROOT_DIR, "worker", "jobs");
const COOKIES_PATH = "C:\\kerja\\urus-potong\\secrets\\youtube-cookies.txt";
const GEMINI_ENV_PATH = path.join(ROOT_DIR, "secrets", "gemini.env");
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const ALLOWED_GEMINI_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
]);
const MAX_JOB_AGE_MS = 24 * 60 * 60 * 1000;

fs.mkdirSync(JOBS_DIR, { recursive: true });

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

function cleanupOldJobs() {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    const t = Date.parse(job.updatedAt || job.createdAt || 0);
    if (t && now - t > MAX_JOB_AGE_MS) {
      try {
        fs.rmSync(path.join(JOBS_DIR, id), { recursive: true, force: true });
        jobs.delete(id);
      } catch {
        // ignore
      }
    }
  }
}

loadExistingJobs();
setInterval(cleanupOldJobs, 60 * 60 * 1000).unref();

// --- Gemini AI Secret Storage Helpers (NEVER return or log raw GEMINI_API_KEY) ---
function parseOptionalBool(val) {
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val === "boolean") return val;
  const s = String(val).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return undefined;
}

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
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id");
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, Mcp-Session-Id");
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

function runPythonClipper(subcmd, cfgObj, onLog, onProgress, extraEnv = null, secretToScrub = "") {
  return new Promise((resolve, reject) => {
    const cfgPath = path.join(cfgObj.jobDir, `${subcmd}-${Date.now()}.json`);
    fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), "utf-8");

    const childEnv = extraEnv ? { ...process.env, ...extraEnv } : process.env;
    const child = spawn(PYTHON_EXE, [CLIPPER_PY, subcmd, "--config", cfgPath], {
      cwd: path.join(ROOT_DIR, "engine"),
      env: childEnv,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf-8");
    });
    let errBuf = "";
    const handleErrLine = (line) => {
      const t = scrubSecretText(line.trim(), secretToScrub);
      if (!t) return;
      const pm = t.match(/^PROGRESS\|(\d+(?:\.\d+)?)\|(.*)$/);
      if (pm) {
        if (onProgress) onProgress(Number(pm[1]), pm[2].trim());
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
    child.on("error", (err) => reject(new Error(scrubSecretText(err.message || String(err), secretToScrub))));
    child.on("close", (code) => {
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
  let titleFormat = typeof c.titleFormat === "string" && VALID_TITLE_FORMATS.has(c.titleFormat)
    ? c.titleFormat
    : rawShow
      ? "bottom_white_card"
      : "none";
  if (rawShow === false && !c.titleFormat) {
    titleFormat = "none";
  }
  const titleSize = typeof c.titleSize === "string" && VALID_TITLE_SIZES.has(c.titleSize)
    ? c.titleSize
    : "medium";
  const showTitle = titleFormat !== "none";
  const defaultAccent = titleFormat === "top_quote" ? "#FFD600" : "#C81E1E";
  return {
    ...c,
    showTitle,
    showTitleOverlay: showTitle,
    titleFormat,
    titleSize,
    titleBgColor: c.titleBgColor || "#FFFFFF",
    titleTextColor: c.titleTextColor || "#111111",
    titleAccentColor: c.titleAccentColor || defaultAccent,
    customTitle: typeof c.customTitle === "string" ? c.customTitle : "",
    frameEnabled: c.frameEnabled !== undefined && c.frameEnabled !== null ? Boolean(c.frameEnabled) : true,
    frameColor: c.frameColor || "#047857",
  };
}

function formatClipUrls(jobId, clips) {
  return (clips || []).map((c) => ({
    ...c,
    streamUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.fileName)}`,
    downloadUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.fileName)}?download=1`,
    ...(c.thumbnailFileName
      ? { thumbnailUrl: `${PUBLIC_BASE}/api/jobs/${jobId}/clips/${encodeURIComponent(c.thumbnailFileName)}` }
      : {}),
  }));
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
    sourceUrl: params.url || "",
    focusTopics: params.focusTopics || "",
    targetDuration: Number(params.targetDuration || 60),
    downloadQuality: params.downloadQuality || "720p",
    analysisSource: undefined,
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
    },
    (line) => {
      job.stage = line.replace(/^\[urus-klip\]\s*/, "");
      job.logs.push(job.stage);
      if (job.logs.length > 40) job.logs.shift();
      saveJob(job);
    },
    (pct, stage) => applyProgress(job, pct, stage),
    aiChildEnv,
    aiCfg.apiKey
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

async function startRenderJob(jobId, clips, deleteSourceAfter = false, waitSync = false) {
  const job = jobs.get(jobId);
  if (!job) throw new Error(`Job tidak ditemukan: ${jobId}`);
  if (!job.sourcePath || !fs.existsSync(job.sourcePath)) {
    throw new Error("File video sumber sudah tidak ada (kemungkinan sudah dibersihkan). Analisis ulang video.");
  }
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new Error("Daftar klip yang akan dirender kosong.");
  }

  job.status = "rendering";
  job.progress = 0;
  job.stage = `Merender ${clips.length} klip...`;
  job.error = null;
  saveJob(job);

  const normalizedClips = clips.map(normalizeRenderClip);

  const work = runPythonClipper(
    "render",
    {
      jobDir: path.join(JOBS_DIR, jobId),
      sourcePath: job.sourcePath,
      clips: normalizedClips,
      deleteSourceAfter: Boolean(deleteSourceAfter),
    },
    (line) => {
      job.stage = line.replace(/^\[urus-klip\]\s*/, "");
      job.logs.push(job.stage);
      if (job.logs.length > 60) job.logs.shift();
      saveJob(job);
    },
    (pct, stage) => applyProgress(job, pct, stage)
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
      job.status = "done";
      job.progress = 100;
      job.stage = `Selesai merender ${newClips.length} klip!`;
      saveJob(job);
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
        const clips = wanted.map((cid) => {
          const h = (job.highlights || []).find((x) => x.id === cid) || job.highlights?.[0];
          return {
            id: h ? h.id : cid,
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
        const wait = args.wait !== false;
        const res = await startRenderJob(args.jobId, clips, Boolean(args.deleteSourceAfter), wait);
        out = {
          jobId: res.job.id,
          status: res.job.status,
          renderedClips: res.job.renderedClips,
        };
      } else if (toolName === "urus_klip_status") {
        const job = jobs.get(args.jobId);
        if (!job) throw new Error(`Job ${args.jobId} tidak ditemukan`);
        out = {
          id: job.id,
          status: job.status,
          stage: job.stage,
          analysisSource: job.analysisSource || job.meta?.analysisSource,
          error: job.error,
          meta: job.meta,
          highlightsCount: (job.highlights || []).length,
          highlights: (job.highlights || []).map((h) => ({
            id: h.id, title: h.title, score: h.score, startSec: h.startSec, endSec: h.endSec, reason: h.reason,
          })),
          renderedClips: job.renderedClips,
          zipUrl: (job.renderedClips || []).length > 0 ? `${PUBLIC_BASE}/api/jobs/${job.id}/zip` : null,
        };
      } else if (toolName === "urus_klip_list") {
        out = Array.from(jobs.values())
          .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
          .slice(0, 20)
          .map((j) => ({
            id: j.id,
            status: j.status,
            sourceType: j.sourceType,
            title: j.meta?.title || j.sourceUrl || j.id,
            highlightsCount: (j.highlights || []).length,
            renderedCount: (j.renderedClips || []).length,
            createdAt: j.createdAt,
          }));
      } else if (toolName === "urus_klip_delete") {
        const job = jobs.get(args.jobId);
        if (!job) throw new Error(`Job ${args.jobId} tidak ditemukan`);
        fs.rmSync(path.join(JOBS_DIR, args.jobId), { recursive: true, force: true });
        jobs.delete(args.jobId);
        out = { ok: true, deleted: args.jobId };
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

  try {
    // Health (GET /health & alias GET /api/health)
    if (req.method === "GET" && (pathname === "/health" || pathname === "/api/health")) {
      const ai = getAiSettingsStatus();
      return sendJson(res, 200, {
        ok: true,
        service: "urus-klip-worker",
        version: "1.0.0",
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

    // Render clips
    if (req.method === "POST" && pathname === "/api/render") {
      const waitSync = urlObj.searchParams.get("wait") === "1";
      const body = await readJsonBody(req);
      if (!body.jobId) return sendJson(res, 400, { ok: false, error: "jobId wajib diisi." });
      const resData = await startRenderJob(
        body.jobId,
        body.clips || [],
        Boolean(body.deleteSourceAfter),
        waitSync
      );
      return sendJson(res, 200, { ok: true, jobId: resData.job.id, status: resData.job.status, job: resData.job });
    }

    // List jobs
    if (req.method === "GET" && pathname === "/api/jobs") {
      const list = Array.from(jobs.values())
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((j) => ({
          id: j.id,
          status: j.status,
          stage: j.stage,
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
      return sendJson(res, 200, { ok: true, jobs: list });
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
        if (job.status === "analyzing" || job.status === "rendering") {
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

    // Single job detail / delete
    const jobMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
    if (jobMatch) {
      const jobId = jobMatch[1];
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { ok: false, error: "Job tidak ditemukan." });
      if (req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          job: {
            ...job,
            sourcePath: undefined,
            zipUrl: (job.renderedClips || []).length > 0 ? `${PUBLIC_BASE}/api/jobs/${job.id}/zip` : null,
          },
        });
      }
      if (req.method === "DELETE") {
        fs.rmSync(path.join(JOBS_DIR, jobId), { recursive: true, force: true });
        jobs.delete(jobId);
        return sendJson(res, 200, { ok: true, deleted: jobId });
      }
    }

    // Stream / download rendered clip (with HTTP Range support)
    const clipMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/clips\/([^/]+)$/);
    if (req.method === "GET" && clipMatch) {
      const jobId = clipMatch[1];
      const fileName = path.basename(decodeURIComponent(clipMatch[2]));
      const filePath = path.join(JOBS_DIR, jobId, "clips", fileName);
      if (!fs.existsSync(filePath)) return sendJson(res, 404, { ok: false, error: "File klip tidak ditemukan." });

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
      const clipsDir = path.join(JOBS_DIR, jobId, "clips");
      if (!fs.existsSync(clipsDir)) return sendJson(res, 404, { ok: false, error: "Belum ada klip." });
      const mp4s = fs.readdirSync(clipsDir).filter((f) => f.endsWith(".mp4"));
      if (mp4s.length === 0) return sendJson(res, 404, { ok: false, error: "Belum ada klip MP4." });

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
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": stat.size,
        "Content-Disposition": `attachment; filename="urus-klip-${jobId}.zip"`,
      });
      fs.createReadStream(zipPath).pipe(res);
      return;
    }

    // MCP endpoint (Streamable HTTP JSON-RPC 2.0)
    if (pathname === "/mcp") {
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
});
