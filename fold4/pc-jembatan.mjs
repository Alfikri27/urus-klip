import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import crypto from "node:crypto";

const ROOT = "C:\\kerja\\fold4-jembatan";
const UNDUH = path.join(ROOT, "unduh");
const HASIL = path.join(ROOT, "hasil");
const LOG = path.join(ROOT, "jembatan.log");
const TOKEN_PATH = path.join(ROOT, "token.txt");
const YTDLP = "C:\\kerja\\urus-klip\\bin\\yt-dlp.exe";
const COOKIES = "C:\\kerja\\urus-potong\\secrets\\youtube-cookies.txt";
const FIREFOX = "C:\\kerja\\firefox-yt-profile";
const PORT_API = 3892;
const UPSTREAM = { 3890: 13890, 3891: 13891 };

fs.mkdirSync(UNDUH, { recursive: true });
fs.mkdirSync(HASIL, { recursive: true });
if (!fs.existsSync(TOKEN_PATH)) fs.writeFileSync(TOKEN_PATH, crypto.randomBytes(24).toString("hex"), "utf8");
const TOKEN = fs.readFileSync(TOKEN_PATH, "utf8").trim();

function log(line) {
  const row = "[" + new Date().toISOString() + "] " + line;
  fs.appendFileSync(LOG, row + "\n");
}

function safeId(id) {
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
}
function safeName(name) {
  return /^[A-Za-z0-9._-]{1,180}$/.test(name) ? name : null;
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on("data", (c) => {
      n += c.length;
      if (n > limit) {
        reject(new Error("body terlalu besar"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function authorized(req) {
  const got = String(req.headers["x-fold4-bridge"] || "");
  if (!got || got.length !== TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(TOKEN));
}

function cookieArgs() {
  if (fs.existsSync(FIREFOX + "\\cookies.sqlite")) return ["--cookies-from-browser", "firefox:" + FIREFOX];
  if (fs.existsSync(COOKIES)) return ["--cookies", COOKIES];
  return [];
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString(); if (out.length > 2_000_000) out = out.slice(-500_000); });
    child.stderr.on("data", (d) => { err += d.toString(); if (err.length > 400_000) err = err.slice(-200_000); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message || e) }); });
  });
}

let chain = Promise.resolve();
function enqueue(fn) {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function downloadJob({ url, quality, jobId, kind }) {
  const dir = path.join(UNDUH, jobId);
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  log("UNDUH mulai job=" + jobId + " kind=" + kind + " quality=" + quality + " url=" + String(url).slice(0, 180));
  if (kind === "gdrive") {
    const py = "C:\\kerja\\urus-klip\\engine\\.venv\\Scripts\\python.exe";
    const out = path.join(dir, "source.mp4");
    const r = await run(py, ["-m", "gdown", "--fuzzy", "-O", out, url], 30 * 60_000);
    if (r.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size < 10000) {
      log("UNDUH gagal gdrive job=" + jobId + " code=" + r.code);
      throw new Error("Unduhan Google Drive di PC gagal.");
    }
  } else {
    const height = String(quality || "720").replace(/p$/i, "");
    const h = ["360", "480", "720", "1080"].includes(height) ? height : "720";
    const fmt = "bestvideo[height<=" + h + "][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=" + h + "][vcodec^=avc1]+bestaudio/bestvideo[height<=" + h + "]+bestaudio/best[height<=" + h + "]/best";
    const args = [
      "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist",
      "--concurrent-fragments", "8", "--newline", "--merge-output-format", "mp4", "--write-info-json",
      "-f", fmt, "-o", path.join(dir, "source.%(ext)s"),
      ...cookieArgs(),
      url,
    ];
    const r = await run(YTDLP, args, 40 * 60_000);
    const source = fs.readdirSync(dir).find((f) => f.startsWith("source.") && f.endsWith(".mp4"));
    if (r.code !== 0 || !source) {
      log("UNDUH gagal youtube job=" + jobId + " code=" + r.code + " tail=" + (r.err || r.out).slice(-240).replace(/\s+/g, " "));
      throw new Error("Unduhan YouTube di PC gagal.");
    }
    const info = fs.readdirSync(dir).find((f) => f.endsWith(".info.json"));
    if (info) fs.copyFileSync(path.join(dir, info), path.join(dir, "_yt_info.json"));
    const subs = path.join(dir, "subs");
    fs.mkdirSync(subs, { recursive: true });
    const subArgs = [
      "--js-runtimes", "node", "--remote-components", "ejs:github",
      "--skip-download", "--write-sub", "--write-auto-sub",
      "--sub-langs", "id,id-orig,en,en-orig",
      "--sub-format", "json3/vtt/srt",
      "--no-playlist", "--sleep-requests", "1", "--no-warnings",
      "-o", path.join(subs, "sub.%(ext)s"),
      ...cookieArgs(),
    ];
    if (fs.existsSync(path.join(dir, "_yt_info.json"))) subArgs.push("--load-info-json", path.join(dir, "_yt_info.json"));
    else subArgs.push(url);
    await run(YTDLP, subArgs, 180_000);
  }
  const files = [];
  const walk = (base, rel) => {
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      const abs = path.join(base, ent.name);
      const r = rel ? rel + "/" + ent.name : ent.name;
      if (ent.isDirectory()) walk(abs, r);
      else files.push({ name: r, size: fs.statSync(abs).size });
    }
  };
  walk(dir, "");
  const downloadMs = Date.now() - started;
  const source = files.find((f) => f.name === "source.mp4") || files.find((f) => f.name.startsWith("source."));
  log("UNDUH selesai job=" + jobId + " ms=" + downloadMs + " size=" + (source ? source.size : 0) + " files=" + files.length + " jalur=PC1");
  return { ok: true, jobId, downloadMs, size: source ? source.size : 0, files, jalur: "PC1" };
}

