import fs from "node:fs";
import path from "node:path";

const HOME = process.env.HOME || "/data/data/com.termux/files/home";
const JOBS = path.join(HOME, "srv", "urus-klip", "worker", "jobs");
const LOG = path.join(HOME, "srv", "logs", "unggah-web.log");
const TOKEN_FILE = path.join(HOME, "srv", "hasil-vps.token");
const BASE = "https://klip.sabaksentral.com/hasil-klip";
const DAY = 24 * 60 * 60 * 1000;

function log(line) {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, "[" + new Date().toISOString() + "] " + line + "\n");
}

function token() {
  try { return fs.readFileSync(TOKEN_FILE, "utf8").trim(); } catch { return ""; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function isWeb(job, id) {
  if (!job) return false;
  if (job.source === "telegram" || String(id).startsWith("tg-") || job.automation === true) return false;
  return true;
}

function clipFiles(dir, job) {
  const clipsDir = path.join(dir, "clips");
  const names = new Set();
  for (const c of job.renderedClips || []) {
    if (c && c.fileName) names.add(path.basename(String(c.fileName)));
    if (c && c.thumbnailFileName) names.add(path.basename(String(c.thumbnailFileName)));
  }
  if (fs.existsSync(clipsDir)) {
    for (const name of fs.readdirSync(clipsDir)) {
      if (/\.mp4$/i.test(name) || /_thumb\.jpg$/i.test(name)) names.add(name);
    }
  }
  return [...names].filter((n) => fs.existsSync(path.join(clipsDir, n))).map((n) => ({ name: n, file: path.join(clipsDir, n), size: fs.statSync(path.join(clipsDir, n)).size }));
}

function publicJob(job, id) {
  const clips = (job.renderedClips || []).map((c) => {
    const file = c && c.fileName ? path.basename(String(c.fileName)) : "";
    const thumb = c && c.thumbnailFileName ? path.basename(String(c.thumbnailFileName)) : "";
    return {
      ...c,
      fileAvailable: true,
      streamUrl: BASE + "/" + id + "/" + encodeURIComponent(file),
      downloadUrl: BASE + "/" + id + "/" + encodeURIComponent(file) + "?download=1",
      ...(thumb ? { thumbnailUrl: BASE + "/" + id + "/" + encodeURIComponent(thumb) } : {}),
    };
  });
  return {
    ...job,
    sourcePath: undefined,
    webHosted: true,
    fileStatus: "active",
    renderedClips: clips,
    zipUrl: null,
  };
}

async function putFile(id, name, file) {
  const buf = fs.readFileSync(file);
  const res = await fetch(BASE + "/unggah/" + encodeURIComponent(id) + "/" + encodeURIComponent(name), {
    method: "PUT",
    headers: { authorization: "Bearer " + token(), "content-type": "application/octet-stream" },
    body: buf,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error("unggah gagal " + name + " status=" + res.status);
  return data.size;
}

async function verify(id, name, size) {
  const res = await fetch(BASE + "/" + encodeURIComponent(id) + "/" + encodeURIComponent(name));
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.length !== size) throw new Error("verifikasi gagal " + name + " status=" + res.status + " remote=" + buf.length + " lokal=" + size);
  const dl = await fetch(BASE + "/" + encodeURIComponent(id) + "/" + encodeURIComponent(name) + "?download=1");
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  if (!dl.ok || dlBuf.length !== size) throw new Error("unduh gagal " + name + " status=" + dl.status + " remote=" + dlBuf.length);
  return true;
}

async function handle(id) {
  const dir = path.join(JOBS, id);
  const job = readJson(path.join(dir, "job.json"));
  if (!job || !isWeb(job, id) || job.status !== "done") return;
  const created = Date.parse(job.createdAt || 0) || fs.statSync(dir).mtimeMs;
  const files = clipFiles(dir, job);
  const mp4 = files.filter((f) => /\.mp4$/i.test(f.name));
  if (!mp4.length) {
    if (Date.now() - created > DAY) {
      fs.rmSync(dir, { recursive: true, force: true });
      log("HAPUS job web tanpa klip lewat 24 jam job=" + id);
    }
    return;
  }
  if (!token()) {
    log("TUNDA job=" + id + " token VPS belum ada");
    return;
  }
  const t0 = Date.now();
  try {
    for (const f of files) {
      const remoteSize = await putFile(id, f.name, f.file);
      if (Number(remoteSize) !== f.size) throw new Error("ukuran unggah tidak cocok " + f.name);
      await verify(id, f.name, f.size);
    }
    const hosted = publicJob(job, id);
    const tmp = path.join(dir, "job-vps.json");
    fs.writeFileSync(tmp, JSON.stringify(hosted, null, 2));
    const jsonSize = fs.statSync(tmp).size;
    const remoteJson = await putFile(id, "job.json", tmp);
    if (Number(remoteJson) !== jsonSize) throw new Error("ukuran job.json tidak cocok");
    await verify(id, "job.json", jsonSize);
    fs.writeFileSync(path.join(dir, "web-vps.json"), JSON.stringify({ ok: true, at: new Date().toISOString(), files: files.map((f) => ({ name: f.name, size: f.size })) }));
    log("UNGGAH OK job=" + id + " files=" + files.length + " ms=" + (Date.now() - t0) + " contoh=" + BASE + "/" + id + "/" + mp4[0].name);
    fs.rmSync(dir, { recursive: true, force: true });
    log("HAPUS folder job web setelah unggahan terverifikasi job=" + id);
  } catch (e) {
    log("GAGAL unggah job=" + id + " " + e.message + " disimpan sementara");
    if (Date.now() - created > DAY) {
      fs.rmSync(dir, { recursive: true, force: true });
      log("HAPUS job web gagal unggah lewat 24 jam job=" + id);
    }
  }
}

async function tick() {
  if (!fs.existsSync(JOBS)) return;
  for (const id of fs.readdirSync(JOBS)) {
    try { await handle(id); } catch (e) { log("scan gagal job=" + id + " " + e.message); }
  }
}

log("unggah-web aktif");
setInterval(() => { tick().catch((e) => log("tick " + e.message)); }, 8000);
tick().catch((e) => log("tick " + e.message));
