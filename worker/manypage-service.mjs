/**
 * Urus Klip — alur ManyPage: status, channel, prepare, draft, jadwal.
 * prepare tidak pernah memanggil create_draft/schedule_post; keduanya wajib confirmed === true.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TIMEZONE, findDraftId, normalizeChannels } from "./manypage.mjs";
import { removeScheduledClip } from "./scheduled-cleanup.mjs";
import {
  enforceStreamingCaption,
  isValidStreamingLink,
  isYoutubeJob,
  parseYoutubeId,
} from "./streaming.mjs";

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function requireConfirmed(body) {
  if (body?.confirmed !== true) throw fail("Aksi ini memerlukan konfirmasi pengguna (confirmed: true).");
}

export function normalizePostTime(value, timezone = DEFAULT_TIMEZONE, now = Date.now()) {
  const m = String(value || "").match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/);
  if (!m) throw fail("Waktu posting wajib berformat YYYY-MM-DDTHH:mm.");
  const local = m[1] + (m[2] || ":00");
  // Perbandingan zona hanya pasti untuk Asia/Jakarta (UTC+7 tanpa DST); zona lain divalidasi ManyPage.
  if (timezone === DEFAULT_TIMEZONE) {
    const at = Date.parse(`${local}+07:00`);
    if (!Number.isFinite(at)) throw fail("Waktu posting tidak valid.");
    if (at <= now) throw fail("Waktu posting harus di masa depan.");
  }
  return local;
}

export function createManyPageService({
  client,
  jobs,
  jobsDir,
  publicBase,
  draftsPath,
  holdJobFiles,
  saveJob,
  potongMedia = null,
  ensureStreaming = null,
  makeClipTitle = null,
  verifyStreaming = null,
}) {
  function loadDrafts() {
    try {
      const list = JSON.parse(fs.readFileSync(draftsPath, "utf-8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  async function status() {
    try {
      const { total } = normalizeChannels(await client.callTool("manypage_list_channels", { limit: 1 }));
      return { ok: true, connected: true, dryRun: false, channelCount: total };
    } catch (err) {
      return { ok: true, connected: false, dryRun: true, channelCount: null, error: err.message };
    }
  }

  async function channels() {
    const all = [];
    let total = null;
    for (let page = 1; page <= 5; page++) {
      const res = normalizeChannels(await client.callTool("manypage_list_channels", { page, limit: 100 }));
      all.push(...res.channels);
      total = res.total;
      if (res.channels.length < 100) break;
    }
    return { ok: true, total: total ?? all.length, channels: all };
  }

  /** Video selalu diambil dari klip hasil render job di worker ini, atau part Urus Potong yang sudah disalin. */
  async function resolveClip(body) {
    if (body?.source === "potong") {
      if (!potongMedia) throw fail("Penyalin part Urus Potong belum siap.", 503);
      const held = await potongMedia.holdPart({ jobId: body.jobId, filename: body.filename || body.clipId });
      const caption = String(body?.caption ?? "").trim().slice(0, 2200);
      const title = String(body?.title || held.title || "Part Urus Potong").replace(/\*/g, "").trim().slice(0, 140);
      return {
        job: { id: held.jobId, sourceType: held.sourceType, sourceUrl: held.sourceUrl, url: held.sourceUrl },
        clip: { id: held.clipId, fileName: held.fileName, title },
        fileName: held.fileName,
        title,
        caption: caption || title,
        videoUrl: held.videoUrl,
        potong: true,
        mediaName: held.mediaName,
        size: held.size,
        sourceUrl: held.sourceUrl,
        videoId: held.videoId,
        videoTitle: held.videoTitle,
        excerpt: held.excerpt,
      };
    }
    const job = jobs.get(String(body?.jobId || ""));
    if (!job) throw fail("Job tidak ditemukan (mungkin sudah terhapus otomatis).", 404);
    const clip = (job.renderedClips || []).find((c) => c.id === body?.clipId);
    if (!clip?.fileName) throw fail("Klip hasil render tidak ditemukan. Render klip dulu.", 404);
    const fileName = path.basename(String(clip.fileName));
    if (!fs.existsSync(path.join(jobsDir, job.id, "clips", fileName))) throw fail("File klip sudah dibersihkan.", 410);
    const caption = String(body?.caption ?? "").trim().slice(0, 2200);
    const title = String(body?.title || clip.title || "Klip Urus Klip").replace(/\*/g, "").trim().slice(0, 140);
    const videoUrl = `${publicBase}/api/jobs/${job.id}/clips/${encodeURIComponent(fileName)}`;
    return { job, clip, fileName, title, caption: caption || title, videoUrl };
  }

  async function attachStreamingCaption(post, body) {
    const youtube =
      post.potong
        ? Boolean(parseYoutubeId(post.sourceUrl || post.videoId))
        : isYoutubeJob(post.job);
    if (!youtube) return post;
    if (typeof ensureStreaming !== "function") {
      throw fail("Penyimpanan versi lengkap ke Urus Streaming belum siap.", 503);
    }
    const saved = await ensureStreaming(post);
    const link = saved?.link || post.job?.streamingLink;
    if (!isValidStreamingLink(link)) {
      throw fail(saved?.error || post.job?.streamingError || "Link versi lengkap belum tersedia. Pengiriman ditahan.", 409);
    }
    if (typeof verifyStreaming === "function" && !(await verifyStreaming(link))) {
      throw fail("Link versi lengkap belum bisa diverifikasi. Pengiriman ditahan.", 409);
    }
    let shortTitle = post.clip?.postTitle || "";
    if (!shortTitle && typeof makeClipTitle === "function") {
      shortTitle = await makeClipTitle({
        videoTitle: post.job?.meta?.title || post.videoTitle || post.title,
        clipTitle: post.title,
        excerpt: post.clip?.excerpt || post.excerpt || "",
      });
    }
    const fallback = shortTitle || post.title;
    const incoming = String(body?.caption ?? "").trim();
    post.caption = enforceStreamingCaption(link, incoming || fallback, fallback);
    post.streamingLink = link;
    return post;
  }

  async function validate(post) {
    const res = await client.callTool("manypage_validate_post", {
      postType: "video",
      title: post.title,
      caption: post.caption,
      video: post.videoUrl,
    });
    const v = res?.data ?? res;
    if (v?.isValid !== true) {
      throw fail(`Validasi ManyPage gagal: ${(v?.errors || []).join("; ") || "payload tidak valid"}`, 422);
    }
  }

  async function pickChannels(channelIds) {
    const wanted = Array.isArray(channelIds) ? [...new Set(channelIds.map(String))] : [];
    if (!wanted.length) return [];
    const byId = new Map((await channels()).channels.map((c) => [c.id, c]));
    return wanted.map((id) => {
      const c = byId.get(id);
      if (!c) throw fail("Channel tidak ditemukan di akun ManyPage.");
      if (!c.isConnected) throw fail(`Channel "${c.name}" sedang tidak terhubung.`);
      return c;
    });
  }

  async function prepare(body) {
    const post = await attachStreamingCaption(await resolveClip(body), body);
    const timezone = body.timezone || DEFAULT_TIMEZONE;
    const postTime = body.postTime ? normalizePostTime(body.postTime, timezone) : null;
    // Tahan dulu: hitung mundur 60 detik bisa habis selagi menunggu ManyPage.
    const filesHeld = post.potong ? true : holdJobFiles(post.job.id);
    const selected = await pickChannels(body.channelIds);
    await validate(post);
    return {
      ok: true,
      valid: true,
      filesHeld,
      summary: {
        jobId: post.job.id,
        clipId: post.clip.id,
        title: post.title,
        caption: post.caption,
        videoUrl: post.videoUrl,
        streamingLink: post.streamingLink || null,
        channels: selected,
        postTime,
        timezone,
      },
    };
  }

  async function draft(body) {
    requireConfirmed(body);
    const post = await attachStreamingCaption(await resolveClip(body), body);
    if (!post.potong) holdJobFiles(post.job.id);
    await validate(post);
    // Sidik file yang dikirim: hanya file inilah yang boleh dihapus setelah dijadwalkan.
    const sent = post.potong
      ? { size: post.size, mtimeMs: Date.now() }
      : fs.statSync(path.join(jobsDir, post.job.id, "clips", post.fileName));
    // imageUrl (bukan video): backend ManyPage mengunduh & menyimpan salinan medianya sendiri.
    const res = await client.callTool("manypage_create_draft", {
      postType: "video",
      title: post.title,
      caption: post.caption,
      imageUrl: post.videoUrl,
      mimeType: "video/mp4",
      fileName: post.fileName,
    });
    const draftId = findDraftId(res);
    if (!draftId) throw fail("ManyPage tidak mengembalikan draftId. Cek daftar draft di ManyPage sebelum mengulang.", 502);
    const youtubeRequired = post.potong
      ? Boolean(parseYoutubeId(post.sourceUrl || post.videoId))
      : isYoutubeJob(post.job);
    const list = [...loadDrafts(), {
      draftId,
      jobId: post.job.id,
      clipId: post.clip.id,
      fileName: post.fileName,
      size: sent.size,
      mtimeMs: sent.mtimeMs,
      createdAt: new Date().toISOString(),
      potong: Boolean(post.potong),
      mediaName: post.mediaName || null,
      caption: post.caption,
      streamingLink: post.streamingLink || null,
      youtubeRequired,
    }];
    fs.writeFileSync(draftsPath, JSON.stringify(list.slice(-200), null, 2), "utf-8");
    return { ok: true, draftId, scheduled: false };
  }

  function captionFirstLine(caption) {
    return String(caption || "").split(/\r?\n/)[0].trim();
  }

  async function youtubeDraftContext(record) {
    const job = jobs.get(String(record?.jobId || ""));
    if (record?.potong) {
      if (record.youtubeRequired === true) {
        return { youtube: true, job: null, link: record.streamingLink || null };
      }
      if (record.youtubeRequired === false) return { youtube: false, job: null, link: null };
      if (potongMedia?.readJobMeta) {
        try {
          const meta = await potongMedia.readJobMeta(record.jobId);
          const youtube = Boolean(parseYoutubeId(meta.url || meta.videoId));
          return { youtube, job: null, link: record.streamingLink || null };
        } catch {
          throw fail("Sumber draft Potong tidak bisa dicek. Penjadwalan ditahan sampai caption versi lengkap bisa diverifikasi.", 409);
        }
      }
      throw fail("Sumber draft Potong tidak bisa dicek. Penjadwalan ditahan sampai caption versi lengkap bisa diverifikasi.", 409);
    }
    if (record?.youtubeRequired === true || isYoutubeJob(job)) {
      return { youtube: true, job, link: job?.streamingLink || record.streamingLink || null };
    }
    return { youtube: false, job, link: null };
  }

  function draftCaption(record, job) {
    if (typeof record?.caption === "string" && record.caption.trim()) return record.caption;
    const clip = (job?.renderedClips || []).find((c) => c.id === record?.clipId);
    return String(clip?.postCaption || "").trim();
  }

  function holdCaption(message) {
    throw fail(message, 409);
  }

  function captionHasLinkOnFirstLine(caption, link) {
    const first = captionFirstLine(caption);
    if (link) return first === link;
    return isValidStreamingLink(first);
  }

  async function assertYoutubeDraftCaption(record) {
    const ctx = await youtubeDraftContext(record);
    if (!ctx.youtube) return;
    const caption = draftCaption(record, ctx.job);
    const link = isValidStreamingLink(ctx.link) ? ctx.link : isValidStreamingLink(record?.streamingLink) ? record.streamingLink : null;
    const currentClipCaption = String(
      (ctx.job?.renderedClips || []).find((c) => c.id === record?.clipId)?.postCaption || "",
    ).trim();
    const storedOk = captionHasLinkOnFirstLine(caption, link);
    const currentChangedAway =
      Boolean(currentClipCaption) &&
      Boolean(record?.caption) &&
      currentClipCaption !== record.caption &&
      !captionHasLinkOnFirstLine(currentClipCaption, link);
    if (!storedOk || currentChangedAway) {
      holdCaption(
        "Caption draft tidak memuat link versi lengkap di baris pertama. Penjadwalan ditahan. Buat draft baru setelah caption diperbaiki.",
      );
    }
  }

  /** Jadwal sudah berhasil: ManyPage menyimpan salinannya, file lokal langsung dihapus. */
  function removeAfterSchedule(record) {
    const none = { fileRemoved: false, jobExpired: false };
    if (record?.potong && record.mediaName && potongMedia) {
      return { fileRemoved: potongMedia.removeMedia(record.mediaName), jobExpired: false };
    }
    if (!record?.jobId || !record.clipId) return none;
    try {
      holdJobFiles(record.jobId); // hapus otomatis 60 detik akan ikut membuang riwayat
    } catch {
      // abaikan
    }
    return removeScheduledClip({
      jobsDir,
      jobs,
      saveJob,
      jobId: record.jobId,
      clipId: record.clipId,
      fileName: record.fileName,
      // Catatan draft lama belum menyimpan sidik file: pakai hanya file yang tidak berubah sejak draft dibuat.
      matches: (_file, stat) =>
        record.fileName ? stat.size === record.size && stat.mtimeMs === record.mtimeMs : stat.mtimeMs <= Date.parse(record.createdAt),
    });
  }

  async function schedule(body) {
    requireConfirmed(body);
    const draftId = String(body.draftId || "").trim();
    const record = loadDrafts().findLast((d) => d.draftId === draftId);
    if (!record) throw fail("Hanya draft yang dibuat lewat Urus Klip yang bisa dijadwalkan.");
    await assertYoutubeDraftCaption(record);
    const timezone = body.timezone || DEFAULT_TIMEZONE;
    const postTime = normalizePostTime(body.postTime, timezone);
    const selected = await pickChannels(body.channelIds);
    if (!selected.length) throw fail("Pilih minimal satu channel.");
    const args = { draftId, channelIds: selected.map((c) => c.id), postTime, timezone };
    await client.callTool("manypage_prepare_schedule", args); // gagal di sini = tidak ada yang dijadwalkan
    await client.callTool("manypage_schedule_post", args);
    const removed = removeAfterSchedule(record);
    return { ok: true, scheduled: true, draftId, postTime, timezone, channels: selected, jobId: record.jobId, clipId: record.clipId, ...removed };
  }

  return { status, channels, prepare, draft, schedule };
}
