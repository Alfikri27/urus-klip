/**
 * Urus Klip — menghasilkan klip untuk bot memakai pipeline yang sama dengan web
 * (analisis, simpan versi lengkap, render). Semua pekerjaan berat disuntikkan lewat deps.
 */
import path from "node:path";
import { partTitle, splitSegments, isEvenPart } from "./segment-cut.mjs";

/** Part mode "Urus Potong" menurut pengaturan. */
export function planParts(duration, settings, videoTitle) {
  return splitSegments(duration, settings.durasiPart)
    .filter((p) => !(settings.lewatiGenap && isEvenPart(p.partNumber)))
    .slice(0, settings.maksPart)
    .map((p) => ({ ...p, id: `part-${String(p.partNumber).padStart(3, "0")}`, title: partTitle(videoTitle, p.partNumber) }));
}

/** Pengaturan bot -> klip render (menimpa hasil buildDefaultClips). */
export function applyRenderSettings(clips, settings) {
  return clips.map((clip) => ({
    ...clip,
    ratio: settings.rasio,
    quality: settings.kualitas,
    faceFocus: settings.fokusWajah,
    subtitleEnabled: settings.subtitle,
    subtitleStyle: settings.gayaSubtitle,
    subtitleSize: settings.ukuranSubtitle,
    subtitlePosition: settings.posisiSubtitle,
    ...(settings.teksJudul ? { customTitle: settings.teksJudul, isCustomTitle: true } : {}),
    showTitle: settings.formatJudul !== "none",
    titleFormat: settings.formatJudul,
    titleSize: settings.ukuranJudul,
    titleBgColor: settings.warnaLatarJudul,
    titleTextColor: settings.warnaTeksJudul,
    titleAccentColor: settings.warnaAksenJudul,
    frameEnabled: settings.bingkai,
    frameColor: settings.warnaBingkai,
  }));
}

/** Pilihan musik bot -> requestMusic render (lagu kosong = ikuti default worker). */
export function requestMusicOf(settings) {
  return {
    musicEnabled: settings.musik,
    ...(settings.modeMusik ? { musicMode: settings.modeMusik } : {}),
    ...(settings.modeMusik === "manual" ? { musicVolume: settings.volumeMusik, ...(settings.lagu ? { musicId: settings.lagu } : {}) } : {}),
  };
}

/**
 * deps:
 *   jobs: Map job worker (dibaca untuk progres)
 *   analyze(params) -> job (menunggu selesai); memakai params.jobId
 *   ensureStreaming(job) -> { link }
 *   buildClips(job, ids) -> klip default
 *   render(jobId, clips, requestMusic, { deleteSource }) -> { job, newClips }
 */
export function createClipProducer({ jobsDir, jobs, saveJob, newJobId, analyze, ensureStreaming, buildClips, render, pollMs = 1500 }) {
  return async function produce({ url, sourceType, settings, onProgress }) {
    const jobId = newJobId();
    const potong = settings.mode === "potong";
    let phase = "analyze";
    const timer = setInterval(() => {
      const job = jobs.get(jobId);
      if (!job) return;
      const pct = Number(job.progress) || 0;
      if (phase === "analyze") onProgress(pct < 45 ? "Mengunduh video" : "Menganalisis video", pct * 0.5);
      else if (phase === "render") onProgress("Memotong klip", 60 + pct * 0.34);
    }, pollMs);
    timer.unref?.();
    try {
      const job = await analyze({
        jobId,
        sourceType,
        url,
        focusTopics: potong ? "" : settings.fokusTopik,
        targetDuration: potong ? 60 : settings.durasiTarget,
        maxHighlights: potong ? 6 : Math.min(15, Math.max(6, settings.jumlahKlip)),
        downloadQuality: settings.kualitasUnduh || settings.kualitas,
        language: settings.bahasa,
        aiEnabled: potong ? false : settings.judulAI,
        automation: true,
      });
      if (job.status !== "ready") throw new Error(job.error || "Unduh atau analisis video gagal.");
      phase = "stream";
      onProgress("Menyimpan versi lengkap ke Urus Streaming", 52);
      const saved = await ensureStreaming(job);
      if (!saved?.link) throw new Error("Versi lengkap belum tersimpan di Urus Streaming.");

      let ids;
      if (potong) {
        const parts = planParts(Number(job.meta?.duration) || 0, settings, job.meta?.title);
        if (!parts.length) throw new Error("Durasi video tidak cukup untuk dipotong per part.");
        job.highlights = parts.map((p) => ({ id: p.id, startSec: p.startSec, endSec: p.endSec, title: p.title }));
        ids = parts.map((p) => p.id);
      } else {
        ids = [...(job.highlights || [])]
          .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
          .slice(0, settings.jumlahKlip)
          .map((h) => h.id);
        if (!ids.length) throw new Error("Tidak ditemukan momen yang bisa dijadikan klip.");
      }
      // Caption dibuat oleh layanan bot, bukan otomatis oleh render (hemat token Gemini).
      job.externalCaptions = true;
      saveJob(job);

      let clips = applyRenderSettings(buildClips(job, ids), settings);
      if (potong) clips = clips.map((c) => ({ ...c, customTitle: c.title, customSubtitles: undefined }));
      phase = "render";
      job.progress = 0;
      onProgress("Memotong klip", 60);
      const out = await render(jobId, clips, requestMusicOf(settings), { deleteSource: settings.hapusSumber !== false });

      const byId = new Map((out.job.highlights || []).map((h) => [h.id, h]));
      return {
        jobId,
        videoTitle: out.job.meta?.title || "",
        streamingLink: saved.link,
        clips: ids
          .map((id) => out.newClips.find((c) => c.id === id))
          .filter(Boolean)
          .map((c) => ({
            clipId: c.id,
            title: potong ? byId.get(c.id)?.title : c.title || byId.get(c.id)?.title,
            excerpt: byId.get(c.id)?.excerpt || "",
            filePath: path.join(jobsDir, jobId, "clips", path.basename(c.fileName)),
          })),
      };
    } finally {
      clearInterval(timer);
    }
  };
}
