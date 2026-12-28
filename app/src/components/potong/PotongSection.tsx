"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { CheckCircle2, Cookie, Scissors, Settings2, UploadCloud, XCircle, Youtube } from "lucide-react";
import { ensureStreamingLink, fetchGeminiUsage } from "@/lib/api";
import { costUnknown, formatCount, formatIdr, type GeminiUsage } from "@/lib/gemini-cost";
import {
  deleteAllPotongJobs,
  deletePotongJob,
  fetchPotongHealth,
  fetchPotongJob,
  fetchPotongJobs,
  fetchPotongVideoInfo,
  isPotongNotFound,
  resolvePotongAssetUrl,
  startPotongYouTubeSplit,
  uploadAndSplitPotongVideo,
} from "@/lib/potong-api";
import { computeDeadline, MSG_DELIVERED, MSG_EXPIRED } from "@/lib/potong-autodelete";
import { describePotongSettings, minutesToSeconds, pickValidParts } from "@/lib/potong-chat";
import {
  DEFAULT_POTONG_SETTINGS,
  isPotongQuality,
  normalizePotongSettings,
  parseYouTubeId,
  planSegments,
  type PotongQuality,
  type PotongSettings,
} from "@/lib/potong-segments";
import type { PotongJob, PotongSplitPayload, PotongVideoInfo } from "@/lib/potong-types";
import type { ChatAction, ManyPagePrefill } from "@/lib/chat";
import type { ConfirmDialogConfig, CookiesStatus } from "@/lib/types";
import { DurationSelector } from "./DurationSelector";
import { HistoryPanel } from "./HistoryPanel";
import { JobResultsGrid } from "./JobResultsGrid";
import { LocalUploadTab } from "./LocalUploadTab";
import { ProgressTracker } from "./ProgressTracker";
import { YouTubeTab } from "./YouTubeTab";

const SETTINGS_KEY = "urus-klip-potong-settings";

export interface PotongChatState {
  segmentSeconds: number;
  quality: PotongQuality;
  busy: boolean;
  youtube: { url: string; title?: string; durationSec?: number; plannedPartCount: number };
  job: { id: string; title: string; status: string; percent: number; parts: { index: number; range: string; filename: string }[] } | null;
  selectedParts: number[];
}

export interface PotongHandle {
  getChatState: () => PotongChatState;
  getActiveJob: () => PotongJob | null;
  getSelectedParts: () => number[];
  applyChatActions: (actions: ChatAction[]) => Promise<string[]>;
}

export const PotongSection = forwardRef<
  PotongHandle,
  {
    cookies: CookiesStatus | null;
    requestConfirm: (c: ConfirmDialogConfig) => void;
    onOpenCookies: () => void;
    onOpenManyPage: (prefill?: ManyPagePrefill | null) => void;
    onSchedulePart: (job: PotongJob, partIndex: number) => Promise<void>;
  }
