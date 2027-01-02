/**
 * Urus Klip — integrasi bot Telegram: link -> klip -> pilih akun -> posting/jadwal ManyPage.
 *
 * Aturan keamanan data (sama seperti auto-posting):
 * - Status klip disimpan SEBELUM memanggil create_draft / schedule_post.
 * - Hasil tidak pasti => "needs_check" dan TIDAK PERNAH diulang otomatis.
 * - File klip hanya dihapus setelah ManyPage menyimpan dan menjadwalkannya.
 * - Mode dry-run tidak memanggil satu pun tool tulis ManyPage.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TIMEZONE, findDraftId, normalizeChannels } from "./manypage.mjs";
import { isDefiniteRejection, scrubAutomationText } from "./automation-service.mjs";
import { nextIntervalSlot, formatWibSlot } from "./channel-watch.mjs";
import { clipTitleLine, composeClipCaption, isValidStreamingLink, parseYoutubeId } from "./streaming.mjs";
import { OPTION_SPEC, applyPatch, buildForm } from "./telegram-clip-settings.mjs";

export const SECRET_HEADER = "x-urus-clip-bot-secret";
export const NOW_LEAD_MS = 5 * 60_000;
export const NOW_GAP_MS = 2 * 60_000;
export const AUTO_INTERVAL_MIN = 60;
const KEEP_UNPOSTED_MS = 3 * 24 * 60 * 60_000;
const MAX_JOBS = 50;
const MAX_ACTIVE_JOBS = 5;
const MEDIA_RE = /^[a-f0-9]{32}\.mp4$/;
const JOB_ID_RE = /^tg-[a-f0-9]{12}$/;
const DRIVE_HOSTS = new Set(["drive.google.com", "www.drive.google.com", "docs.google.com", "drive.usercontent.google.com"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"]);
const DONE_STATES = ["scheduled", "needs_check"];
const WHISPER_STAGE_RE = /whisper|transkripsi audio|mengekstrak audio 16khz/i;
const MAX_DYNAMIC_TIMEOUT_MS = 6 * 60 * 60_000;

/** Ekstrak total durasi detik dari teks progres transkripsi (mis. "05:12 / 1:02:30"). */
export function parseClockDurationSec(stage) {
  const m = String(stage || "").match(/\/\s*(\d+):(\d{2})(?::(\d{2}))?/);
  if (!m) return 0;
  if (m[3] !== undefined) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Perpanjang batas waktu total secara monoton saat masuk transkripsi Whisper (CPU lambat). */
export function extendTimeoutForStage(stage, currentMaxMs, extraAfterAnalyzeMs = 0) {
  const base = Math.max(0, Number(currentMaxMs) || 0);
  if (!WHISPER_STAGE_RE.test(String(stage || ""))) return base;
  const durSec = parseClockDurationSec(stage);
  const whisperFloorMs = Math.max(60 * 60_000, 25 * 60_000 + Math.ceil(durSec * 2) * 1000);
  return Math.min(MAX_DYNAMIC_TIMEOUT_MS, Math.max(base, whisperFloorMs + Math.max(0, Number(extraAfterAnalyzeMs) || 0)));
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

/** Hanya YouTube dan Google Drive (sumber yang didukung Urus Klip). */
export function classifySource(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw fail("Link tidak valid. Kirim link video YouTube atau Google Drive.");
  }
  const host = url.hostname.toLowerCase();
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw fail("Link tidak valid.");
  if (YOUTUBE_HOSTS.has(host) && parseYoutubeId(url.href)) return { type: "youtube", url: url.href };
  if (DRIVE_HOSTS.has(host)) return { type: "gdrive", url: url.href };
  throw fail("Link belum didukung. Kirim link video YouTube atau Google Drive.");
}

/**
 * deps:
 *   produce({ url, sourceType, settings, onProgress(stage, percent) })
 *       -> { jobId, videoTitle, streamingLink, streaming?, clips: [{ clipId, title, excerpt, filePath }] }
 *       streaming = hasil watchStreaming() bila versi lengkap masih diunggah di latar
 *   caption({ videoTitle, clipTitle, excerpt }) -> judul singkat (Gemini)
 *   producePotong({ url, settings, onProgress, isCancelled }) -> sama seperti produce (mesin Urus Potong), null bila batal
 *   listMusic() -> [{ id, name }]  (perpustakaan lagu untuk pilihan "Lagu")
 *   client.callTool(name, args)  (ManyPage)
 *   occupiedSlots(channelId), intervalFor(channelId)  -> slot jadwal yang sudah ada
 */
export function createTelegramClip({
  dir,
  publicBase,
  settingsStore,
  produce,
  producePotong = null,
  listMusic = () => [],
  caption,
  client,
  verifyStreaming = null,
  occupiedSlots = () => [],
  intervalFor = () => AUTO_INTERVAL_MIN,
  removeClipFiles = null,
  geminiSummary = () => null,
  dryRun = false,
  now = () => Date.now(),
  stallTimeoutMs = 10 * 60_000,
  totalTimeoutMs = null,
}) {
  const statePath = path.join(dir, "jobs.json");
  const mediaDir = path.join(dir, "media");
  const tasks = new Set();
  const aborters = new Map();
  let queue = Promise.resolve();
  let jobs = [];
  let loadError = null;

  // State rusak tidak diam-diam direset: pencegah posting ganda bergantung padanya.
  if (fs.existsSync(statePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(statePath, "utf-8"));
      if (!Array.isArray(data.jobs)) throw new Error("struktur tidak dikenali");
      jobs = data.jobs;
    } catch (err) {
      loadError = `Catatan job bot rusak (${err.message}). Integrasi dihentikan sampai diperbaiki.`;
    }
  }

  const iso = () => new Date(now()).toISOString();

  function assertLoaded() {
    if (loadError) throw fail(loadError, 500);
  }

  function save() {
    assertLoaded();
    if (jobs.length > MAX_JOBS) {
      const drop = jobs.slice(0, jobs.length - MAX_JOBS).filter((j) => !["queued", "running"].includes(j.status) && j.posting?.status !== "running");
      for (const job of drop) dropMedia(job);
      jobs = jobs.filter((j) => !drop.includes(j));
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ jobs }, null, 2), "utf-8");
    fs.renameSync(tmp, statePath);
  }

  function removeMedia(clip) {
    if (!clip.mediaName || !MEDIA_RE.test(clip.mediaName)) return;
    try {
      fs.rmSync(path.join(mediaDir, clip.mediaName), { force: true });
      clip.mediaName = null;
    } catch {
      // terkunci: dicoba lagi oleh cleanup
    }
  }

  const dropMedia = (job) => (job.clips || []).forEach(removeMedia);

  // ---------- Versi lengkap (diunggah di latar) ----------

  const warningFor = (reason) =>
    `Versi lengkap gagal disimpan ke Urus Streaming: ${scrubAutomationText(reason).replace(/[.\s]+$/, "").slice(0, 200)}. Klip tetap dibuat.`;

  function captionFor(job, clip) {
    if (isValidStreamingLink(job.streamingLink)) return composeClipCaption(job.streamingLink, clip.title);
    const note = job.streamingStatus === "failed" ? `⚠️ ${job.warning}` : "⏳ Versi lengkap masih diunggah ke Urus Streaming.";
    return `${clipTitleLine(clip.title, clip.title)}\n${note}`;
  }

  function setStreaming(job, { link, error }) {
    const ok = isValidStreamingLink(link);
    job.streamingLink = ok ? link : null;
    job.streamingStatus = ok ? "saved" : "failed";
    job.warning = ok ? null : warningFor(error || "link tidak tersedia");
    for (const clip of job.clips || []) if (clip.caption) clip.caption = captionFor(job, clip);
  }

  function background(task) {
    const p = task.catch((err) => console.error("[telegram-clip]", scrubAutomationText(err?.message))).finally(() => tasks.delete(p));
    tasks.add(p);
  }

  function requireJob(id) {
    assertLoaded();
    const job = JOB_ID_RE.test(String(id)) && jobs.find((j) => j.id === id);
    if (!job) throw fail("Job tidak ditemukan. Kirim link lagi.", 404);
    return job;
  }

  // ---------- Hasil per akun ----------

  function summarizeAccounts(posting, clips) {
    return posting.channels.map((channel) => {
      const row = { id: channel.id, name: channel.name, platform: channel.platform, scheduled: 0, failed: 0, needsCheck: 0, times: [], error: channel.error || null };
      for (const clip of clips) {
        const result = clip.results?.[channel.id];
        if (!result) continue;
        if (result.status === "scheduled" || result.status === "dry_run") {
          row.scheduled += 1;
          row.times.push(result.postTime);
        } else if (result.status === "needs_check") row.needsCheck += 1;
        else row.failed += 1;
        if (result.error) row.error = result.error;
      }
      if (channel.error) row.failed = clips.length;
      row.ok = row.failed === 0 && row.needsCheck === 0 && row.scheduled > 0;
      return row;
    });
  }

  function publicJob(job) {
    const started = job.startedAt ? Date.parse(job.startedAt) : null;
    const elapsedSec = started && ["running", "queued"].includes(job.status) ? Math.max(0, Math.floor((now() - started) / 1000)) : job.elapsedSec ?? null;
    return {
      id: job.id,
      status: job.status,
      stage: job.stage,
      percent: job.percent,
      startedAt: job.startedAt || null,
      lastProgressAt: job.lastProgressAt || null,
      elapsedSec,
      videoTitle: job.videoTitle || "",
      streamingLink: job.streamingLink || null,
      streamingStatus: job.streamingStatus || null,
      warning: job.warning || null,
      error: job.error || null,
      clips: (job.clips || []).map((c) => ({ id: c.clipId, title: c.title, caption: c.caption, status: c.status })),
      posting: job.posting
        ? {
            status: job.posting.status,
            mode: job.posting.mode,
            dryRun: job.posting.dryRun,
            done: job.posting.done,
            total: job.posting.total,
            error: job.posting.error || null,
            accounts: summarizeAccounts(job.posting, job.clips || []),
          }
        : null,
    };
  }

  // Sisa restart: proses yang terputus tidak diulang diam-diam.
  (function recover() {
    if (loadError) return;
    let changed = false;
    for (const job of jobs) {
      if (job.streamingStatus === "saving") {
        setStreaming(job, { error: "Worker dimulai ulang sebelum unggahan selesai" });
        changed = true;
      }
      if (["queued", "running"].includes(job.status)) {
        job.status = "error";
        job.stage = "Terputus";
        job.error = "Worker Urus Klip dimulai ulang saat memproses. Kirim link lagi.";
        changed = true;
      }
      // Belum sempat menyentuh ManyPage: cukup dibuang.
      if (job.posting?.status === "starting") {
        job.posting = null;
        changed = true;
      }
      if (job.posting?.status === "running") {
        for (const clip of job.clips) {
          if (clip.status !== "drafting" && clip.status !== "scheduling") continue;
          clip.status = "needs_check";
          for (const channel of job.posting.channels) {
            if (channel.error) continue;
            clip.results = { ...clip.results, [channel.id]: { status: "needs_check", error: "Proses terputus saat menghubungi ManyPage. Cek di ManyPage." } };
          }
        }
        job.posting.status = "done";
        job.posting.error = "Worker dimulai ulang saat posting. Sebagian mungkin belum terjadwal; cek hasil per akun.";
        changed = true;
      }
    }
    if (changed) save();
  })();

  // ---------- Pengaturan ----------

  function getSettings() {
    return { ...settingsStore.read(), options: OPTION_SPEC, form: buildForm(listMusic()), gemini: geminiSummary() };
  }

  /** Untuk MCP (read-only): daftar pilihan dan default terkini. */
  function optionsInfo() {
    const { settings, updatedAt } = settingsStore.read();
    return { ok: true, engines: ["Urus Potong", "Urus Clip"], form: buildForm(listMusic()), defaults: settings, updatedAt };
  }

  function saveSettings(patch) {
    settingsStore.save(patch);
    return getSettings();
  }

  // ---------- Membuat klip ----------

  const hasFixedTotalTimeout = typeof totalTimeoutMs === "number" && totalTimeoutMs > 0;

  function computeTotalTimeoutMs(job) {
    if (hasFixedTotalTimeout) return totalTimeoutMs;
    if (job.engine === "potong") {
      const parts = Math.max(1, Number(job.settings?.maksPart) || 6);
      return Math.min(MAX_DYNAMIC_TIMEOUT_MS, Math.max(30 * 60_000, 15 * 60_000 + parts * 5 * 60_000));
    }
    const count = Math.max(1, Number(job.settings?.jumlahKlip) || 3);
    return Math.min(3 * 60 * 60_000, Math.max(20 * 60_000, 10 * 60_000 + count * 6 * 60_000));
  }

  function renderBufferMs(job) {
    if (job.engine === "potong") {
      const parts = Math.max(1, Number(job.settings?.maksPart) || 6);
      return parts * 5 * 60_000;
    }
    const count = Math.max(1, Number(job.settings?.jumlahKlip) || 3);
    return count * 6 * 60_000;
  }

  async function run(job) {
    if (job.status === "cancelled") return;
    const ac = new AbortController();
    aborters.set(job.id, ac);
    const startTs = now();
    let maxTotalMs = computeTotalTimeoutMs(job);
    const extraRenderMs = hasFixedTotalTimeout ? 0 : renderBufferMs(job);
    const maybeExtendTotal = (stage) => {
      if (hasFixedTotalTimeout) return;
      maxTotalMs = extendTimeoutForStage(stage, maxTotalMs, extraRenderMs);
    };
    let lastProgressMs = startTs;
    let timedOut = false;
    let timeoutError = null;
    job.status = "running";
    job.startedAt = new Date(startTs).toISOString();
    job.lastProgressAt = job.startedAt;
    job.stage = "Mengunduh video...";
    job.percent = 1;
    save();

    let rejectTimeout;
    const timeoutPromise = new Promise((_, reject) => {
      rejectTimeout = reject;
    });
    // Pastikan timeoutPromise tidak pernah memicu unhandledRejection jika timeout terjadi di luar race.
    timeoutPromise.catch(() => {});
    const triggerTimeout = (reason) => {
      if (timeoutError || job.status !== "running") return;
      timedOut = true;
      timeoutError = new Error(reason);
      job.timedOut = true;
      ac.abort(timeoutError);
      rejectTimeout(timeoutError);
    };
    const checkEvery = Math.min(15_000, Math.max(25, Math.floor(Math.min(stallTimeoutMs, maxTotalMs) / 4)));
    const watchdog = setInterval(() => {
      if (job.status !== "running") return;
      maybeExtendTotal(job.stage);
      const t = now();
      if (t - lastProgressMs >= stallTimeoutMs) {
        const mins = stallTimeoutMs >= 60_000 ? `${Math.max(1, Math.round(stallTimeoutMs / 60_000))} menit` : `${Math.max(1, Math.round(stallTimeoutMs / 1000))} detik`;
        triggerTimeout(`Proses berhenti tanpa progres nyata selama ${mins} pada tahap "${job.stage}". Kirim link lagi untuk mencoba ulang.`);
      } else if (t - startTs >= maxTotalMs) {
        const mins = maxTotalMs >= 60_000 ? `${Math.max(1, Math.round(maxTotalMs / 60_000))} menit` : `${Math.max(1, Math.round(maxTotalMs / 1000))} detik`;
        triggerTimeout(`Proses melebihi batas waktu total ${mins} pada tahap "${job.stage}". Kirim link lagi untuk mencoba ulang.`);
      }
    }, checkEvery);
    watchdog.unref?.();

    const isStopped = () => job.status === "cancelled" || timedOut;
    const assertNotStopped = () => {
      if (timeoutError) throw timeoutError;
      if (job.status === "cancelled") return true;
      return false;
    };
    let out;
    try {
      const make = job.engine === "potong" ? producePotong : produce;
      const workPromise = Promise.resolve().then(() =>
        make({
          url: job.url,
          sourceType: job.sourceType,
          settings: job.settings,
          signal: ac.signal,
          isCancelled: isStopped,
          onProgress: (stage, percent) => {
            if (isStopped()) return;
            const nextStage = String(stage || "").trim() || job.stage;
            const nextPct = Math.max(job.percent, Math.min(93, Math.round(Number(percent) || 0)));
            if (nextStage !== job.stage || nextPct > job.percent) {
              lastProgressMs = now();
              job.lastProgressAt = new Date(lastProgressMs).toISOString();
            }
            job.stage = nextStage;
            job.percent = nextPct;
            maybeExtendTotal(nextStage);
          },
        })
      );
      workPromise
        .then((lateOut) => {
          if (isStopped()) lateOut?.cleanup?.();
        })
        .catch(() => {}); // hindari unhandledRejection bila timeout duluan menang
      out = await Promise.race([workPromise, timeoutPromise]);
      if (assertNotStopped()) {
        dropMedia(job);
        return;
      }
      if (!out?.clips?.length) throw new Error("Tidak ada klip yang dihasilkan dari video ini.");
      job.sourceJobId = out.jobId;
      job.videoTitle = String(out.videoTitle || "").slice(0, 200);
      const upload = out.streaming;
      if (isValidStreamingLink(out.streamingLink)) setStreaming(job, { link: out.streamingLink });
      else if (upload && !upload.result) job.streamingStatus = "saving";
      else setStreaming(job, upload?.result || { error: "link tidak tersedia" });
      if (job.streamingStatus === "saving") {
        background(
          upload.done.then((result) => {
            setStreaming(job, result);
            save();
          }),
        );
      }
      job.stage = `Membuat caption (0/${out.clips.length})...`;
      job.percent = 94;
      lastProgressMs = now();
      job.lastProgressAt = new Date(lastProgressMs).toISOString();
      fs.mkdirSync(mediaDir, { recursive: true });
      job.clips = out.clips.map((c) => {
        const mediaName = `${crypto.randomBytes(16).toString("hex")}.mp4`;
        fs.copyFileSync(c.filePath, path.join(mediaDir, mediaName));
        const title = String(c.title || "Klip Urus Klip").replace(/\*/g, "").trim().slice(0, 140) || "Klip Urus Klip";
        return { clipId: c.clipId, title, excerpt: String(c.excerpt || "").slice(0, 1500), mediaName, status: "ready", caption: null, draftId: null, results: {} };
      });
      save();
      for (const [i, clip] of job.clips.entries()) {
        if (assertNotStopped()) {
          dropMedia(job);
          return;
        }
        job.stage = `Membuat caption (${i + 1}/${job.clips.length})...`;
        lastProgressMs = now();
        job.lastProgressAt = new Date(lastProgressMs).toISOString();
        // Judul part berurutan dipertahankan supaya "Part N" tidak hilang.
        const captionPromise =
          job.settings.mode === "potong" || !job.settings.judulAI
            ? Promise.resolve(clip.title)
            : Promise.resolve()
                .then(() => caption({ videoTitle: job.videoTitle, clipTitle: clip.title, excerpt: clip.excerpt, signal: ac.signal }))
                .catch(() => clip.title);
        const short = await Promise.race([captionPromise, timeoutPromise]);
        if (assertNotStopped()) {
          dropMedia(job);
          return;
        }
        clip.title = clipTitleLine(short, clip.title);
        clip.caption = captionFor(job, clip);
        job.percent = 94 + Math.floor(((i + 1) / job.clips.length) * 5);
      }
      if (assertNotStopped()) {
        dropMedia(job);
        return;
      }
      job.status = "done";
      job.stage = "Klip siap";
      job.percent = 100;
      job.elapsedSec = Math.max(0, Math.floor((now() - startTs) / 1000));
    } catch (err) {
      if (job.status !== "cancelled") {
        job.status = "error";
        job.stage = timedOut ? "Melebihi batas waktu" : "Gagal";
        job.error = scrubAutomationText(err.message || "Proses klip gagal.");
        job.elapsedSec = Math.max(0, Math.floor((now() - startTs) / 1000));
        dropMedia(job);
        if (timedOut) job.clips = [];
      }
    } finally {
      clearInterval(watchdog);
      aborters.delete(job.id);
      // Salinan sementara dari Urus Potong: sudah disalin ke media/ atau job gagal.
      out?.cleanup?.();
      save();
    }
  }

  function startJob({ url, settings, requestId, engine, simpanDefault = true } = {}) {
    assertLoaded();
    const ref = String(requestId || "").slice(0, 80);
    const same = ref && jobs.find((j) => j.requestId === ref && j.status !== "error" && j.status !== "cancelled");
    if (same) return publicJob(same);
    const source = classifySource(url);
    if (engine !== undefined && !["clip", "potong"].includes(engine)) throw fail("Pilih Urus Potong atau Urus Clip.");
    if (engine === "potong" && (source.type !== "youtube" || !producePotong)) throw fail("Urus Potong hanya bisa memotong link YouTube.");
    // Bawaan: pengaturan yang dipakai menjadi default berikutnya. Bot baru mengirim false (ubahan per job saja).
    const merged = applyPatch(settingsStore.read().settings, settings);
    let used = simpanDefault === false ? merged : settingsStore.save(merged).settings;
    // Host bot lama tidak mengirim `engine`: mode lama di pengaturan tetap berlaku.
    if (engine) used = { ...used, mode: engine === "potong" ? "potong" : "momen" };
    if (jobs.filter((j) => ["queued", "running"].includes(j.status)).length >= MAX_ACTIVE_JOBS) {
      throw fail("Antrean klip penuh. Tunggu yang sedang berjalan selesai dulu.", 429);
    }
    const job = {
      id: `tg-${crypto.randomBytes(6).toString("hex")}`,
      requestId: ref,
      engine: engine || "clip",
      url: source.url,
      sourceType: source.type,
      source: "telegram",
      settings: used,
      status: "queued",
      stage: "Menunggu antrean",
      percent: 0,
      videoTitle: "",
      streamingLink: null,
      clips: [],
      posting: null,
      error: null,
      createdAt: iso(),
    };
    jobs.push(job);
    save();
    const view = publicJob(job);
    // Satu pekerjaan berat sekaligus: CPU Box juga melayani pekerjaan lain.
    queue = queue.then(() => run(job)).catch(() => {});
    background(queue);
    return view;
  }

  const getJob = (id) => publicJob(requireJob(id));

  function cancel(id) {
    const job = requireJob(id);
    if (job.posting?.status === "running") throw fail("Posting sedang berjalan, tidak bisa dibatalkan.", 409);
    job.status = "cancelled";
    job.stage = "Dibatalkan";
    aborters.get(job.id)?.abort(new Error("Dibatalkan oleh pengguna."));
    dropMedia(job);
    save();
    return publicJob(job);
  }

  // ---------- Akun & posting ----------

  async function allChannels() {
    const all = [];
    for (let page = 1; page <= 5; page++) {
      const res = normalizeChannels(await client.callTool("manypage_list_channels", { page, limit: 100 }));
      all.push(...res.channels);
      if (res.channels.length < 100) break;
    }
    return all;
  }

  async function accounts() {
    return (await allChannels()).filter((c) => c.isConnected).map((c) => ({ id: c.id, name: c.name, platform: c.platformType }));
  }

  function takenSlots(channelIds) {
    const taken = new Set();
    for (const id of channelIds) for (const t of occupiedSlots(id) || []) taken.add(t);
    for (const job of jobs) {
      for (const clip of job.clips || []) {
        for (const id of channelIds) {
          const r = clip.results?.[id];
          if (r?.postTime && ["scheduled", "needs_check"].includes(r.status)) taken.add(r.postTime);
        }
      }
    }
    return taken;
  }

  function slotFor(mode, index, channelIds, planned) {
    if (mode === "now") {
      const at = Math.ceil((now() + NOW_LEAD_MS) / 60_000) * 60_000 + index * NOW_GAP_MS;
      return formatWibSlot(at);
    }
    const taken = takenSlots(channelIds);
    for (const t of planned) taken.add(t);
    const interval = Math.max(15, ...channelIds.map((id) => Number(intervalFor(id)) || AUTO_INTERVAL_MIN));
    return nextIntervalSlot(taken, Math.min(1440, interval), now());
  }

  const mark = (clip, channelIds, result) => {
    for (const id of channelIds) clip.results = { ...clip.results, [id]: { ...result } };
  };

  /** Satu draft per klip, satu jadwal untuk semua akun terpilih. */
  async function publishClip(job, clip, channelIds, postTime) {
    const test = job.posting.dryRun;
    if (!clip.mediaName || !fs.existsSync(path.join(mediaDir, clip.mediaName))) {
      throw new Error("File klip sudah dibersihkan. Kirim link lagi.");
    }
    if (!test && !isValidStreamingLink(job.streamingLink)) throw new Error("Link versi lengkap belum tersedia. Posting ditahan.");
    if (typeof verifyStreaming === "function" && !test && !(await verifyStreaming(job.streamingLink))) {
      throw new Error("Link versi lengkap belum bisa diverifikasi. Posting ditahan.");
    }
    if (test) {
      clip.status = "dry_run";
      mark(clip, channelIds, { status: "dry_run", postTime });
      return;
    }
    const videoUrl = `${publicBase}/media/telegram/${clip.mediaName}`;
    if (!clip.draftId) {
      const checked = await client.callTool("manypage_validate_post", { postType: "video", title: clip.title, caption: clip.caption, video: videoUrl });
      const v = checked?.data ?? checked;
      if (v?.isValid !== true) throw new Error(`Validasi ManyPage gagal: ${(v?.errors || []).join("; ") || "payload tidak valid"}`);
      clip.status = "drafting";
      save();
      let res;
      try {
        res = await client.callTool("manypage_create_draft", {
          postType: "video",
          title: clip.title,
          caption: clip.caption,
          imageUrl: videoUrl,
          mimeType: "video/mp4",
          fileName: clip.mediaName,
        });
      } catch (err) {
        if (isDefiniteRejection(err)) clip.status = "ready";
        else err.uncertain = true;
        throw err;
      }
      const draftId = findDraftId(res);
      if (!draftId) throw Object.assign(new Error("ManyPage tidak mengembalikan draftId."), { uncertain: true });
      clip.draftId = draftId;
      clip.status = "drafted";
      save();
    }
    const args = { draftId: clip.draftId, channelIds, postTime, timezone: DEFAULT_TIMEZONE };
    await client.callTool("manypage_prepare_schedule", args); // gagal di sini = belum ada jadwal
    clip.status = "scheduling";
    save();
    try {
      await client.callTool("manypage_schedule_post", args);
    } catch (err) {
      if (isDefiniteRejection(err)) clip.status = "drafted";
      else err.uncertain = true;
      throw err;
    }
    clip.status = "scheduled";
    mark(clip, channelIds, { status: "scheduled", postTime });
    save();
    // ManyPage sudah menyimpan salinannya: file lokal dihapus.
    try {
      removeClipFiles?.({ jobId: job.sourceJobId, clipId: clip.clipId, mediaPath: path.join(mediaDir, clip.mediaName) });
    } catch {
      // abaikan
    }
    removeMedia(clip);
  }

  async function runPosting(job, pending) {
    const channelIds = job.posting.channels.filter((c) => !c.error).map((c) => c.id);
    const planned = [];
    try {
      for (const [index, clip] of pending.entries()) {
        try {
          const postTime = slotFor(job.posting.mode, index, channelIds, planned);
          planned.push(postTime);
          await publishClip(job, clip, channelIds, postTime);
        } catch (err) {
          const message = scrubAutomationText(err.message || "Gagal dijadwalkan.");
          if (err.uncertain) {
            clip.status = "needs_check";
            mark(clip, channelIds, { status: "needs_check", error: `Cek di ManyPage (tidak diulang otomatis): ${message}` });
          } else {
            mark(clip, channelIds, { status: "failed", error: message });
          }
        }
        job.posting.done = index + 1;
        save();
      }
    } finally {
      job.posting.status = "done";
      save();
    }
  }

  async function post(id, { channelIds, mode, confirmed, dryRun: requestDry } = {}) {
    const job = requireJob(id);
    if (confirmed !== true) throw fail("Aksi ini memerlukan konfirmasi pengguna (confirmed: true).");
    if (!["now", "auto"].includes(mode)) throw fail("Pilih posting sekarang atau jadwalkan otomatis.");
    if (job.status !== "done") throw fail("Klip belum siap diposting.", 409);
    if (job.posting?.status === "running" || job.posting?.status === "starting") return publicJob(job);
    const wanted = Array.isArray(channelIds) ? [...new Set(channelIds.map(String))] : [];
    if (!wanted.length) throw fail("Pilih minimal satu akun.");
    const pending = job.clips.filter((c) => !DONE_STATES.includes(c.status));
    if (!pending.length) throw fail("Semua klip di job ini sudah dijadwalkan.", 409);
    if (!isValidStreamingLink(job.streamingLink) && !(dryRun || requestDry === true)) {
      throw fail(
        job.streamingStatus === "saving"
          ? "Posting ditahan: versi lengkap masih diunggah ke Urus Streaming. Klip sudah bisa dipakai; coba posting lagi beberapa menit lagi."
          : `Posting ditahan: ${job.warning || "link versi lengkap belum tersedia."}`,
        409,
      );
    }
    const previous = job.posting;
    // Kunci dulu supaya permintaan kedua yang datang selagi menunggu ManyPage tidak ikut jalan.
    job.posting = { status: "starting", mode, dryRun: dryRun || requestDry === true, done: 0, total: pending.length, channels: [] };
    let channels;
    try {
      const byId = new Map((await allChannels()).map((c) => [c.id, c]));
      channels = wanted.map((cid) => {
        const c = byId.get(cid);
        if (!c) return { id: cid, name: cid, platform: "", error: "Akun tidak ditemukan di ManyPage." };
        return { id: c.id, name: c.name, platform: c.platformType, ...(c.isConnected ? {} : { error: "Akun sedang tidak terhubung." }) };
      });
    } catch (err) {
      job.posting = previous;
      throw fail(`ManyPage belum bisa dihubungi: ${scrubAutomationText(err.message)}`, 502);
    }
    if (channels.every((c) => c.error)) {
      job.posting = previous;
      throw fail("Akun yang dipilih sedang tidak terhubung.", 409);
    }
    for (const clip of pending) clip.results = {};
    job.posting.channels = channels;
    job.posting.status = "running";
    save();
    const view = publicJob(job);
    background(runPosting(job, pending));
    return view;
  }

  // ---------- Pemeliharaan ----------

  function cleanup() {
    if (loadError) return;
    let changed = false;
    for (const job of jobs) {
      if (["queued", "running"].includes(job.status) || job.posting?.status === "running") continue;
      if (now() - Date.parse(job.createdAt) < KEEP_UNPOSTED_MS) continue;
      if ((job.clips || []).some((c) => c.mediaName)) {
        dropMedia(job);
        changed = true;
      }
    }
    if (changed) save();
  }

  function mediaPath(name) {
    if (!MEDIA_RE.test(String(name))) return null;
    const p = path.join(mediaDir, name);
    return fs.existsSync(p) ? p : null;
  }

  /** Berkas klip satu job, untuk dikirim host bot ke chat (null bila sudah dibersihkan). */
  function clipFile(jobId, clipId) {
    const clip = requireJob(jobId).clips.find((c) => c.clipId === clipId);
    return clip?.mediaName ? mediaPath(clip.mediaName) : null;
  }

  /** Untuk MCP (read-only): tanpa link sumber, caption, atau nama file. */
  function summary() {
    const counts = {};
    for (const j of jobs) counts[j.status] = (counts[j.status] || 0) + 1;
    const { settings, updatedAt } = settingsStore.read();
    return {
      ok: !loadError,
      error: loadError || undefined,
      dryRun,
      settings,
      settingsUpdatedAt: updatedAt,
      jobCounts: counts,
      recentJobs: jobs.slice(-5).reverse().map((j) => ({ createdAt: j.createdAt, status: j.status, engine: j.engine || "clip", mode: j.settings?.mode, clips: (j.clips || []).length, posting: j.posting?.status || null })),
    };
  }

  async function idle() {
    while (tasks.size) await Promise.allSettled([...tasks]);
  }

  return { getSettings, saveSettings, optionsInfo, startJob, getJob, cancel, accounts, post, cleanup, mediaPath, clipFile, summary, idle };
}

