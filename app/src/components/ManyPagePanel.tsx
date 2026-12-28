"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { createManyPageDraft, fetchClipCaption, fetchManyPageChannels, fetchManyPageStatus, prepareManyPage, scheduleManyPage } from "@/lib/api";
import type { ManyPagePrefill } from "@/lib/chat";
import type { ConfirmDialogConfig, JobRecord, ManyPageChannel, ManyPagePrepared, ManyPageStatus } from "@/lib/types";
import type { PotongJob } from "@/lib/potong-types";

const field =
  "w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]";
const btn =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[#EADAC9] px-3 py-2 text-xs font-semibold hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:hover:bg-[#3E2723]";

export function ManyPagePanel({
  job,
  potongJob = null,
  request,
  requestConfirm,
  onFilesHeld,
  onFileRemoved,
}: {
  job: JobRecord | null;
  potongJob?: PotongJob | null;
  /** Isian dari chat; objek baru = permintaan baru. */
  request: ManyPagePrefill | null;
  requestConfirm: (c: ConfirmDialogConfig) => void;
  onFilesHeld: (jobId: string) => void;
  onFileRemoved: (jobId: string, clipId: string, jobExpired: boolean) => void;
}) {
  const [status, setStatus] = useState<ManyPageStatus | null>(null);
  const [channels, setChannels] = useState<ManyPageChannel[]>([]);
  const [clipId, setClipId] = useState("");
  const [caption, setCaption] = useState("");
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [postTime, setPostTime] = useState("");
  const [prepared, setPrepared] = useState<ManyPagePrepared | null>(null);
  const [draftId, setDraftId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  const clips = potongJob
    ? (potongJob.status === "done" ? potongJob.parts : []).map((p) => ({
        id: p.filename,
        title: `${p.fullLabel || `Part ${p.index}`} · ${p.rangeFormatted}`,
        fileAvailable: true,
      }))
    : (job?.renderedClips || []).filter((c) => c.fileAvailable !== false);
  const activeClipId = clips.some((c) => c.id === clipId) ? clipId : clips[0]?.id || "";
  const sourceJobId = potongJob?.id || job?.id || "";

  const fail = (e: unknown) => setMsg({ tone: "err", text: e instanceof Error ? e.message : "ManyPage gagal." });
  // Isian berubah: ringkasan & draft lama tidak lagi mewakili form.
  const resetPlan = () => {
    setPrepared(null);
    setDraftId("");
    setMsg(null);
  };

  const refresh = useCallback(async () => {
    setStatus(null);
    try {
      const st = await fetchManyPageStatus();
      setStatus(st);
      setChannels(st.connected ? (await fetchManyPageChannels()).channels : []);
    } catch (e) {
      setStatus({ ok: false, connected: false, dryRun: true, channelCount: null, error: e instanceof Error ? e.message : "Worker tidak terjangkau." });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    setClipId("");
    setCaption("");
    setPrepared(null);
    setDraftId("");
    setMsg(null);
  }, [job?.id, potongJob?.id]);

  useEffect(() => {
    if (!sourceJobId || !activeClipId) return;
    let cancelled = false;
    fetchClipCaption({
      jobId: sourceJobId,
      clipId: activeClipId,
      ...(potongJob ? { source: "potong" as const, filename: activeClipId } : {}),
    })
      .then((packed) => {
        if (!cancelled && packed.caption) setCaption(packed.caption);
      })
      .catch((e) => {
        if (!cancelled) setMsg({ tone: "err", text: e instanceof Error ? e.message : "Caption belum siap." });
      });
    return () => {
      cancelled = true;
    };
  }, [sourceJobId, activeClipId, potongJob]);

  const prepare = async (input: { clipId: string; caption: string; channelIds: string[]; postTime: string }) => {
    if (!sourceJobId || !input.clipId) {
      setMsg({ tone: "err", text: potongJob ? "Selesaikan pemotongan dulu sebelum menyiapkan pengiriman." : "Render klip dulu sebelum menyiapkan pengiriman." });
      return;
    }
    setBusy(true);
    resetPlan();
    try {
      const res = await prepareManyPage({
        jobId: sourceJobId,
        ...input,
        postTime: input.postTime || undefined,
        ...(potongJob ? { source: "potong" as const, filename: input.clipId, title: clips.find((c) => c.id === input.clipId)?.title } : {}),
      });
      setPrepared(res);
      if (res.filesHeld) onFilesHeld(sourceJobId);
      setMsg({
        tone: "ok",
        text: `Payload valid. Belum ada draft atau jadwal.${res.filesHeld ? " Hapus otomatis 60 detik untuk job ini dibatalkan agar videonya tetap ada." : ""}`,
      });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!request) return;
    const next = {
      clipId: request.clipId && clips.some((c) => c.id === request.clipId) ? request.clipId : activeClipId,
      caption: request.caption ?? caption,
      channelIds: request.channelIds?.filter((id) => channels.some((c) => c.id === id)) ?? channelIds,
      postTime: request.postTime?.slice(0, 16) ?? postTime,
    };
    setClipId(next.clipId);
    setCaption(next.caption);
    setChannelIds(next.channelIds);
    setPostTime(next.postTime);
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    prepare(next);
    // Hanya dipicu oleh permintaan baru dari chat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const askDraft = () => {
    if ((!job && !potongJob) || !prepared) return;
    const s = prepared.summary;
    requestConfirm({
      title: "Buat draft di ManyPage?",
      message: `Draft video "${s.title}" akan disimpan di akun ManyPage. Tidak dijadwalkan dan tidak dipublikasikan.`,
      confirmLabel: "Ya, Buat Draft",
      onConfirm: async () => {
        setBusy(true);
        try {
          const res = await createManyPageDraft({
            jobId: s.jobId,
            clipId: s.clipId,
            caption: s.caption,
            ...(potongJob ? { source: "potong" as const, filename: s.clipId, title: s.title } : {}),
          });
          setDraftId(res.draftId);
          setMsg({ tone: "ok", text: "Draft dibuat. Belum dijadwalkan." });
        } catch (e) {
          fail(e);
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const askSchedule = () => {
    const names = channels.filter((c) => channelIds.includes(c.id)).map((c) => `${c.name} (${c.platformType})`);
    requestConfirm({
      title: "Jadwalkan posting sungguhan?",
      message: `Draft ini akan dijadwalkan pada ${postTime.replace("T", " ")} WIB ke: ${names.join(", ")}. Setelah berhasil, file video klip ini langsung dihapus dari Urus Klip (ManyPage menyimpan salinannya).`,
      confirmLabel: "Ya, Jadwalkan",
      tone: "danger",
      onConfirm: async () => {
        setBusy(true);
        try {
          const res = await scheduleManyPage({ draftId, channelIds, postTime });
          if (res.fileRemoved) onFileRemoved(res.jobId, res.clipId, res.jobExpired);
          setDraftId("");
          setPrepared(null);
          setMsg({
            tone: "ok",
            text: `Posting berhasil dijadwalkan di ManyPage.${res.fileRemoved ? " File video klip sudah dihapus dari Urus Klip; riwayat tetap tersimpan." : ""}`,
          });
        } catch (e) {
          fail(e);
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <section
      ref={sectionRef}
      data-testid="manypage-panel"
      className="mt-5 scroll-mt-20 rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-bold">
          <Send className="h-4 w-4 shrink-0 text-[#A66E43]" /> Kirim ke ManyPage
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="manypage-status"
            className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
              status?.connected
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
            }`}
          >
            {!status ? "Mengecek..." : status.connected ? `Terhubung · ${status.channelCount ?? channels.length} channel` : "Tidak terhubung"}
          </span>
          <button type="button" onClick={refresh} className={btn}>
            <RefreshCw className="h-3.5 w-3.5" /> Cek ulang
          </button>
        </div>
      </div>
      {status && !status.connected && <p className="mt-2 break-words text-xs text-red-700 dark:text-red-300">{status.error}</p>}

      {status?.connected && (
        <div className="mt-3 space-y-3">
          {clips.length === 0 ? (
            <p className="text-sm text-[#6D4C41] dark:text-[#D7B48C]">{potongJob ? "Belum ada part hasil potong untuk dikirim." : "Belum ada klip hasil render untuk dikirim."}</p>
          ) : (
            <select
              aria-label={potongJob ? "Part yang dikirim" : "Klip yang dikirim"}
              value={activeClipId}
              onChange={(e) => {
                setClipId(e.target.value);
                resetPlan();
              }}
              className={field}
            >
              {clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
          <textarea
            aria-label="Caption"
            value={caption}
            onChange={(e) => {
              setCaption(e.target.value);
              resetPlan();
            }}
            maxLength={2200}
            rows={3}
            placeholder="Caption (kosong = judul klip)"
            className={field}
          />
          <fieldset className="max-h-40 overflow-y-auto rounded-xl border border-[#EADAC9] p-2 dark:border-[#533B32]">
            <legend className="px-1 text-xs font-semibold">Channel · {channelIds.length} dipilih</legend>
            <input
              type="search"
              aria-label="Cari channel"
              placeholder="Cari nama atau platform..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={`${field} mb-1`}
            />
            {channels.filter((c) => `${c.name} ${c.platformType}`.toLowerCase().includes(query.trim().toLowerCase())).map((c) => (
              <label key={c.id} className="flex items-center gap-2 py-1 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-[#6D4C41]"
                  disabled={!c.isConnected}
                  checked={channelIds.includes(c.id)}
                  onChange={(e) => {
                    setChannelIds((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)));
                    setPrepared(null);
                  }}
                />
                <span className="min-w-0 break-words">
                  {c.name} · {c.platformType}
                  {c.isConnected ? "" : " (terputus)"}
                </span>
              </label>
            ))}
          </fieldset>
          <label className="block text-xs font-semibold">
            Waktu posting (WIB)
            <input type="datetime-local" value={postTime} onChange={(e) => setPostTime(e.target.value)} className={`${field} mt-1`} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !activeClipId}
              onClick={() => prepare({ clipId: activeClipId, caption, channelIds, postTime })}
              className={btn}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Siapkan pengiriman
            </button>
            <button type="button" disabled={busy || !prepared || Boolean(draftId)} onClick={askDraft} className={btn}>
              Buat Draft
            </button>
            <button type="button" disabled={busy || !draftId || !channelIds.length || !postTime} onClick={askSchedule} className={btn}>
              Jadwalkan
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p role="status" className={`mt-2 break-words text-xs ${msg.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>
          {msg.text}
        </p>
      )}
    </section>
  );
}