>(function PotongSection({ cookies, requestConfirm, onOpenCookies, onOpenManyPage, onSchedulePart }, ref) {
  const [settings, setSettings] = useState<PotongSettings>(DEFAULT_POTONG_SETTINGS);
  const [settingsDraft, setSettingsDraft] = useState<PotongSettings>(DEFAULT_POTONG_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [segmentSeconds, setSegmentSeconds] = useState(300);
  const [quality, setQuality] = useState<PotongQuality>("720");
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [tab, setTab] = useState<"youtube" | "upload">("youtube");
  const [jobs, setJobs] = useState<PotongJob[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [activeJob, setActiveJob] = useState<PotongJob | null>(null);
  const [uploadState, setUploadState] = useState<{ fileName: string; percent: number } | null>(null);
  const [startingSplit, setStartingSplit] = useState(false);
  const [ytSource, setYtSource] = useState<{ url: string; info: PotongVideoInfo | null }>({ url: "", info: null });
  const [ytTabKey, setYtTabKey] = useState(0);
  const [selectedParts, setSelectedParts] = useState<number[]>([]);
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);
  const [removedNotice, setRemovedNotice] = useState<"expired" | "delivered" | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [usage, setUsage] = useState<GeminiUsage | null>(null);
  const [schedulingIndex, setSchedulingIndex] = useState<number | null>(null);
  const [streamingLink, setStreamingLink] = useState<string | null>(null);
  const [streamingNote, setStreamingNote] = useState<string | null>(null);
  const downloadIntentRef = useRef<Set<string>>(new Set());
  const transferSeenRef = useRef<Set<string>>(new Set());
  const resultsRef = useRef<HTMLDivElement | null>(null);

  const notify = (text: string, tone: "ok" | "err" = "ok") => setNotice({ tone, text });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const next = normalizePotongSettings(JSON.parse(raw) as Partial<PotongSettings>);
        setSettings(next);
        setSettingsDraft(next);
        setSegmentSeconds(next.defaultSegmentSeconds);
        setQuality(next.defaultQuality);
      }
    } catch {
      // abaikan
    }
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const data = await fetchPotongHealth();
      setWorkerOnline(Boolean(data.ok));
    } catch {
      setWorkerOnline(false);
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      setJobs(await fetchPotongJobs());
    } catch {
      // worker sementara offline
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
    void refreshJobs();
    const t = setInterval(() => {
      void refreshHealth();
      void fetchPotongJobs().then(setJobs).catch(() => undefined);
    }, 20000);
    return () => clearInterval(t);
  }, [refreshHealth, refreshJobs]);

  useEffect(() => {
    if (!activeJob || activeJob.status !== "done") {
      setStreamingLink(null);
      setStreamingNote(null);
      return;
    }
    let cancelled = false;
    setStreamingNote("Menyimpan versi lengkap ke Urus Streaming...");
    ensureStreamingLink({ jobId: activeJob.id, source: "potong" })
      .then((r) => {
        if (cancelled) return;
        setStreamingLink(r.streamingLink);
        setStreamingNote(r.required && !r.streamingLink ? "Link versi lengkap belum tersedia." : r.required ? null : null);
      })
      .catch((e) => {
        if (cancelled) return;
        setStreamingLink(null);
        setStreamingNote(e instanceof Error ? e.message : "Versi lengkap belum tersimpan. Pengiriman ditahan.");
      });
    return () => {
      cancelled = true;
    };
  }, [activeJob?.id, activeJob?.status]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const next = await fetchGeminiUsage();
        if (active && next.tokens) setUsage(next);
      } catch {
        if (active) setUsage(null);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 20000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    setSelectedParts([]);
  }, [ytSource.info?.id, segmentSeconds]);

  useEffect(() => {
    if (!activeJob || activeJob.status === "done" || activeJob.status === "error") return;
    const jobId = activeJob.id;
    const timer = setInterval(async () => {
      try {
        const job = await fetchPotongJob(jobId);
        setActiveJob(job);
        if (job.status === "done" || job.status === "error") {
          void refreshJobs();
          notify(job.status === "done" ? `Selesai! ${job.parts?.length || 0} part siap diunduh.` : job.error || "Pemotongan video gagal.", job.status === "done" ? "ok" : "err");
        }
      } catch {
        // coba lagi
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [activeJob?.id, activeJob?.status, refreshJobs]);

  const markRemoved = useCallback(
    (jobId: string, kind: "expired" | "delivered") => {
      downloadIntentRef.current.delete(jobId);
      transferSeenRef.current.delete(jobId);
      setRemovedNotice(kind);
      setActiveJob((prev) => (prev && prev.id === jobId ? null : prev));
      setJobs((prev) => prev.filter((item) => item.id !== jobId));
      void refreshJobs();
    },
    [refreshJobs],
  );

  useEffect(() => {
    setDeadlineAt(computeDeadline(activeJob, Date.now()));
    if (activeJob?.status === "processing") setRemovedNotice(null);
  }, [activeJob]);

  useEffect(() => {
    if (!activeJob || activeJob.status !== "done") return;
    const jobId = activeJob.id;
    const timer = setInterval(async () => {
      try {
        const job = await fetchPotongJob(jobId);
        if (job.autoDeleteInMs === null || job.transferActive || (job.deliveredParts && job.deliveredParts.length > 0)) {
          transferSeenRef.current.add(jobId);
        }
        setActiveJob((prev) => (prev && prev.id === jobId ? job : prev));
      } catch (err) {
        if (isPotongNotFound(err)) {
          markRemoved(jobId, downloadIntentRef.current.has(jobId) || transferSeenRef.current.has(jobId) ? "delivered" : "expired");
        }
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [activeJob?.id, activeJob?.status, markRemoved]);

  const handleAutoExpire = async (job: PotongJob) => {
    try {
      const fresh = await fetchPotongJob(job.id);
      const left = fresh.autoDeleteInMs;
      if (left === null || (typeof left === "number" && left > 1500)) {
        setActiveJob(fresh);
        return;
      }
    } catch (err) {
      if (isPotongNotFound(err)) {
        markRemoved(job.id, downloadIntentRef.current.has(job.id) || transferSeenRef.current.has(job.id) ? "delivered" : "expired");
      } else {
        setDeadlineAt(Date.now() + 3000);
      }
      return;
    }
    try {
      await deletePotongJob(job.id);
    } catch (err) {
      if (!isPotongNotFound(err)) {
        setDeadlineAt(Date.now() + 3000);
        return;
      }
    }
    markRemoved(job.id, "expired");
  };

  const startYouTube = async (payload: PotongSplitPayload) => {
    setStartingSplit(true);
    setUploadState(null);
    try {
      const res = await startPotongYouTubeSplit(payload);
      setActiveJob(res.job);
      void refreshJobs();
      notify("Proses pemotongan YouTube dimulai.");
      resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      notify(err instanceof Error ? err.message : "Gagal memulai pemotongan YouTube.", "err");
    } finally {
      setStartingSplit(false);
    }
  };

  const startUpload = async (file: File, segSeconds: number) => {
    setStartingSplit(true);
    setActiveJob(null);
    setUploadState({ fileName: file.name, percent: 0 });
    resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const res = await uploadAndSplitPotongVideo(file, segSeconds, (pct) => setUploadState({ fileName: file.name, percent: pct }));
      setUploadState(null);
      setActiveJob(res.job);
      void refreshJobs();
      notify("Video terunggah! Memotong per part...");
    } catch (err) {
      setUploadState(null);
      notify(err instanceof Error ? err.message : "Gagal mengunggah atau memotong video lokal.", "err");
    } finally {
      setStartingSplit(false);
    }
  };

  const askDelete = (job: PotongJob) => {
    requestConfirm({
      title: "Hapus Hasil Potongan",
      message: "Apakah Anda yakin ingin menghapus hasil potongan ini?",
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: async () => {
        try {
          await deletePotongJob(job.id);
          setJobs((prev) => prev.filter((item) => item.id !== job.id));
          setActiveJob((prev) => (prev && prev.id === job.id ? null : prev));
          notify("Hasil potongan berhasil dihapus.");
        } catch (err) {
          notify(err instanceof Error ? err.message : "Gagal menghapus hasil potongan.", "err");
          throw err;
        }
      },
    });
  };

  const busy = startingSplit || Boolean(uploadState) || (activeJob !== null && activeJob.status === "processing");
  const plannedParts = ytSource.info ? planSegments(ytSource.info.duration, segmentSeconds) : [];
  const availableParts = activeJob?.status === "done" ? activeJob.parts.map((p) => p.index) : plannedParts.map((p) => p.index);

  const applyChatActionsRef = useRef<(actions: ChatAction[]) => Promise<string[]>>(async () => []);
  const applyChatActions = async (actions: ChatAction[]): Promise<string[]> => {
    const notes: string[] = [];
    for (const action of actions) {
      if (action.type === "potong_analyze") {
        if (!parseYouTubeId(action.url)) throw new Error("Link YouTube tidak valid.");
        const res = await fetchPotongVideoInfo(action.url, segmentSeconds);
        setYtSource({ url: action.url, info: res.info });
        setYtTabKey((k) => k + 1);
        setTab("youtube");
        notes.push(`${res.info.title} — ${res.plannedParts.length} part.`);
      } else if (action.type === "potong_select_parts") {
        const valid = pickValidParts(action.parts, availableParts);
        if (!valid.length) throw new Error("Nomor part itu tidak ada. Muat video atau buka hasil potongan dulu.");
        setSelectedParts(valid);
        notes.push(`Part terpilih: ${valid.join(", ")}.`);
      } else if (action.type === "potong_set_settings") {
        const nextSeconds = action.minutesPerPart ? minutesToSeconds(action.minutesPerPart) : segmentSeconds;
        const nextQuality = action.resolution && isPotongQuality(action.resolution) ? action.resolution : quality;
        setSegmentSeconds(nextSeconds);
        setQuality(nextQuality);
        notes.push(`Pengaturan potong: ${describePotongSettings(nextSeconds, nextQuality)}.`);
      } else if (action.type === "potong_split") {
        if (busy) throw new Error("Masih ada proses potong yang berjalan.");
        const url = (action.url || ytSource.url).trim();
        if (!parseYouTubeId(url)) throw new Error("Belum ada link YouTube. Kirim atau analisis link dulu.");
        const nextSeconds = action.minutesPerPart ? minutesToSeconds(action.minutesPerPart) : segmentSeconds;
        const nextQuality = action.resolution && isPotongQuality(action.resolution) ? action.resolution : quality;
        setSegmentSeconds(nextSeconds);
        setQuality(nextQuality);
        const info = ytSource.info && parseYouTubeId(ytSource.url) === parseYouTubeId(url) ? ytSource.info : null;
        await startYouTube({
          url,
          segmentSeconds: nextSeconds,
          quality: nextQuality,
          title: info?.title,
          channel: info?.channel,
          thumbnail: info?.thumbnail,
          durationSec: info?.duration,
        });
        notes.push("Pemotongan dimulai.");
      } else if (action.type === "potong_prepare_manypage") {
        if (action.parts) setSelectedParts(pickValidParts(action.parts, availableParts));
        const first = action.parts?.[0];
        const filename = first ? activeJob?.parts.find((p) => p.index === first)?.filename : undefined;
        onOpenManyPage({ caption: action.caption, clipId: filename });
        notes.push("Panel ManyPage dibuka. Belum ada draft atau jadwal.");
      }
    }
    return notes;
  };
  applyChatActionsRef.current = applyChatActions;
  const activeJobRef = useRef(activeJob);
  activeJobRef.current = activeJob;
  const selectedPartsRef = useRef(selectedParts);
  selectedPartsRef.current = selectedParts;
  const chatStateRef = useRef({ segmentSeconds, quality, busy, ytSource, plannedParts, activeJob, selectedParts });
  chatStateRef.current = { segmentSeconds, quality, busy, ytSource, plannedParts, activeJob, selectedParts };

  useImperativeHandle(ref, () => ({
    getChatState: () => {
      const s = chatStateRef.current;
      return {
        segmentSeconds: s.segmentSeconds,
        quality: s.quality,
        busy: s.busy,
        youtube: {
          url: s.ytSource.url,
          title: s.ytSource.info?.title,
          durationSec: s.ytSource.info?.duration,
          plannedPartCount: s.plannedParts.length,
        },
        job: s.activeJob
          ? {
              id: s.activeJob.id,
              title: s.activeJob.title,
              status: s.activeJob.status,
              percent: s.activeJob.percent,
              parts: (s.activeJob.parts || []).slice(0, 100).map((p) => ({ index: p.index, range: p.rangeFormatted, filename: p.filename })),
            }
          : null,
        selectedParts: s.selectedParts,
      };
    },
    getActiveJob: () => activeJobRef.current,
    getSelectedParts: () => selectedPartsRef.current,
    applyChatActions: (actions) => applyChatActionsRef.current(actions),
  }));

  const usageCost = !usage ? "" : costUnknown(usage) ? "harga belum diketahui" : `${formatIdr(usage.costIdr)} perkiraan`;

  return (
    <div className="mt-5 space-y-5" data-testid="potong-section">
      <section className="rounded-2xl border border-[#EADAC9] bg-white px-4 py-3 dark:border-[#3E2723] dark:bg-[#241713]" data-testid="potong-gemini-usage">
        <p className="text-xs font-semibold leading-snug">
          {usage ? (
            <>
              Token Gemini terpakai {formatCount(usage.tokens.total)}
              <span className="font-normal text-[#6D4C41] dark:text-[#D7B48C]"> · biaya {usageCost}</span>
            </>
          ) : (
            "Catatan token Gemini belum tersedia."
          )}
        </p>
        <p className="mt-0.5 text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">Angka dari pencatat Urus Clip. Sisa kredit tidak ditampilkan.</p>
      </section>

      <section className="rounded-3xl border border-[#D7B48C]/60 bg-gradient-to-br from-[#F5ECE3] via-[#FBF8F4] to-[#F1E2D2] p-5 dark:border-[#453128] dark:from-[#2B1D17] dark:via-[#221612] dark:to-[#1B120E]">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#3E2723] px-3 py-1 text-[11px] font-bold text-white dark:bg-[#A66E43]">
          <Scissors className="h-3.5 w-3.5" /> Urus Potong · bagian terpisah
        </div>
        <h2 className="mt-3 text-2xl font-extrabold">Potong video YouTube & lokal jadi beberapa part</h2>
        <p className="mt-2 text-sm leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">
          Mesin potong dan riwayat tetap di worker Urus Potong. Cookies YouTube, ManyPage, chat Gemini, dan Urus Jadwal memakai integrasi Urus Clip.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${workerOnline ? "border-emerald-200 bg-emerald-50 text-emerald-700" : workerOnline === false ? "border-red-200 bg-red-50 text-red-700" : "border-[#EADAC9]"}`}>
            Worker Potong {workerOnline ? "Online" : workerOnline === false ? "Offline" : "Mengecek..."}
          </span>
          <button type="button" onClick={onOpenCookies} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold">
            <Cookie className="h-3.5 w-3.5" />
            Cookies {cookies?.configured ? `aktif · ${cookies.count}` : "belum diatur"}
          </button>
          <button type="button" onClick={() => { setSettingsDraft(settings); setSettingsOpen((v) => !v); }} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold">
            <Settings2 className="h-3.5 w-3.5" />
            {settingsOpen ? "Sembunyikan pengaturan potong" : "Pengaturan default potong"}
          </button>
        </div>
      </section>

      {settingsOpen && (
        <section className="rounded-2xl border border-[#EADAC9] bg-white p-4 dark:border-[#3E2723] dark:bg-[#241713]">
          <h3 className="text-sm font-bold">Pengaturan default potong</h3>
          <div className="mt-3">
            <DurationSelector valueSeconds={settingsDraft.defaultSegmentSeconds} onChange={(defaultSegmentSeconds) => setSettingsDraft((s) => ({ ...s, defaultSegmentSeconds }))} compact />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {(["360", "480", "720", "1080", "best"] as PotongQuality[]).map((q) => (
              <button key={q} type="button" onClick={() => setSettingsDraft((s) => ({ ...s, defaultQuality: q }))} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${settingsDraft.defaultQuality === q ? "bg-[#3E2723] text-white" : "border"}`}>
                {q === "best" ? "Tertinggi (Best)" : `${q}p`}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="mt-4 rounded-xl bg-[#6D4C41] px-4 py-2 text-sm font-semibold text-white"
            onClick={() =>
              requestConfirm({
                title: "Simpan Pengaturan Potong",
                message: "Apakah Anda yakin ingin menyimpan perubahan pengaturan potong?",
                confirmLabel: "Ya, Simpan",
                onConfirm: () => {
                  const next = normalizePotongSettings(settingsDraft);
                  setSettings(next);
                  setSegmentSeconds(next.defaultSegmentSeconds);
                  setQuality(next.defaultQuality);
                  try {
                    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
                  } catch {
                    // abaikan
                  }
                  setSettingsOpen(false);
                  notify("Pengaturan potong berhasil disimpan.");
                },
              })
            }
          >
            Simpan Pengaturan
          </button>
        </section>
      )}

      {notice && (
        <div role="status" className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm ${notice.tone === "err" ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>
          <span className="min-w-0 flex-1 break-words">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs underline">Tutup</button>
        </div>
      )}

      <section className="rounded-3xl border border-[#D7B48C]/70 bg-white p-4 shadow-sm sm:p-6 dark:border-[#4A352C] dark:bg-[#241713]">
        <div role="tablist" aria-label="Sumber video potong" className="grid grid-cols-2 gap-2 rounded-2xl bg-[#F5ECE3] p-1.5 dark:bg-[#1B120E]">
          <button type="button" role="tab" aria-selected={tab === "youtube"} onClick={() => setTab("youtube")} className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-bold sm:text-sm ${tab === "youtube" ? "bg-[#3E2723] text-white dark:bg-[#A66E43]" : "text-[#6D4C41]"}`}>
            <Youtube className="h-4 w-4" /> Link YouTube
          </button>
          <button type="button" role="tab" aria-selected={tab === "upload"} onClick={() => setTab("upload")} className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-bold sm:text-sm ${tab === "upload" ? "bg-[#3E2723] text-white dark:bg-[#A66E43]" : "text-[#6D4C41]"}`}>
            <UploadCloud className="h-4 w-4" /> Upload Video Lokal
          </button>
        </div>
        <div className="mt-5">
          {tab === "youtube" ? (
            <YouTubeTab
              key={ytTabKey}
              segmentSeconds={segmentSeconds}
              quality={quality}
              busy={busy}
              onChangeSegmentSeconds={setSegmentSeconds}
              onChangeQuality={setQuality}
              onStartSplit={startYouTube}
              onNotify={(message, tone) => notify(message, tone === "error" ? "err" : "ok")}
              initialUrl={ytSource.url}
              initialInfo={ytSource.info}
              onSourceChange={(url, info) => setYtSource((prev) => (prev.url === url && prev.info === info ? prev : { url, info }))}
            />
          ) : (
            <LocalUploadTab segmentSeconds={segmentSeconds} busy={busy} uploadPercent={uploadState?.percent ?? null} onChangeSegmentSeconds={setSegmentSeconds} onStartUploadSplit={startUpload} />
          )}
        </div>
      </section>

      <div ref={resultsRef} className="space-y-5">
        <ProgressTracker job={activeJob} uploadProgress={uploadState} />
        {activeJob?.status === "done" && (
          <JobResultsGrid
            job={activeJob}
            onRequestDeleteJob={askDelete}
            deadlineAt={deadlineAt}
            onAutoExpire={(job) => void handleAutoExpire(job)}
            onDownloadStart={(job) => {
              downloadIntentRef.current.add(job.id);
              setDeadlineAt(null);
            }}
            selectedParts={selectedParts}
            onTogglePart={(index) => setSelectedParts((prev) => (prev.includes(index) ? prev.filter((n) => n !== index) : [...prev, index].sort((a, b) => a - b)))}
            schedulingIndex={schedulingIndex}
            onSchedulePart={async (job, partIndex) => {
              setSchedulingIndex(partIndex);
              try {
                await onSchedulePart(job, partIndex);
              } finally {
                setSchedulingIndex(null);
              }
            }}
            onOpenManyPage={() => {
              const first = selectedParts[0];
              const filename = first ? activeJob.parts.find((p) => p.index === first)?.filename : activeJob.parts[0]?.filename;
              onOpenManyPage(filename ? { clipId: filename } : {});
            }}
            streamingLink={streamingLink}
            streamingNote={streamingNote}
          />
        )}
        {removedNotice && !activeJob && (
          <div role="status" className="flex items-start gap-2.5 rounded-2xl border bg-[#F5ECE3] px-4 py-3 text-sm font-semibold text-[#6D4C41]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{removedNotice === "delivered" ? MSG_DELIVERED : MSG_EXPIRED}</span>
            <button type="button" onClick={() => setRemovedNotice(null)} aria-label="Tutup pemberitahuan"><XCircle className="h-4 w-4" /></button>
          </div>
        )}
      </div>

      <HistoryPanel
        jobs={jobs}
        activeJobId={activeJob?.id || null}
        loading={loadingJobs}
        onRefresh={() => void refreshJobs()}
        onSelectJob={async (job) => {
          setSelectedParts([]);
          setActiveJob(job);
          resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          try {
            setActiveJob(await fetchPotongJob(job.id));
          } catch {
            // pakai cache
          }
        }}
        onRequestDeleteJob={askDelete}
        onDownloadStart={(job) => {
          downloadIntentRef.current.add(job.id);
          if (activeJob?.id === job.id) setDeadlineAt(null);
        }}
        onRequestClearAll={() =>
          requestConfirm({
            title: "Bersihkan Semua Riwayat",
            message: "Apakah Anda yakin ingin menghapus semua riwayat pemotongan di worker Urus Potong?",
            confirmLabel: "Ya, Hapus Semua",
            tone: "danger",
            onConfirm: async () => {
              await deleteAllPotongJobs();
              await refreshJobs();
              setActiveJob((prev) => (prev && prev.status !== "processing" ? null : prev));
              notify("Semua riwayat pemotongan berhasil dibersihkan.");
            },
          })
        }
      />
    </div>
  );
});

export function potongPartPublicUrl(job: PotongJob, partIndex: number): { filename: string; streamUrl: string; title: string } | null {
  const part = job.parts.find((p) => p.index === partIndex);
  if (!part) return null;
  return {
    filename: part.filename,
    streamUrl: resolvePotongAssetUrl(part.streamUrl),
    title: `${job.title} — Part ${part.index}`,
  };
}