function serveFile(req, res, filePath, extra = {}) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const type = ext === ".json" ? "application/json" : ext === ".jpg" ? "image/jpeg" : "video/mp4";
  const range = req.headers.range;
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "X-Urus-Hasil": "pc1", ...extra };
  if (range) {
    const m = String(range).match(/bytes=(\d*)-(\d*)/);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
    if (start >= total || end < start) {
      res.writeHead(416, { "Content-Range": "bytes */" + total });
      return res.end();
    }
    res.writeHead(206, { ...headers, "Content-Range": "bytes " + start + "-" + end + "/" + total, "Content-Length": end - start + 1 });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": total });
    fs.createReadStream(filePath).pipe(res);
  }
}

function hasilFile(jobId, name) {
  const direct = path.join(HASIL, jobId, name);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  const nested = path.join(HASIL, jobId, "clips", name);
  if (fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested;
  return null;
}

function telegramMedia(jobId, clipId) {
  const metaPath = path.join(HASIL, jobId, "jobs.json");
  const alt = path.join(HASIL, "_telegram", "jobs.json");
  const p = fs.existsSync(metaPath) ? metaPath : alt;
  if (!fs.existsSync(p)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    const jobs = Array.isArray(data) ? data : data.jobs || [];
    const job = jobs.find((j) => j.id === jobId);
    const clip = job && (job.clips || []).find((c) => c.clipId === clipId);
    if (!clip || !clip.mediaName) return null;
    const media = path.join(HASIL, "_telegram", "media", clip.mediaName);
    if (fs.existsSync(media)) return media;
    const local = path.join(HASIL, jobId, clip.mediaName);
    if (fs.existsSync(local)) return local;
  } catch {}
  return null;
}

function proxy(req, res, port) {
  const upstream = UPSTREAM[port];
  const headers = { ...req.headers, host: "127.0.0.1:" + upstream };
  const p = http.request({ hostname: "127.0.0.1", port: upstream, path: req.url, method: req.method, headers }, (up) => {
    const h = { ...up.headers };
    if (!h["x-urus-hasil"]) h["x-urus-hasil"] = "fold4";
    res.writeHead(up.statusCode || 502, h);
    up.pipe(res);
  });
  p.on("error", () => {
    if (!res.headersSent) sendJson(res, 502, { ok: false, error: "Fold 4 tidak terhubung." });
    else res.end();
  });
  req.pipe(p);
}

function localHasil(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  let m = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/clips\/([^/]+)$/);
  if (m) {
    const f = hasilFile(m[1], decodeURIComponent(m[2]));
    if (f) return f;
  }
  m = pathname.match(/^\/api\/jobs\/([A-Za-z0-9_-]+)\/parts\/([^/]+)$/);
  if (m) {
    const f = hasilFile(m[1], decodeURIComponent(m[2]));
    if (f) return f;
  }
  m = pathname.match(/^\/api\/integration\/telegram-clip\/jobs\/(tg-[a-f0-9]{12})\/clips\/([A-Za-z0-9_-]{1,60})\/file$/);
  if (m) {
    const f = telegramMedia(m[1], m[2]);
    if (f) return f;
  }
  m = pathname.match(/^\/media\/telegram\/([a-f0-9]{32}\.mp4)$/);
  if (m) {
    const f = path.join(HASIL, "_telegram", "media", m[1]);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

async function handleApi(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "fold4-pc-jembatan", unduh: "PC1" });
  }
  if (!authorized(req)) return sendJson(res, 401, { ok: false, error: "tidak diizinkan" });

  if (req.method === "POST" && url.pathname === "/download") {
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    const jobId = safeId(String(body.jobId || ""));
    const link = String(body.url || "");
    if (!jobId || !/^https?:\/\//i.test(link)) return sendJson(res, 400, { ok: false, error: "jobId atau url tidak valid" });
    try {
      const result = await enqueue(() => downloadJob({ url: link, quality: body.quality || "720p", jobId, kind: body.kind === "gdrive" ? "gdrive" : "youtube" }));
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || String(err) });
    }
  }

  let m = url.pathname.match(/^\/unduh\/([A-Za-z0-9_-]+)\/manifest$/);
  if (req.method === "GET" && m) {
    const dir = path.join(UNDUH, m[1]);
    if (!fs.existsSync(dir)) return sendJson(res, 404, { ok: false, error: "tidak ada" });
    const files = [];
    const walk = (base, rel) => {
      for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
        const abs = path.join(base, ent.name);
        const r = rel ? rel + "/" + ent.name : ent.name;
        if (ent.isDirectory()) walk(abs, r);
        else files.push({ name: r, size: fs.statSync(abs).size });
      }
    };
    walk(dir, "");
    return sendJson(res, 200, { ok: true, files });
  }
  m = url.pathname.match(/^\/unduh\/([A-Za-z0-9_-]+)\/berkas\/(.+)$/);
  if (req.method === "GET" && m) {
    const rel = decodeURIComponent(m[2]).replace(/\\/g, "/");
    if (rel.includes("..") || rel.startsWith("/")) return sendJson(res, 400, { ok: false, error: "nama tidak valid" });
    const file = path.join(UNDUH, m[1], rel);
    if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: "tidak ada" });
    const t0 = Date.now();
    serveFile(req, res, file);
    res.on("finish", () => log("TRANSFER USB job=" + m[1] + " file=" + rel + " size=" + fs.statSync(file).size + " ms=" + (Date.now() - t0)));
    return;
  }

  m = url.pathname.match(/^\/unduh\/([A-Za-z0-9_-]+)\/selesai$/);
  if (req.method === "POST" && m) {
    const dir = path.join(UNDUH, m[1]);
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    const expect = Array.isArray(body.files) ? body.files : [];
    if (!fs.existsSync(dir)) return sendJson(res, 200, { ok: true, deleted: false, reason: "sudah kosong" });
    for (const item of expect) {
      const rel = String(item.name || "").replace(/\\/g, "/");
      if (!rel || rel.includes("..")) return sendJson(res, 400, { ok: false, error: "nama tidak valid" });
      const fp = path.join(dir, rel);
      if (!fs.existsSync(fp) || fs.statSync(fp).size !== Number(item.size)) {
        log("HAPUS unduhan ditunda job=" + m[1] + " file=" + rel + " ukuran tidak cocok");
        return sendJson(res, 409, { ok: false, error: "ukuran tidak cocok" });
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    log("HAPUS unduhan PC job=" + m[1] + " setelah ukuran cocok");
    return sendJson(res, 200, { ok: true, deleted: true });
  }

  m = url.pathname.match(/^\/hasil\/([A-Za-z0-9_-]+)\/([^/]+)$/);
  if (req.method === "PUT" && m) {
    const name = safeName(decodeURIComponent(m[2]));
    if (!name) return sendJson(res, 400, { ok: false, error: "nama tidak valid" });
    const dir = path.join(HASIL, m[1]);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, name);
    const tmp = dest + ".part";
    const t0 = Date.now();
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      req.pipe(ws);
      ws.on("finish", resolve);
      ws.on("error", reject);
      req.on("error", reject);
    });
    fs.renameSync(tmp, dest);
    const size = fs.statSync(dest).size;
    const origin = String(req.headers["x-urus-asal"] || "");
    log("HASIL USB job=" + m[1] + " file=" + name + " size=" + size + " asal=" + origin + " ms=" + (Date.now() - t0));
    return sendJson(res, 200, { ok: true, size, ms: Date.now() - t0 });
  }
  return sendJson(res, 404, { ok: false, error: "tidak ada" });
}

http.createServer((req, res) => {
  handleApi(req, res).catch((err) => {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: "gagal" });
    log("API error " + (err && err.message ? err.message : "unknown"));
  });
}).listen(PORT_API, "127.0.0.1", () => log("API unduh/hasil aktif di 127.0.0.1:" + PORT_API));

// Hasil tidak disajikan dari PC. Tunnel publik langsung ke Fold 4.
