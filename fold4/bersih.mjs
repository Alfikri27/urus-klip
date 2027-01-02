import fs from "node:fs";
import path from "node:path";

const HOME = process.env.HOME || "/data/data/com.termux/files/home";
const LOG = path.join(HOME, "srv", "logs", "bersih.log");
const DAY = 24 * 60 * 60 * 1000;

function log(line) {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, "[" + new Date().toISOString() + "] " + line + "\n");
}

function ageMs(file) {
  try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return 0; }
}

function rm(p, why) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
    log("HAPUS " + p + " (" + why + ")");
  } catch (e) {
    log("GAGAL hapus " + p + ": " + e.message);
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function originOf(job, id) {
  if (job && (job.source === "telegram" || job.source === "web")) return job.source;
  if (String(id).startsWith("tg-")) return "telegram";
  if (job && (job.automation === true || job.externalCaptions === true)) return "telegram";
  return "web";
}

function telegramConfirmed(job) {
  if (!job) return false;
  if (job.message_id || job.messageId) return true;
  const clips = job.clips || [];
  if (!clips.length) return false;
  return clips.every((c) => c.message_id || c.messageId || (c.results && Object.values(c.results).some((r) => r && (r.message_id || r.messageId))));
}

function scanKlip() {
  const root = path.join(HOME, "srv", "urus-klip", "worker", "jobs");
  if (!fs.existsSync(root)) return;
  for (const id of fs.readdirSync(root)) {
    const dir = path.join(root, id);
    const jf = path.join(dir, "job.json");
    const job = readJson(jf);
    if (!job) continue;
    const asal = originOf(job, id);
    if (job.source !== asal) {
      job.source = asal;
      try { fs.writeFileSync(jf, JSON.stringify(job, null, 2)); } catch {}
    }
    if (job.status === "done") {
      for (const name of ["source.mp4", "source_gdrive.mp4"]) {
        const src = path.join(dir, name);
        if (fs.existsSync(src)) rm(src, "sumber setelah render selesai job=" + id);
      }
    }
    const old = ageMs(jf) > DAY || (Date.now() - Date.parse(job.createdAt || 0) > DAY);
    if (asal === "telegram" && job.status === "done" && telegramConfirmed(job)) {
      rm(dir, "job telegram terkirim message_id job=" + id);
    } else if (old && job.status !== "analyzing" && job.status !== "rendering") {
      rm(dir, "batas 24 jam job=" + id + " asal=" + asal);
    }
  }
}

function scanPotong() {
  const root = path.join(HOME, "srv", "urus-potong", "worker", "jobs");
  if (!fs.existsSync(root)) return;
  for (const id of fs.readdirSync(root)) {
    const dir = path.join(root, id);
    const jf = path.join(dir, "job.json");
    const job = readJson(jf);
    if (!job) continue;
    const asal = originOf(job, id);
    if (job.source !== asal) {
      job.source = asal;
      try { fs.writeFileSync(jf, JSON.stringify(job, null, 2)); } catch {}
    }
    if (job.status === "done") {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith("source.")) rm(path.join(dir, name), "sumber potong setelah selesai job=" + id);
      }
    }
    const created = Date.parse(job.createdAt || 0) || fs.statSync(dir).mtimeMs;
    if (Date.now() - created > DAY && job.status !== "processing" && job.status !== "queued") {
      rm(dir, "batas 24 jam potong job=" + id);
    }
  }
}

function tick() {
  try { scanKlip(); } catch (e) { log("scan klip gagal: " + e.message); }
  try { scanPotong(); } catch (e) { log("scan potong gagal: " + e.message); }
}

log("bersih aktif");
setInterval(tick, 15000);
tick();
