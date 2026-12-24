#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PYTHON = "C:\\kerja\\urus-klip\\engine\\.venv\\Scripts\\python.exe";
const CLIPPER = "C:\\kerja\\urus-klip\\engine\\clipper.py";
const OUT_ROOT = "C:\\kerja\\urus-klip\\hasil";

function parseArgs(argv) {
  const out = {
    url: "",
    sumber: "youtube",
    file: "",
    topik: "",
    durasi: 60,
    ratio: "9:16",
    kualitas: "720p",
    fokus: "auto",
    subtitle: "kasual",
    jumlah: 3,
    simpanSumber: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--url") out.url = argv[++i] || "";
    else if (k === "--sumber") out.sumber = argv[++i] || "youtube";
    else if (k === "--file") out.file = argv[++i] || "";
    else if (k === "--topik") out.topik = argv[++i] || "";
    else if (k === "--durasi") out.durasi = Number(argv[++i] || 60);
    else if (k === "--ratio") out.ratio = argv[++i] || "9:16";
    else if (k === "--kualitas") out.kualitas = argv[++i] || "720p";
    else if (k === "--fokus") out.fokus = argv[++i] || "auto";
    else if (k === "--subtitle") out.subtitle = argv[++i] || "kasual";
    else if (k === "--jumlah") out.jumlah = Number(argv[++i] || 3);
    else if (k === "--simpan-sumber") out.simpanSumber = true;
    else if (k === "--json") out.json = true;
  }
  return out;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.url && !opts.file) {
  console.error("Wajib isi --url <link YouTube/Drive> atau --file <path video lokal>");
  process.exit(1);
}
if (opts.file) opts.sumber = "upload";
else if (opts.url.includes("drive.google.com")) opts.sumber = "gdrive";

const jobId = "cli-" + crypto.randomBytes(4).toString("hex");
const jobDir = path.join(OUT_ROOT, jobId);
fs.mkdirSync(jobDir, { recursive: true });

const anCfgPath = path.join(jobDir, "analyze-cfg.json");
fs.writeFileSync(
  anCfgPath,
  JSON.stringify({
    jobDir,
    sourceType: opts.sumber,
    url: opts.url,
    filePath: opts.file,
    downloadQuality: opts.kualitas,
    focusTopics: opts.topik,
    targetDuration: opts.durasi,
    maxHighlights: Math.max(1, opts.jumlah),
  })
);

const anRun = spawnSync(PYTHON, [CLIPPER, "analyze", "--config", anCfgPath], { encoding: "utf-8", maxBuffer: 50 * 1024 * 1024 });
if (anRun.status !== 0) {
  console.error(anRun.stderr || anRun.stdout);
  process.exit(anRun.status || 1);
}
const anRes = JSON.parse(anRun.stdout.trim().split("\n").pop());
if (!anRes.ok) {
  console.error(anRes.error);
  process.exit(1);
}

const clipsToRender = (anRes.highlights || []).slice(0, opts.jumlah).map((h) => ({
  id: h.id,
  startSec: h.startSec,
  endSec: h.endSec,
  title: h.title,
  showTitle: true,
  subtitleEnabled: true,
  subtitleStyle: opts.subtitle,
  customSubtitles: h.subtitles,
  ratio: opts.ratio,
  quality: opts.kualitas,
  faceFocus: opts.fokus,
}));

const rnCfgPath = path.join(jobDir, "render-cfg.json");
fs.writeFileSync(
  rnCfgPath,
  JSON.stringify({
    jobDir,
    sourcePath: anRes.sourcePath,
    clips: clipsToRender,
    deleteSourceAfter: !opts.simpanSumber,
  })
);

const rnRun = spawnSync(PYTHON, [CLIPPER, "render", "--config", rnCfgPath], { encoding: "utf-8", maxBuffer: 50 * 1024 * 1024 });
if (rnRun.status !== 0) {
  console.error(rnRun.stderr || rnRun.stdout);
  process.exit(rnRun.status || 1);
}
const rnRes = JSON.parse(rnRun.stdout.trim().split("\n").pop());

if (opts.json) {
  console.log(JSON.stringify({ ok: true, jobId, meta: anRes.meta, clips: rnRes.clips }, null, 2));
} else {
  console.log(`Selesai! Job: ${jobId} — ${rnRes.clips.length} klip dirender:`);
  for (const c of rnRes.clips) {
    console.log(`- [${c.id}] ${c.title} (${c.durationSec}s, ${c.width}x${c.height}) -> ${c.filePath}`);
  }
}
