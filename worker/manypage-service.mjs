/**
 * Urus Klip — alur ManyPage: status, channel, prepare, draft, jadwal.
 * prepare tidak pernah memanggil create_draft/schedule_post; keduanya wajib confirmed === true.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TIMEZONE, findDraftId, normalizeChannels } from "./manypage.mjs";
import { removeScheduledClip } from "./scheduled-cleanup.mjs";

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

export function createManyPageService({ client, jobs, jobsDir, publicBase, draftsPath, holdJobFiles, saveJob, potongMedia = null }) {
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
        job: { id: held.jobId },
        clip: { id: held.clipId, fileName: held.fileName, title },
        fileName: held.fileName,
        title,
        caption: caption || title,
        videoUrl: held.videoUrl,
        potong: true,
        mediaName: held.mediaName,
        size: held.size,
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
    const post = await resolveClip(body);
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
        channels: selected,
        postTime,
        timezone,
      },
    };
  }

  async function draft(body) {
    requireConfirmed(body);
    const post = await resolveClip(body);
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
    const list = [...loadDrafts(), { draftId, jobId: post.job.id, clipId: post.clip.id, fileName: post.fileName, size: sent.size, mtimeMs: sent.mtimeMs, createdAt: new Date().toISOString(), potong: Boolean(post.potong), mediaName: post.mediaName || null }];
    fs.writeFileSync(draftsPath, JSON.stringify(list.slice(-200), null, 2), "utf-8");
    return { ok: true, draftId, scheduled: false };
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
