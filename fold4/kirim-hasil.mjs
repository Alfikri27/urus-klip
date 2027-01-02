import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const HOME = process.env.HOME || "/data/data/com.termux/files/home";
const BASE = process.env.URUS_PC_UNDUH || "http://127.0.0.1:3892";
const TOKEN_FILE = process.env.URUS_PC_UNDUH_TOKEN_FILE || path.join(HOME, "srv", "fold4-jembatan.token");
const LOG = path.join(HOME, "srv", "logs", "kirim-hasil.log");
const STATE = path.join(HOME, "srv", "kirim-hasil-state.json");

function log(line) {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, "[" + new Date().toISOString() + "] " + line + "\n");
}
function token() {
  try { return fs.readFileSync(TOKEN_FILE, "utf8").trim(); } catch { return ""; }
}
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; }
}
function saveState(s) { fs.writeFileSync(STATE, JSON.stringify(s)); }

function put(jobId, name, file, asal) {
  return new Promise((resolve, reject) => {
    const st = fs.statSync(file);
    const u = new URL("/hasil/" + encodeURIComponent(jobId) + "/" + encodeURIComponent(name), BASE);
    const req = http.request(u, {
      method: "PUT",
      headers: {
        "x-fold4-bridge": token(),
        "x-urus-asal": asal,
        "content-type": "application/octet-stream",
        "content-length": st.size,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (res.statusCode !== 200) reject(new Error("HTTP " + res.statusCode));
        else resolve(st.size);
      });
    });
    req.on("error", reject);
    fs.createReadStream(file).pipe(req);
  });
}

function originOf(job, id) {
  if (job && (job.source === "telegram" || job.source === "web")) return job.source;
  if (String(id).startsWith("tg-")) return "telegram";
  if (job && (job.automation === true || job.externalCaptions === true)) return "telegram";
  return "web";
}

function markSource(file, job, asal) {
  if (!job || job.source === asal) return;
  job.source = asal;
  try { fs.writeFileSync(file, JSON.stringify(job, null, 2)); } catch {}
}

async function uploadOne(state, key, jobId, name, file, asal) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return;
  const sig = key + ":" + fs.statSync(file).size + ":" + fs.statSync(file).mtimeMs;
  if (state[key] === sig) return;
  const t0 = Date.now();
  const size = await put(jobId, name, file, asal);
  state[key] = sig;
  log("KIRIM hasil job=" + jobId + " file=" + name + " size=" + size + " asal=" + asal + " ms=" + (Date.now() - t0));
}

async function scanKlip(state) {
  const root = path.join(HOME, "srv", "urus-klip", "worker", "jobs");
  if (!fs.existsSync(root)) return;
  for (const id of fs.readdirSync(root)) {
    const jf = path.join(root, id, "job.json");
    if (!fs.existsSync(jf)) continue;
    let job;
    try { job = JSON.parse(fs.readFileSync(jf, "utf8")); } catch { continue; }
    if (job.status !== "done") continue;
    const asal = originOf(job, id);
    markSource(jf, job, asal);
    const clips = path.join(root, id, "clips");
    if (fs.existsSync(clips)) {
      for (const name of fs.readdirSync(clips)) {
        if (!/\.(mp4|jpg|jpeg|png)$/i.test(name)) continue;
        await uploadOne(state, "klip:" + id + ":" + name, id, name, path.join(clips, name), asal);
      }
    }
    await uploadOne(state, "klipjson:" + id, id, "job.json", jf, asal);
  }
}

async function scanPotong(state) {
  const root = path.join(HOME, "srv", "urus-potong", "worker", "jobs");
  if (!fs.existsSync(root)) return;
  for (const id of fs.readdirSync(root)) {
    const jf = path.join(root, id, "job.json");
    if (!fs.existsSync(jf)) continue;
    let job;
    try { job = JSON.parse(fs.readFileSync(jf, "utf8")); } catch { continue; }
    if (job.status !== "done") continue;
    const asal = originOf(job, id);
    markSource(jf, job, asal);
    for (const name of fs.readdirSync(path.join(root, id))) {
      if (!/^part-\d+\.mp4$/.test(name) && name !== "job.json") continue;
      await uploadOne(state, "potong:" + id + ":" + name, id, name, path.join(root, id, name), asal);
    }
  }
}

async function scanTelegram(state) {
  const dir = path.join(HOME, "srv", "urus-klip", "worker", "telegram-clip");
  const jf = path.join(dir, "jobs.json");
  if (!fs.existsSync(jf)) return;
  let data;
  try { data = JSON.parse(fs.readFileSync(jf, "utf8")); } catch { return; }
  const jobs = Array.isArray(data) ? data : data.jobs || [];
  let changed = false;
  for (const job of jobs) {
    if (!job || !String(job.id || "").startsWith("tg-")) continue;
    if (!["done", "ready", "posted"].includes(job.status) && !(job.clips || []).some((c) => c.mediaName)) continue;
    if (job.source !== "telegram") { job.source = "telegram"; changed = true; }
    for (const clip of job.clips || []) {
      if (!clip.mediaName) continue;
      const media = path.join(dir, "media", clip.mediaName);
      await uploadOne(state, "tg:" + job.id + ":" + clip.mediaName, "_telegram", clip.mediaName, media, "telegram");
      await uploadOne(state, "tgjobmedia:" + job.id + ":" + clip.mediaName, job.id, clip.mediaName, media, "telegram");
    }
    await uploadOne(state, "tgjson:" + job.id, "_telegram", "jobs.json", jf, "telegram");
    await uploadOne(state, "tgjson2:" + job.id, job.id, "jobs.json", jf, "telegram");
  }
  if (changed) {
    try { fs.writeFileSync(jf, JSON.stringify(data, null, 2)); } catch {}
  }
}

async function tick() {
  const state = loadState();
  try { await scanKlip(state); } catch (e) { log("scan klip gagal: " + e.message); }
  try { await scanPotong(state); } catch (e) { log("scan potong gagal: " + e.message); }
  try { await scanTelegram(state); } catch (e) { log("scan telegram gagal: " + e.message); }
  saveState(state);
}

log("kirim-hasil aktif");
setInterval(() => { tick().catch((e) => log("tick gagal: " + e.message)); }, 4000);
tick().catch((e) => log("tick gagal: " + e.message));
