/**
 * Alur bot: link -> "Urus Potong atau Urus Clip?" -> pengaturan bercentang (satu pesan yang diedit)
 * -> Proses (progres) -> kirim klip terproteksi -> pilih akun -> posting/jadwal -> konfirmasi -> hasil.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applies, choose, engineKeys, parseInput, promptFor, settingsKeyboard, summaryText, tabsFor } from "./form.mjs";
import { isTransient } from "./worker-client.mjs";

const PREFIX = "k";
const PAGE = 8;
const UPLOAD_MAX = 49 * 1024 * 1024;
const EXPIRED = "Tombol ini sudah kedaluwarsa. Kirim link lagi, ya.";
const DENIED = "Maaf, bot ini khusus pengguna yang sudah diizinkan pemiliknya.";
const WAITING = "⚠️ Koneksi ke worker terputus, menunggu tersambung lagi...";
/** Tanda dari withRetry: pemantauan dihentikan (bot berhenti atau sesi sudah berubah). */
const STOP = Symbol("stop");
const LINK_RE = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com)\/[^\s<>"']+/i;
const BILLING = { gratis: "gratis", berbayar: "berbayar", belum: "belum diverifikasi" };

const btn = (text, ...parts) => ({ text, callback_data: [PREFIX, ...parts].join(":") });
const kb = (rows) => ({ inline_keyboard: rows });
const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const bar = (pct) => "▓".repeat(Math.round(pct / 10)).padEnd(10, "░");

const fmtSpan = (ms) => (ms >= 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} menit` : `${Math.max(1, Math.round(ms / 1000))} detik`);

const fmtElapsed = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
};

export function createBotFlow({
  tg,
  worker,
  store,
  allow,
  dryRun = false,
  tmpDir = os.tmpdir(),
  pollMs = 4000,
  editGapMs = 4000,
  heartbeatMs = 20_000,
  workerTimeoutMs = 15 * 60_000,
  postingTimeoutMs = 15 * 60_000,
  backoffMaxMs = 30_000,
  streamingWaitMs = 2 * 60 * 60_000,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const watchers = new Map();
  const denied = new Map();
  let stopped = false;
  const backoff = (failures) => Math.min(backoffMaxMs, pollMs * 2 ** (failures - 1));

  async function say(chatId, text, markup) {
    return tg.call("sendMessage", { chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
  }

  /** Satu pesan per sesi yang diedit terus; bila sudah tidak ada, kirim pesan baru. */
  async function show(s, text, markup) {
    if (s.msgId) {
      try {
        await tg.call("editMessageText", { chat_id: s.chatId, message_id: s.msgId, text: text.slice(0, 4000), disable_web_page_preview: true, reply_markup: markup || kb([]) });
        return;
      } catch (err) {
        if (/not modified/i.test(err.message)) return;
        if (err.code !== 400) throw err;
      }
    }
    s.msgId = (await say(s.chatId, text, markup)).message_id;
    store.save();
  }

  // ---------- Pengaturan ----------

  const geminiLine = (g) =>
    g ? `Token Gemini terpakai: ${Number(g.tokens || 0).toLocaleString("id-ID")} · perkiraan Rp ${Math.round(g.costIdr || 0).toLocaleString("id-ID")} · API ${BILLING[g.billing] || "belum diverifikasi"}\n\n` : "";

  const engineName = (e) => (e === "potong" ? "Urus Potong" : "Urus Clip");

  function engineMenu(s, note = "") {
    return show(
      s,
      `${geminiLine(s.gemini)}Link diterima:\n${s.url}\n\nUrus Potong atau Urus Clip?\n• Urus Potong: video utuh dipotong jadi beberapa part berurutan.\n• Urus Clip: AI memilih momen terbaik jadi klip pendek.${note ? `\n\n⚠️ ${note}` : ""}`,
      kb([[btn("✂️ Urus Potong", s.sid, "e", "potong"), btn("🎬 Urus Clip", s.sid, "e", "clip")], [btn("✖ Batal", s.sid, "x")]]),
    );
  }

  function menu(s, note = "") {
    if (!s.engine) return engineMenu(s, note);
    const head = `${geminiLine(s.gemini)}${engineName(s.engine)}\n${s.url}`;
    const warn = note ? `\n\n⚠️ ${note}` : "";
    const spec = s.input && s.form[s.engine].find((f) => f.key === s.input);
    if (spec) return show(s, `${head}\n\n${promptFor(spec, s.settings)}${warn}`, kb([[btn("⬅️ Kembali", s.sid, "back")]]));
    return show(s, `${head}\n\n${summaryText(s)}\n\nKetuk pilihan untuk mengubah, lalu tekan Proses.${warn}`, settingsKeyboard(s, btn));
  }

  function update(s, note) {
    store.save();
    return menu(s, note);
  }

  /** Ambil default + daftar pilihan terbaru dari worker (mengikuti form web). */
  async function loadDefaults() {
    const d = await worker.settings();
    if (!d.form) throw new Error("Server Urus Klip belum diperbarui. Coba lagi sebentar.");
    return { settings: d.settings, form: d.form, gemini: d.gemini };
  }

  /** Sesi dari versi bot sebelumnya: diganti layar baru tanpa memulai apa pun. */
  async function upgrade(s) {
    Object.assign(s, await loadDefaults(), { ui: 2, engine: null, input: null });
    store.save();
    return engineMenu(s, "Menu bot sudah diperbarui. Pilih lagi dari sini.");
  }

  async function onSetting(s, action, a, b) {
    if (action === "eng") {
      s.engine = null;
      s.input = null;
      return update(s);
    }
    if (action === "e" && ["potong", "clip"].includes(a)) {
      if (a === "potong" && !/youtube\.com|youtu\.be/i.test(s.url)) return update(s, "Urus Potong hanya untuk link YouTube. Untuk link ini pakai Urus Clip.");
      s.engine = a;
      s.input = null;
      s.tab = tabsFor(s)[0]?.id || null;
      return update(s);
    }
    if (!s.engine) return;
    if (action === "back") {
      s.input = null;
      return update(s);
    }
    if (action === "tb") {
      s.tab = a;
      s.input = null;
      return update(s);
    }
    const spec = s.form[s.engine].find((f) => f.key === a);
    if (!spec || !applies(s, spec)) return;
    if (action === "i") {
      s.input = spec.key;
      return update(s);
    }
    if (action === "b" && spec.type === "bool") choose(s, spec, b === "1");
    else if (action === "v" && spec.choices?.[b]) choose(s, spec, spec.choices[b].value);
    else if (action === "n" && spec.quick?.includes(Number(b))) choose(s, spec, Number(b));
    else return;
    return update(s);
  }

  // ---------- Potong & kirim ----------

  function background(s, task, key = s.sid) {
    if (watchers.has(key)) return;
    const p = task()
      .catch(async (err) => {
        console.error("[bot]", err.message);
        await show(s, `❌ ${err.message}`).catch(() => {});
      })
      .finally(() => watchers.delete(key));
    watchers.set(key, p);
  }

  /**
   * Jalankan panggilan worker yang aman diulang. Gangguan sementara dicoba lagi dengan exponential backoff
   * sampai masa tenggang habis (error bertanda `exhausted`); error permanen langsung dilempar.
   */
  async function withRetry(call, { alive = () => true, onWait, graceMs = workerTimeoutMs, permanent = () => false } = {}) {
    let since = null;
    for (let failures = 1; ; failures++) {
      if (stopped || !alive()) return STOP;
      const startedAt = now();
      try {
        return await call();
      } catch (err) {
        if (stopped || !alive()) return STOP;
        if (!isTransient(err) || permanent(err)) throw err;
        since ??= startedAt;
        const left = graceMs - (now() - since);
        if (left <= 0) throw Object.assign(err, { exhausted: true });
        // Satu kali gagal belum dikabarkan supaya pesan tidak berkedip.
        if (failures >= 2) await onWait?.();
        await sleep(Math.min(backoff(failures), left));
      }
    }
  }

  /** Pesan "menunggu tersambung lagi": sekali per gangguan; gagal edit tidak menghentikan pemantauan. */
  function waitingNotice(s, { cancellable = true } = {}) {
    const notice = async () => {
      if (notice.shown) return;
      try {
        const last = s.jobId && s.lastStage ? `\nTahap terakhir: ${s.lastStage}` : "";
        await show(s, `${geminiLine(s.gemini)}${WAITING}${last}`, cancellable ? kb([[btn("✖ Batal", s.sid, "x")]]) : undefined);
        notice.shown = true;
      } catch (err) {
        console.error("[bot]", err.message);
      }
    };
    notice.shown = false;
    return notice;
  }

  /** Ambil status job sampai `done(job)` benar. Gangguan sementara ditunggu selama masa tenggang. */
  async function follow(s, stage, done, render, { timeoutMs = workerTimeoutMs, isPosting = false, defaultStage = null } = {}) {
    let lastKey = "";
    let lastEdit = -Infinity;
    let lastStage = defaultStage || s.lastStage || "Memproses video";
    const startAt = s.startedAt || now();
    while (!stopped && s.stage === stage) {
      const notice = waitingNotice(s, { cancellable: !isPosting });
      let job;
      try {
        job = await withRetry(() => worker.job(s.jobId), { alive: () => s.stage === stage, onWait: notice, graceMs: timeoutMs });
      } catch (err) {
        if (err.status === 404) {
          if (isPosting) {
            throw new Error("Status posting tidak ditemukan di worker (kemungkinan worker dimulai ulang). Cek hasil di Urus Jadwal untuk memastikan statusnya, dan jangan memicu posting ulang sebelum dicek.");
          }
          throw new Error(`Job tidak ditemukan (kemungkinan worker dimulai ulang) pada tahap "${lastStage}". Kirim link lagi untuk mencoba ulang.`);
        }
        const mins = fmtSpan(timeoutMs);
        if (isPosting) {
          const why = err.exhausted ? `Koneksi ke worker Urus Klip terputus selama ${mins}` : `Worker Urus Klip menolak pemantauan (${err.message})`;
          throw new Error(`${why} saat memantau posting (${lastStage}). Cek hasil di Urus Jadwal untuk memastikan statusnya.`);
        }
        if (!err.exhausted) throw new Error(`Worker Urus Klip menolak pemantauan pada tahap "${lastStage}": ${err.message} Job tidak dibatalkan di worker.`);
        throw Object.assign(new Error(`Worker Urus Klip tidak bisa dihubungi selama ${mins} pada tahap "${lastStage}".`), { exhausted: true, explained: true });
      }
      if (job === STOP || s.stage !== stage) return null;
      if (notice.shown) {
        // Tersambung lagi: tampilkan progres terbaru tanpa menunggu jeda edit.
        lastKey = "";
        lastEdit = -Infinity;
      }
      if (job) {
        if (isPosting) {
          if (job.posting) {
            lastStage = `Menjadwalkan klip ${job.posting.done}/${job.posting.total}`;
          }
        } else if (job.stage) {
          lastStage = job.stage;
          s.lastStage = lastStage;
        }
        if (done(job)) return job;
        const { text, markup, key } = render(job, Math.max(0, Math.floor((now() - startAt) / 1000)));
        const compareKey = key ?? text.replace(/^Waktu berjalan:.*$/gm, "").trim();
        const elapsedSinceEdit = now() - lastEdit;
        const shouldEdit = (compareKey !== lastKey && elapsedSinceEdit >= editGapMs) || (heartbeatMs > 0 && elapsedSinceEdit >= heartbeatMs);
        if (shouldEdit) {
          try {
            await show(s, text, markup);
            lastKey = compareKey;
          } catch (err) {
            console.error("[bot]", err.message);
          }
          lastEdit = now();
        }
      }
      await sleep(pollMs);
    }
    return null;
  }

  /**
   * Potong/kirim di latar dengan status akhir yang konsisten: masa tenggang habis -> "lost"
   * (job yang sama bisa dipantau lagi), error permanen -> "done".
   */
  function monitor(s, task) {
    return task().catch(async (err) => {
      if (!["running", "sending"].includes(s.stage)) throw err;
      if (!err.exhausted) {
        s.stage = "done";
        store.save();
        throw err;
      }
      const reason = !err.explained
        ? `Worker Urus Klip tidak bisa dihubungi selama ${fmtSpan(workerTimeoutMs)} saat mengambil klip.`
        : err.message;
      s.lostFrom = s.stage;
      s.stage = "lost";
      store.save();
      await show(
        s,
        `${geminiLine(s.gemini)}❌ ${reason}\n\nJob tidak dibatalkan di worker dan mungkin tetap selesai. Tekan "Cek lagi" untuk melanjutkan job yang sama (mengirim link baru akan merender ulang).`,
        kb([[btn("🔄 Cek lagi", s.sid, "re")], [btn("✖ Batal", s.sid, "x")]]),
      );
    });
  }

  const watchJob = (s) => background(s, () => monitor(s, () => watchCut(s)));
  const sendJob = (s) => background(s, () => monitor(s, () => sendClips(s)));

  async function watchCut(s) {
    let shownPct = 0;
    const job = await follow(
      s,
      "running",
      (j) => !["queued", "running"].includes(j.status),
      (j, localElapsedSec) => {
        const rawPct = Math.max(0, Math.min(99, Math.round(Number(j.percent) || 0)));
        shownPct = Math.max(shownPct, rawPct);
        const stageText = String(j.stage || "Memproses video...").trim();
        const elapsed = Number.isFinite(j.elapsedSec) && j.elapsedSec !== null ? j.elapsedSec : localElapsedSec;
        const content = `${geminiLine(s.gemini)}⏳ ${stageText}\n${bar(shownPct)} ${shownPct}%`;
        return {
          key: content,
          text: `${content}\nWaktu berjalan: ${fmtElapsed(elapsed)}`,
          markup: kb([[btn("✖ Batal", s.sid, "x")]]),
        };
      },
    );
    if (!job) return;
    if (job.status !== "done") {
      s.stage = "done";
      store.save();
      if (job.status === "cancelled") return show(s, `${geminiLine(s.gemini)}Dibatalkan.`);
      const last = s.lastStage ? ` (tahap terakhir: ${s.lastStage})` : "";
      const errMsg = String(job.error || "proses klip gagal.").trim();
      const hint = /kirim link lagi/i.test(errMsg) ? "" : "\n\nKirim link lagi untuk mencoba ulang.";
      return show(s, `${geminiLine(s.gemini)}❌ Gagal${last}: ${errMsg}${hint}`);
    }
    s.stage = "sending";
    store.save();
    await sendClips(s, job);
  }

  /** Klip sudah terkirim sebelum versi lengkap selesai: kabari link atau kegagalannya. */
  function followStreaming(s) {
    background(
      s,
      async () => {
        const deadline = now() + streamingWaitMs;
        let failures = 0;
        while (!stopped && s.awaitStreaming && now() < deadline) {
          let job = null;
          try {
            job = await worker.job(s.jobId);
            failures = 0;
          } catch (err) {
            if ([401, 403, 404].includes(err.status)) break;
            failures += 1;
          }
          if (job && job.streamingStatus !== "saving") {
            if (job.streamingLink) await say(s.chatId, `🔗 Versi lengkap sudah tersimpan:\n${job.streamingLink}`);
            else if (job.warning) await say(s.chatId, `⚠️ ${job.warning}`);
            break;
          }
          await sleep(failures ? backoff(failures) : pollMs);
        }
        if (stopped) return;
        s.awaitStreaming = false;
        store.save();
      },
      `stream:${s.sid}`,
    );
  }

  /** Klip yang gagal/tidak pasti terkirim; hanya dikirim ulang atas permintaan pengguna. */
  const unsent = (s) => [...(s.failed || []), ...(s.unsure || [])].filter((id) => !s.sent.includes(id));

  async function sendClips(s, job) {
    const alive = () => s.stage === "sending";
    if (!job) {
      job = await withRetry(() => worker.job(s.jobId), { alive, onWait: waitingNotice(s) });
      if (job === STOP) return;
    }
    s.failed ||= [];
    s.unsure ||= [];
    // Bot berhenti di tengah sendVideo: klip itu mungkin sudah sampai, jadi tidak dikirim ulang otomatis.
    if (s.sending) {
      if (!s.sent.includes(s.sending)) {
        s.unsure.push(s.sending);
        const at = job.clips.findIndex((c) => c.id === s.sending);
        await say(s.chatId, `⚠️ Pengiriman klip ${at + 1} terputus, jadi belum pasti sampai. Cek chat ini sebelum mengirim ulang.`).catch((err) => console.error("[bot]", err.message));
      }
      s.sending = null;
      store.save();
    }
    const total = job.clips.length;
    await show(s, `${geminiLine(s.gemini)}✅ ${total} klip siap. Mengirim ke chat…`).catch((err) => console.error("[bot]", err.message));
    for (const [i, clip] of job.clips.entries()) {
      if (stopped || !alive()) return;
      if (s.sent.includes(clip.id) || s.failed.includes(clip.id) || s.unsure.includes(clip.id) || !allow.has(s.userId)) continue;
      const progress = () => show(s, `${geminiLine(s.gemini)}📤 Mengirim klip ${i + 1}/${total}…`).catch((err) => console.error("[bot]", err.message));
      await progress();
      const file = path.join(tmpDir, `urus-klip-${s.sid}-${i + 1}.mp4`);
      let uploading = false;
      try {
        const notice = waitingNotice(s);
        const size = await withRetry(() => worker.download(s.jobId, clip.id, file), { alive, onWait: notice });
        if (size === STOP) return;
        if (notice.shown) await progress();
        s.sending = clip.id;
        store.save();
        uploading = true;
        if (size > UPLOAD_MAX) await say(s.chatId, `Klip ${i + 1} terlalu besar untuk dikirim lewat Telegram (${Math.round(size / 1048576)} MB), tetapi tetap bisa diposting.\n\n${clip.caption}`);
        else await tg.sendVideo({ chatId: s.chatId, filePath: file, fileName: `klip-${i + 1}.mp4`, caption: clip.caption });
        s.sent.push(clip.id);
      } catch (err) {
        if (err.exhausted) throw err;
        console.error("[bot]", err.message);
        // Ditolak Telegram (4xx) = pasti tidak terkirim; selain itu saat mengunggah = tidak pasti.
        const uncertain = uploading && !(err.code >= 400 && err.code < 500);
        (uncertain ? s.unsure : s.failed).push(clip.id);
        const what = uncertain ? "belum pasti terkirim" : "belum bisa dikirim";
        await say(s.chatId, `Klip ${i + 1} ${what} (${err.message}), tetapi tetap bisa diposting.`).catch(() => {});
      } finally {
        fs.rmSync(file, { force: true });
      }
      s.sending = null;
      store.save();
    }
    if (!allow.has(s.userId)) return;
    if (job.streamingStatus === "saving") {
      s.awaitStreaming = true;
      followStreaming(s);
    } else if (job.warning) await say(s.chatId, `⚠️ ${job.warning}`).catch((err) => console.error("[bot]", err.message));
    s.stage = "pick";
    s.msgId = null; // pemilih akun muncul di bawah klip
    s.selected = [];
    s.page = 0;
    s.filter = "semua";
    try {
      s.accounts = await worker.accounts();
    } catch (err) {
      s.accounts = [];
      s.note = err.message;
    }
    store.save();
    await picker(s);
  }

  // ---------- Akun & posting ----------

  const visible = (s) => s.accounts.map((a, i) => ({ ...a, i })).filter((a) => s.filter === "semua" || a.platform === s.filter);

  function picker(s) {
    const missing = unsent(s).length;
    const resend = missing ? [[btn(`📤 Kirim ulang ${missing} klip yang belum terkirim`, s.sid, "resend")]] : [];
    if (!s.accounts.length) {
      return show(s, `Daftar akun belum bisa diambil. ${s.note || ""}`.trim(), kb([[btn("🔄 Muat ulang akun", s.sid, "acc")], ...resend, [btn("✖ Batal", s.sid, "x")]]));
    }
    const list = visible(s);
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    s.page = Math.min(Math.max(0, s.page), pages - 1);
    const platforms = ["semua", ...new Set(s.accounts.map((a) => a.platform))];
    const rows = chunk(platforms.map((p) => btn(`${s.filter === p ? "• " : ""}${p}`, s.sid, "f", p)), 3);
    for (const a of list.slice(s.page * PAGE, (s.page + 1) * PAGE)) {
      rows.push([btn(`${s.selected.includes(a.id) ? "✅" : "⬜"} ${a.name} · ${a.platform}`.slice(0, 60), s.sid, "t", a.i)]);
    }
    if (pages > 1) rows.push([btn("◀️", s.sid, "p", s.page - 1), btn(`${s.page + 1}/${pages}`, s.sid, "noop"), btn("▶️", s.sid, "p", s.page + 1)]);
    rows.push([btn("Pilih semua di daftar", s.sid, "all"), btn("Kosongkan", s.sid, "none")]);
    rows.push([btn("🚀 Posting sekarang", s.sid, "m", "now")], [btn("🗓️ Jadwalkan otomatis", s.sid, "m", "auto")], ...resend, [btn("✖ Batal", s.sid, "x")]);
    return show(s, `Pilih akun Urus Jadwal (bisa lebih dari satu). Terpilih: ${s.selected.length} dari ${s.accounts.length}.`, kb(rows));
  }

  function confirmScreen(s) {
    const chosen = s.accounts.filter((a) => s.selected.includes(a.id));
    const names = chosen.slice(0, 15).map((a) => `• ${a.name} (${a.platform})`).join("\n");
    const more = chosen.length > 15 ? `\n…dan ${chosen.length - 15} akun lain` : "";
    const action = s.mode === "now" ? "Posting sekarang (dijadwalkan sekitar 5 menit lagi)" : "Jadwalkan otomatis";
    return show(s, `${action} ke ${chosen.length} akun:\n${names}${more}\n\nLanjutkan?`, kb([[btn("Ya, lanjutkan", s.sid, "yes")], [btn("⬅️ Kembali", s.sid, "acc")], [btn("✖ Batal", s.sid, "x")]]));
  }

  async function watchPosting(s) {
    let job;
    try {
      job = await follow(
        s,
        "posting",
        (j) => !j.posting || j.posting.status === "done",
        (j) => ({ text: `📤 Menjadwalkan klip ${j.posting.done}/${j.posting.total}…` }),
        { timeoutMs: postingTimeoutMs, isPosting: true, defaultStage: "Menjadwalkan klip" },
      );
    } catch (err) {
      s.stage = "done";
      store.save();
      await show(s, `⚠️ ${err.message}`).catch(() => {});
      return;
    }
    if (!job) return;
    const p = job.posting;
    const uncertain = s.postUncertain;
    s.postUncertain = false;
    if (!p) {
      s.stage = "pick";
      store.save();
      if (!uncertain) return picker(s);
      return show(s, "⚠️ Permintaan posting tidak tercatat di worker, jadi belum ada yang dijadwalkan. Silakan pilih akun dan konfirmasi lagi.", kb([[btn("⬅️ Pilih akun", s.sid, "acc")]]));
    }
    // Sudah pernah posting: catatan di worker bisa jadi milik permintaan sebelumnya.
    const stale = uncertain && s.postedBefore;
    s.postedBefore = true;
    const lines = p.accounts.slice(0, 40).map((a) => {
      const mark = a.ok ? "✅" : a.needsCheck ? "⚠️" : "❌";
      return `${mark} ${a.name} (${a.platform}): ${a.scheduled} klip${a.error ? ` — ${a.error}` : ""}`;
    });
    const times = [...new Set(p.accounts.flatMap((a) => a.times))].sort().slice(0, 15).map((t) => `${t.slice(8, 10)}/${t.slice(5, 7)} ${t.slice(11, 16)}`);
    const result = p.dryRun ? "UJI COBA: tidak ada yang dikirim ke ManyPage." : "Selesai.";
    const head = stale ? `⚠️ Koneksi terputus saat mengirim permintaan. Ini catatan terakhir worker; cek Urus Jadwal sebelum mengulang.\n${result}` : result;
    const retry = !stale && p.accounts.some((a) => a.failed) && !p.accounts.some((a) => a.needsCheck);
    s.stage = retry ? "pick" : "done";
    store.save();
    await show(
      s,
      `${head}\n${lines.join("\n")}${times.length ? `\n\nJadwal (WIB): ${times.join(", ")}` : ""}${p.error ? `\n\n${p.error}` : ""}`,
      retry ? kb([[btn("🔁 Pilih akun lagi", s.sid, "acc")]]) : undefined,
    );
  }

  async function confirmPost(s) {
    // Ubah tahap dulu: ketukan ganda tidak memposting dua kali.
    s.stage = "posting";
    store.save();
    await show(s, "📤 Menjadwalkan…");
    try {
      await worker.post(s.jobId, { channelIds: s.selected, mode: s.mode, confirmed: true, ...(dryRun ? { dryRun: true } : {}) });
    } catch (err) {
      // Jangan diulang otomatis. Jawaban jelas dari worker = ditolak; putus di jalan = pantau statusnya dulu.
      if (err.fromWorker || !isTransient(err)) {
        s.stage = "pick";
        store.save();
        return show(s, `❌ ${err.message}`, kb([[btn("⬅️ Pilih akun", s.sid, "acc")]]));
      }
      s.postUncertain = true;
      store.save();
    }
    background(s, () => watchPosting(s));
  }

  async function startCut(s) {
    s.stage = "running";
    s.input = null;
    s.jobId = null;
    s.cancelPending = false;
    s.startedAt = now();
    s.lastStage = "Menunggu antrean";
    store.save();
    await show(s, `${geminiLine(s.gemini)}⏳ Menunggu antrean…`).catch((err) => console.error("[bot]", err.message));
    // Di latar supaya update Telegram lain (termasuk Batal) tetap diproses selagi menunggu worker.
    background(s, () => launch(s));
  }

  /** Mulai job dengan requestId yang sama di setiap percobaan, lalu pantau. */
  async function launch(s) {
    let job;
    try {
      const settings = Object.fromEntries(engineKeys(s).map((k) => [k, s.settings[k]]));
      const notice = waitingNotice(s);
      job = await withRetry(() => worker.start({ url: s.url, engine: s.engine, settings, requestId: `bot-${s.sid}`, simpanDefault: false }), {
        // Batal saat jawaban start belum diterima: tetap cari ID job-nya supaya bisa dibatalkan.
        alive: () => s.stage === "running" || s.cancelPending,
        onWait: () => (s.stage === "running" ? notice() : null),
        // 429 dari worker sendiri = antrean penuh, langsung dikabarkan.
        permanent: (err) => err.status === 429 && err.fromWorker,
      });
    } catch (err) {
      if (s.stage !== "running") {
        console.error("[bot]", err.message);
        s.cancelPending = false;
        return store.save();
      }
      s.stage = "menu";
      store.save();
      const why = err.exhausted
        ? `Worker Urus Klip tidak bisa dihubungi selama ${fmtSpan(workerTimeoutMs)} saat memulai job. "Coba lagi" aman: job yang sudah diterima worker tidak digandakan.`
        : err.message;
      return show(s, `❌ ${why}`, kb([[btn("🔁 Coba lagi", s.sid, "go")], [btn("✖ Batal", s.sid, "x")]]));
    }
    if (job === STOP) return;
    s.jobId = job.id;
    store.save();
    if (s.stage !== "running") {
      if (s.cancelPending) sendCancel(s);
      return;
    }
    await monitor(s, () => watchCut(s));
  }

  /** Pembatalan atas permintaan pengguna: diulang sampai worker menerimanya. */
  function sendCancel(s) {
    background(
      s,
      async () => {
        try {
          const done = await withRetry(() => worker.cancel(s.jobId), {
            onWait: () => show(s, "Dibatalkan. Worker sedang tidak terhubung; pembatalan dikirim begitu tersambung.").catch((err) => console.error("[bot]", err.message)),
          });
          if (done === STOP) return;
          await show(s, "Dibatalkan.");
        } catch (err) {
          console.error("[bot]", err.message);
          const why = err.exhausted ? `worker tidak bisa dihubungi selama ${fmtSpan(workerTimeoutMs)}` : err.message;
          await show(s, `Pemantauan dihentikan, tetapi pembatalan belum diterima worker (${why}).`).catch(() => {});
        }
        s.cancelPending = false;
        store.save();
      },
      `cancel:${s.sid}`,
    );
  }

  async function cancel(s) {
    if (s.stage === "posting") return;
    const starting = s.stage === "running" && !s.jobId;
    s.stage = "done";
    s.input = null;
    s.cancelPending = Boolean(s.jobId) || starting;
    store.save();
    await show(s, "Dibatalkan.").catch((err) => console.error("[bot]", err.message));
    if (s.jobId) sendCancel(s);
  }

  // ---------- Masukan dari Telegram ----------

  async function deny(chatId, userId) {
    if (now() - (denied.get(userId) || 0) < 60 * 60_000) return;
    if (denied.size > 500) denied.clear();
    denied.set(userId, now());
    await say(chatId, DENIED);
  }

  async function onMessage(message) {
    const from = message.from;
    const chatId = message.chat?.id;
    if (!from || from.is_bot || message.chat?.type !== "private") return;
    const text = String(message.text || "").trim();
    const who = { userId: String(from.id), username: from.username || "", name: [from.first_name, from.last_name].filter(Boolean).join(" ") };

    const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/);
    if (start?.[1]) {
      if ((await worker.pair({ ...who, code: start[1] })).paired) {
        allow.add(who.userId);
        return say(chatId, "✅ Akun Telegram ini sudah dipasangkan. Kirim link video YouTube atau Google Drive.");
      }
    }
    if (!(await allow.check(who))) return deny(chatId, who.userId);

    if (start) return say(chatId, "Kirim link video YouTube atau Google Drive. Saya potong jadi klip, kirim ke chat ini, lalu kamu pilih akunnya.");
    if (/^\/(help|bantuan)/.test(text)) return say(chatId, "Kirim link YouTube / Google Drive → Urus Potong atau Urus Clip → centang pengaturan → Proses → pilih akun → Posting sekarang atau Jadwalkan otomatis.\n\n/pengaturan untuk melihat default.");
    if (/^\/pengaturan/.test(text)) {
      const d = await worker.settings();
      const of = (engine) => `${engineName(engine)}\n${summaryText({ engine, form: d.form, settings: d.settings })}`;
      return say(chatId, `${geminiLine(d.gemini)}Default (mengikuti form web / panel Urus Klip):\n\n${of("clip")}\n\n${of("potong")}`);
    }

    const link = text.match(LINK_RE)?.[0];
    if (link) {
      const d = await loadDefaults();
      for (const old of store.all()) if (old.userId === who.userId) old.input = null;
      const s = store.create({ chatId, userId: who.userId, url: link, ...d, ui: 2, engine: null, tab: null, stage: "menu", msgId: null, sent: [], selected: [], accounts: [] });
      return menu(s);
    }

    const waiting = store.all().filter((s) => s.userId === who.userId && s.ui === 2 && s.input && s.stage === "menu").pop();
    if (waiting && text && !text.startsWith("/")) {
      const spec = waiting.form[waiting.engine].find((f) => f.key === waiting.input);
      await tg.call("deleteMessage", { chat_id: chatId, message_id: message.message_id }).catch(() => {});
      const parsed = parseInput(spec, text);
      if (parsed.error) return menu(waiting, parsed.error);
      choose(waiting, spec, parsed.value);
      waiting.input = null;
      return update(waiting);
    }
    return say(chatId, "Kirim link video YouTube atau Google Drive.");
  }

  async function onCallback(query) {
    const answer = (text) => tg.call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => {});
    const from = query.from;
    if (!from || !(await allow.check({ userId: String(from.id), username: from.username || "", name: from.first_name || "" }))) return answer();
    const [prefix, sid, action, a, b] = String(query.data || "").split(":");
    const s = prefix === PREFIX ? store.get(sid) : null;
    if (!s || s.userId !== String(from.id)) return answer(EXPIRED);
    await answer();
    if (action === "noop") return;
    if (action === "x") return cancel(s);
    if (s.stage === "lost") {
      if (action !== "re") return;
      s.stage = s.lostFrom;
      store.save();
      await show(s, `${geminiLine(s.gemini)}🔄 Menghubungi worker…`, kb([[btn("✖ Batal", s.sid, "x")]])).catch((err) => console.error("[bot]", err.message));
      return s.stage === "sending" ? sendJob(s) : watchJob(s);
    }
    if (s.stage === "menu") {
      if (s.ui !== 2) return upgrade(s);
      if (action === "go") return s.engine ? startCut(s) : engineMenu(s);
      return onSetting(s, action, a, b);
    }
    if (s.stage === "pick" || s.stage === "confirm") {
      if (action === "resend") {
        if (!unsent(s).length) return;
        s.failed = [];
        s.unsure = [];
        s.stage = "sending";
        s.msgId = null;
        store.save();
        return sendJob(s);
      }
      if (action === "yes" && s.stage === "confirm") return confirmPost(s);
      if (action === "m" && ["now", "auto"].includes(a)) {
        if (!s.selected.length) return say(s.chatId, "Pilih minimal satu akun dulu.");
        s.mode = a;
        s.stage = "confirm";
        store.save();
        return confirmScreen(s);
      }
      s.stage = "pick";
      if (action === "t" && s.accounts[a]) {
        const id = s.accounts[a].id;
        s.selected = s.selected.includes(id) ? s.selected.filter((x) => x !== id) : [...s.selected, id];
      } else if (action === "f") {
        s.filter = a;
        s.page = 0;
      } else if (action === "p") s.page = Number(a) || 0;
      else if (action === "all") s.selected = [...new Set([...s.selected, ...visible(s).map((x) => x.id)])];
      else if (action === "none") s.selected = [];
      else if (action === "acc" && !s.accounts.length) s.accounts = await worker.accounts();
      store.save();
      return picker(s);
    }
    return say(s.chatId, EXPIRED);
  }

  async function handleUpdate(update) {
    try {
      if (update.message) await onMessage(update.message);
      else if (update.callback_query) await onCallback(update.callback_query);
    } catch (err) {
      console.error("[bot]", err.message);
      const chat = update.message?.chat || update.callback_query?.message?.chat;
      const uid = String((update.message || update.callback_query)?.from?.id || "");
      if (chat?.type === "private" && allow.has(uid)) await say(chat.id, `❌ ${err.message}`).catch(() => {});
    }
  }

  /** Setelah restart: lanjutkan pemantauan dan pengiriman yang terputus. */
  function resume() {
    for (const s of store.all()) {
      if (s.stage === "running") {
        if (s.jobId) watchJob(s);
        else background(s, () => launch(s));
      }
      if (s.cancelPending && s.stage === "done") {
        if (s.jobId) sendCancel(s);
        else background(s, () => launch(s));
      }
      if (s.awaitStreaming) followStreaming(s);
      if (s.stage === "sending") sendJob(s);
      else if (s.stage === "posting") background(s, () => watchPosting(s));
    }
  }

  async function idle() {
    while (watchers.size) await Promise.allSettled([...watchers.values()]);
  }

  return { handleUpdate, resume, idle, stop: () => (stopped = true) };
}

/** Daftar izin dari panel; entri @username diikat ke user ID lewat worker pada pesan pertama. */
export function createAllowList(worker) {
  let users = [];
  return {
    update(list) {
      users = Array.isArray(list) ? list.map((u) => ({ ...u })) : [];
    },
    add(userId) {
      if (!users.some((u) => u.userId === userId)) users.push({ userId, username: null });
    },
    has: (userId) => users.some((u) => u.userId === String(userId)),
    size: () => users.length,
    async check({ userId, username, name }) {
      if (users.some((u) => u.userId === userId)) return true;
      const entry = username && users.find((u) => !u.userId && u.username?.toLowerCase() === username.toLowerCase());
      if (!entry) return false;
      if (!(await worker.bind({ userId, username, name })).allowed) return false;
      entry.userId = userId;
      return true;
    },
  };
}