export function loadBotSecret({ envPath, env = process.env, parse }) {
  let file = {};
  try {
    if (envPath && fs.existsSync(envPath)) file = parse(fs.readFileSync(envPath, "utf-8"));
  } catch {
    // file rusak: fail closed
  }
  return String(env.URUS_CLIP_BOT_SECRET || file.URUS_CLIP_BOT_SECRET || "").trim();
}

/** Router /api/integration/telegram-clip/*. Autentikasi diperiksa sebelum body dibaca. */
export async function handleTelegramClip({ req, pathname, service, secret, isAuthorized, readJsonBody }) {
  if (!isAuthorized(req.headers[SECRET_HEADER], secret)) return { status: 401, body: { ok: false, error: "Tidak diizinkan." } };
  const route = pathname.slice("/api/integration/telegram-clip/".length);
  const method = req.method;
  const body = () => readJsonBody(req, 64 * 1024);
  const ok = (extra) => ({ status: 200, body: { ok: true, ...extra } });
  try {
    if (route === "settings" && method === "GET") return ok(service.getSettings());
    if (route === "settings" && method === "POST") return ok(service.saveSettings((await body())?.settings));
    if (route === "accounts" && method === "GET") return ok({ accounts: await service.accounts() });
    if (route === "jobs" && method === "POST") return ok({ job: service.startJob(await body()) });
    const file = route.match(/^jobs\/(tg-[a-f0-9]{12})\/clips\/([A-Za-z0-9_-]{1,60})\/file$/);
    if (file && method === "GET") {
      const found = service.clipFile(file[1], file[2]);
      return found ? { status: 200, file: found } : { status: 404, body: { ok: false, error: "File klip sudah dibersihkan." } };
    }
    const m = route.match(/^jobs\/(tg-[a-f0-9]{12})(?:\/(post|cancel))?$/);
    if (m && !m[2] && method === "GET") return ok({ job: service.getJob(m[1]) });
    if (m && m[2] === "post" && method === "POST") return ok({ job: await service.post(m[1], await body()) });
    if (m && m[2] === "cancel" && method === "POST") return ok({ job: service.cancel(m[1]) });
    return { status: 404, body: { ok: false, error: "Endpoint tidak ditemukan." } };
  } catch (err) {
    return { status: err.status || 502, body: { ok: false, error: scrubAutomationText(err.message) || "Permintaan gagal." } };
  }
}
