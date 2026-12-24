"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Clapperboard,
  Cookie,
  Download,
  FileVideo,
  HardDrive,
  History,
  Link2,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Youtube,
} from "lucide-react";
import { ConfirmModal } from "./ConfirmModal";
import { CookiesPanel } from "./CookiesPanel";
import {
  analyzeUpload,
  analyzeUrl,
  bulkDeleteJobs,
  deleteJob,
  fetchCookiesStatus,
  fetchHealth,
  getJob,
  listJobs,
  renderClips,
  zipUrlFor,
} from "@/lib/api";
import {
  DEFAULT_SETTINGS,
  clampRange,
  formatBytes,
  formatDateTime,
  formatTime,
  isDriveUrl,
  isYouTubeUrl,
  makeManualHighlight,
  parseTime,
  scoreTone,
  statusLabel,
} from "@/lib/format";
import type {
  AppSettings,
  ClipSettings,
  ConfirmDialogConfig,
  CookiesStatus,
  FaceFocus,
  Highlight,
  JobRecord,
  Quality,
  Ratio,
  RenderClipPayload,
  SourceTab,
  SubtitleLine,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
} from "@/lib/types";

const SETTINGS_KEY = "urus-klip-settings";
const THEME_KEY = "urus-klip-theme";

interface ClipDraft {
  selected: boolean;
  expanded: boolean;
  title: string;
  startText: string;
  endText: string;
  subtitles: SubtitleLine[];
  settings: ClipSettings;
}

const card = "rounded-2xl border border-[#EADAC9] bg-white shadow-sm dark:border-[#3E2723] dark:bg-[#241713]";
const inputCls =
  "w-full rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 text-sm outline-none transition focus:border-[#A66E43] focus:ring-2 focus:ring-[#C69763]/30 dark:border-[#533B32] dark:bg-[#180F0C]";
const btnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-60";
const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[#EADAC9] bg-white px-3 py-2 text-sm font-medium transition hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:bg-[#241713] dark:hover:bg-[#3E2723]";
const labelCls = "mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]";

function pickClipSettings(s: AppSettings): ClipSettings {
  return {
    ratio: s.ratio,
    quality: s.quality,
    faceFocus: s.faceFocus,
    subtitleEnabled: s.subtitleEnabled,
    subtitleStyle: s.subtitleStyle,
    subtitleSize: s.subtitleSize,
    subtitlePosition: s.subtitlePosition,
    showTitle: s.showTitle,
    titleBgColor: s.titleBgColor || "#FFF6E0",
    titleTextColor: s.titleTextColor || "#111111",
  };
}

function ChipGroup<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              active
                ? "border-[#6D4C41] bg-[#6D4C41] text-white shadow-sm"
                : "border-[#EADAC9] bg-[#FBF8F4] text-[#3E2723] hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#FBF8F4]"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const RATIO_OPTS: { value: Ratio; label: string }[] = [
  { value: "9:16", label: "9:16 Vertikal" },
  { value: "16:9", label: "16:9 YouTube" },
  { value: "1:1", label: "1:1 Kotak" },
  { value: "4:5", label: "4:5 Portrait" },
];
const QUALITY_OPTS: { value: Quality; label: string }[] = [
  { value: "480p", label: "480p" },
  { value: "720p", label: "720p" },
  { value: "1080p", label: "1080p" },
];
const FOCUS_OPTS: { value: FaceFocus; label: string }[] = [
  { value: "auto", label: "Otomatis Fokus Wajah" },
  { value: "center", label: "Tengah" },
  { value: "blur_bg", label: "Latar Blur" },
];
const STYLE_OPTS: { value: SubtitleStyle; label: string }[] = [
  { value: "kasual", label: "Kasual (Kuning Sorot)" },
  { value: "hijau", label: "Viral (Hijau Sorot)" },
  { value: "tegas", label: "Tegas (Putih Bold)" },
  { value: "minimal", label: "Minimal (Kotak Gelap)" },
];
const SIZE_OPTS: { value: SubtitleSize; label: string }[] = [
  { value: "sm", label: "Kecil" },
  { value: "md", label: "Sedang" },
  { value: "lg", label: "Besar" },
];
const POS_OPTS: { value: SubtitlePosition; label: string }[] = [
  { value: "bottom", label: "Bawah" },
  { value: "middle", label: "Tengah" },
];

function ClipSettingsEditor({ value, onChange }: { value: ClipSettings; onChange: (v: ClipSettings) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <span className={labelCls}>Rasio</span>
        <ChipGroup options={RATIO_OPTS} value={value.ratio} onChange={(ratio) => onChange({ ...value, ratio })} ariaLabel="Rasio" />
      </div>
      <div>
        <span className={labelCls}>Kualitas</span>
        <ChipGroup options={QUALITY_OPTS} value={value.quality} onChange={(quality) => onChange({ ...value, quality })} ariaLabel="Kualitas" />
      </div>
      <div>
        <span className={labelCls}>Fokus Pembicara</span>
        <ChipGroup options={FOCUS_OPTS} value={value.faceFocus} onChange={(faceFocus) => onChange({ ...value, faceFocus })} ariaLabel="Fokus pembicara" />
      </div>
      <div>
        <span className={labelCls}>Gaya Subtitle</span>
        <ChipGroup options={STYLE_OPTS} value={value.subtitleStyle} onChange={(subtitleStyle) => onChange({ ...value, subtitleStyle })} ariaLabel="Gaya subtitle" />
      </div>
      <div>
        <span className={labelCls}>Ukuran Subtitle</span>
        <ChipGroup options={SIZE_OPTS} value={value.subtitleSize} onChange={(subtitleSize) => onChange({ ...value, subtitleSize })} ariaLabel="Ukuran subtitle" />
      </div>
      <div>
        <span className={labelCls}>Posisi Subtitle</span>
        <ChipGroup options={POS_OPTS} value={value.subtitlePosition} onChange={(subtitlePosition) => onChange({ ...value, subtitlePosition })} ariaLabel="Posisi subtitle" />
      </div>
      <div className="flex flex-wrap gap-4 sm:col-span-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[#6D4C41]"
            checked={value.subtitleEnabled}
            onChange={(e) => onChange({ ...value, subtitleEnabled: e.target.checked })}
          />
          Tampilkan Subtitle
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[#6D4C41]"
            checked={value.showTitle}
            onChange={(e) => onChange({ ...value, showTitle: e.target.checked })}
          />

          Tampilkan judul di video
        </label>
      </div>
      {value.showTitle && (
        <div className="sm:col-span-2">
          <TitleColorEditor value={value} onChange={onChange} />
        </div>
      )}
    </div>
  );
}

const TITLE_COLOR_PRESETS: { label: string; bg: string; text: string }[] = [
  { label: "Krem", bg: "#FFF6E0", text: "#111111" },
  { label: "Kuning", bg: "#FFD600", text: "#111111" },
  { label: "Hijau", bg: "#22C55E", text: "#FFFFFF" },
  { label: "Merah", bg: "#EF4444", text: "#FFFFFF" },
  { label: "Putih", bg: "#FFFFFF", text: "#111111" },
  { label: "Hitam", bg: "#111827", text: "#FFD600" },
  { label: "Cokelat", bg: "#8D5B3E", text: "#FFF6E0" },
];

function TitleColorEditor({ value, onChange }: { value: ClipSettings; onChange: (v: ClipSettings) => void }) {
  const bg = value.titleBgColor || "#FFF6E0";
  const text = value.titleTextColor || "#111111";
  return (
    <div className="rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
      <span className={labelCls}>Warna judul (banner tetap di atas video)</span>
      <div className="flex flex-wrap gap-2">
        {TITLE_COLOR_PRESETS.map((p) => {
          const active = bg.toLowerCase() === p.bg.toLowerCase() && text.toLowerCase() === p.text.toLowerCase();
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ ...value, titleBgColor: p.bg, titleTextColor: p.text })}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold shadow-sm transition ${active ? "ring-2 ring-[#6D4C41] ring-offset-1" : ""}`}
              style={{ backgroundColor: p.bg, color: p.text, borderColor: "rgba(0,0,0,0.15)" }}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="color"
            aria-label="Warna latar judul"
            className="h-9 w-12 cursor-pointer rounded-md border border-[#EADAC9] bg-transparent p-0.5 dark:border-[#533B32]"
            value={bg}
            onChange={(e) => onChange({ ...value, titleBgColor: e.target.value })}
          />
          Latar judul
        </label>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="color"
            aria-label="Warna teks judul"
            className="h-9 w-12 cursor-pointer rounded-md border border-[#EADAC9] bg-transparent p-0.5 dark:border-[#533B32]"
            value={text}
            onChange={(e) => onChange({ ...value, titleTextColor: e.target.value })}
          />
          Teks judul
        </label>
        <span
          className="inline-block max-w-full break-words rounded-md px-3 py-1.5 text-sm font-extrabold shadow-sm"
          style={{ backgroundColor: bg, color: text }}
        >
          Contoh judul klip
        </span>
      </div>
    </div>
  );
}

function transcriptSourceLabel(job: JobRecord | null | undefined): string {
  if (!job) return "";
  const src = job.meta?.transcriptSource;
  if (src === "youtube_subtitles") return "Transkrip: Subtitle YouTube Instan";
  if (src === "whisper") return "Transkrip: Whisper AI";
  const stage = job.stage || "";
  if (/subtitle youtube/i.test(stage)) return "Transkrip: Subtitle YouTube Instan";
  if (/transkripsi audio|whisper/i.test(stage)) return "Transkrip: Whisper AI";
  if (job.sourceType === "youtube") return "";
  return "Transkrip: Whisper AI";
}

export function UrusKlipApp() {
  const [dark, setDark] = useState(false);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [cookies, setCookies] = useState<CookiesStatus | null>(null);
  const [cookiesOpen, setCookiesOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmDialogConfig | null>(null);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [tab, setTab] = useState<SourceTab>("youtube");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [focusTopics, setFocusTopics] = useState("");
  const [duration, setDuration] = useState(60);
  const [customDuration, setCustomDuration] = useState("");
  const [downloadQuality, setDownloadQuality] = useState<Quality>("720p");
  const [maxHighlights, setMaxHighlights] = useState(6);
  const [language, setLanguage] = useState("auto");

  const [submitting, setSubmitting] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [job, setJob] = useState<JobRecord | null>(null);
  const [manualHighlights, setManualHighlights] = useState<Highlight[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ClipDraft>>({});
  const [deleteSourceAfter, setDeleteSourceAfter] = useState(false);
  const [rendering, setRendering] = useState(false);

  const [history, setHistory] = useState<JobRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [showTranscript, setShowTranscript] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [manualStart, setManualStart] = useState("");
  const [manualEnd, setManualEnd] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  // Init: theme, settings, worker, cookies, history
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const s = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
        setSettings(s);
        setSettingsDraft(s);
        setDuration(s.targetDuration);
        setDownloadQuality(s.downloadQuality);
        setMaxHighlights(s.maxHighlights);
        setLanguage(s.language);
      }
    } catch {}
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const h = await fetchHealth();
      setWorkerOnline(Boolean(h.ok));
    } catch {
      setWorkerOnline(false);
    }
    try {
      setCookies(await fetchCookiesStatus());
    } catch {
      setCookies(null);
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      setHistory(await listJobs());
    } catch {
      // worker offline
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    refreshHistory();
    const t = setInterval(refreshStatus, 30000);
    return () => clearInterval(t);
  }, [refreshStatus, refreshHistory]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem(THEME_KEY, next ? "dark" : "light");
    } catch {}
  };

  // Poll job while processing
  const jobId = job?.id;
  const jobStatus = job?.status;
  useEffect(() => {
    if (!jobId || (jobStatus !== "analyzing" && jobStatus !== "rendering")) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const j = await getJob(jobId);
        if (cancelled) return;
        setJob(j);
        if (j.status !== "analyzing" && j.status !== "rendering") {
          setRendering(false);
          refreshHistory();
          if (j.status === "error") setError(j.error || "Proses gagal.");
        }
      } catch {}
    };
    const t = setInterval(tick, 2500);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [jobId, jobStatus, refreshHistory]);

  const highlights = useMemo<Highlight[]>(() => [...(job?.highlights || []), ...manualHighlights], [job?.highlights, manualHighlights]);

  // Build drafts when highlights change (keep existing edits)
  useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, ClipDraft> = {};
      for (const h of highlights) {
        next[h.id] =
          prev[h.id] || {
            selected: true,
            expanded: false,
            title: h.title || "",
            startText: formatTime(h.startSec),
            endText: formatTime(h.endSec),
            subtitles: (h.subtitles || []).map((s) => ({ ...s })),
            settings: pickClipSettings(settings),
          };
      }
      return next;
    });
  }, [highlights, settings]);

  const updateDraft = (id: string, patch: Partial<ClipDraft>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  const startAnalyze = async () => {
    setError(null);
    setNotice(null);
    const targetDuration = customDuration.trim() ? Number(customDuration) : duration;
    if (!Number.isFinite(targetDuration) || targetDuration < 10 || targetDuration > 300) {
      setError("Durasi target harus antara 10 sampai 300 detik.");
      return;
    }
    if (tab !== "upload") {
      const u = url.trim();
      if (!u) {
        setError(tab === "youtube" ? "Masukkan link YouTube dulu ya." : "Masukkan link Google Drive dulu ya.");
        return;
      }
      if (tab === "youtube" && !isYouTubeUrl(u)) {
        setError("Link tidak terlihat seperti link YouTube. Contoh: https://youtu.be/xxxx");
        return;
      }
      if (tab === "gdrive" && !isDriveUrl(u)) {
        setError("Link tidak terlihat seperti link Google Drive.");
        return;
      }
    } else if (!file) {
      setError("Pilih file video dulu ya.");
      return;
    }
    setSubmitting(true);
    setManualHighlights([]);
    setDrafts({});
    try {
      let res: { jobId: string; job: JobRecord };
      if (tab === "upload" && file) {
        setUploadPct(0);
        res = await analyzeUpload(file, { focusTopics, targetDuration, maxHighlights, language }, setUploadPct);
      } else {
        res = await analyzeUrl({
          sourceType: tab === "gdrive" ? "gdrive" : "youtube",
          url: url.trim(),
          downloadQuality,
          focusTopics,
          targetDuration,
          maxHighlights,
          language,
        });
      }
      const j = res.job || (await getJob(res.jobId));
      setJob(j);
      refreshHistory();
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memulai analisis.");
    } finally {
      setSubmitting(false);
      setUploadPct(null);
    }
  };

  const openJob = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      const j = await getJob(id);
      setManualHighlights([]);
      setDrafts({});
      setJob(j);
      setRendering(j.status === "rendering");
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal membuka job.");
    }
  };

  const askDeleteJob = (j: JobRecord) => {
    setConfirm({
      title: "Hapus job ini?",
      message: `Job "${j.meta?.title || j.id}" beserta semua klip hasilnya akan dihapus permanen dari worker.`,
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: async () => {
        try {
          await deleteJob(j.id);
          if (job?.id === j.id) {
            setJob(null);
            setManualHighlights([]);
          }
          setSelectedHistoryIds((prev) => prev.filter((id) => id !== j.id));
          setNotice("Job berhasil dihapus.");
          refreshHistory();
        } catch (e) {
          setError(e instanceof Error ? e.message : "Gagal menghapus job.");
          throw e;
        }
      },
    });
  };

  const failedHistoryJobs = useMemo(() => history.filter((h) => h.status === "error"), [history]);
  const selectableHistoryIds = useMemo(
    () => history.filter((h) => h.status !== "analyzing" && h.status !== "rendering").map((h) => h.id),
    [history],
  );
  const validSelectedIds = useMemo(
    () => selectedHistoryIds.filter((id) => selectableHistoryIds.includes(id)),
    [selectedHistoryIds, selectableHistoryIds],
  );
  const allSelectableSelected = selectableHistoryIds.length > 0 && validSelectedIds.length === selectableHistoryIds.length;

  const toggleSelectMode = () => {
    setSelectMode((prev) => {
      if (prev) setSelectedHistoryIds([]);
      return !prev;
    });
  };

  const toggleSelectHistoryItem = (id: string) => {
    setSelectedHistoryIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllHistory = () => {
    if (allSelectableSelected) {
      setSelectedHistoryIds([]);
    } else {
      setSelectedHistoryIds(selectableHistoryIds);
    }
  };

  const runBulkDelete = async (payload: { ids?: string[]; status?: "error" | "all" }) => {
    try {
      const res = await bulkDeleteJobs(payload);
      const deletedCount = res.deletedIds.length;
      const skippedCount = res.skippedActiveIds.length;
      if (job && res.deletedIds.includes(job.id)) {
        setJob(null);
        setManualHighlights([]);
        setDrafts({});
      }
      setSelectedHistoryIds([]);
      setSelectMode(false);
      setError(null);
      if (skippedCount > 0) {
        setNotice(`${deletedCount} job berhasil dihapus. ${skippedCount} job aktif dilewati karena sedang diproses.`);
      } else if (deletedCount > 0) {
        setNotice(`${deletedCount} job berhasil dihapus.`);
      } else {
        setNotice("Tidak ada job yang dihapus.");
      }
      await refreshHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal menghapus job.");
      throw e;
    }
  };

  const askBulkDeleteFailed = () => {
    const count = failedHistoryJobs.length;
    if (count === 0) return;
    setConfirm({
      title: "Hapus semua job gagal?",
      message: `Apakah Anda yakin ingin menghapus ${count} job terpilih? Semua file video dan klip di dalamnya akan ikut terhapus.`,
      cancelLabel: "Batal",
      confirmLabel: "Hapus",
      tone: "danger",
      onConfirm: () => runBulkDelete({ status: "error" }),
    });
  };

  const askBulkDeleteSelected = () => {
    const targetIds = [...validSelectedIds];
    const count = targetIds.length;
    if (count === 0) return;
    setConfirm({
      title: "Hapus job terpilih?",
      message: `Apakah Anda yakin ingin menghapus ${count} job terpilih? Semua file video dan klip di dalamnya akan ikut terhapus.`,
      cancelLabel: "Batal",
      confirmLabel: "Hapus",
      tone: "danger",
      onConfirm: () => runBulkDelete({ ids: targetIds }),
    });
  };

  const askSaveSettings = () => {
    setConfirm({
      title: "Simpan pengaturan default?",
      message: "Pengaturan ini akan dipakai sebagai default untuk analisis dan klip berikutnya di perangkat ini.",
      confirmLabel: "Ya, Simpan",
      tone: "primary",
      onConfirm: () => {
        const s = { ...settingsDraft };
        setSettings(s);
        setDuration(s.targetDuration);
        setDownloadQuality(s.downloadQuality);
        setMaxHighlights(s.maxHighlights);
        setLanguage(s.language);
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
        } catch {}
        setSettingsOpen(false);
        setNotice("Pengaturan default tersimpan.");
      },
    });
  };

  const buildPayload = (h: Highlight): RenderClipPayload | null => {
    const d = drafts[h.id];
    if (!d) return null;
    const s = parseTime(d.startText);
    const e = parseTime(d.endText);
    const range = clampRange(s ?? h.startSec, e ?? h.endSec, job?.meta?.duration);
    return {
      id: h.id,
      startSec: range.startSec,
      endSec: range.endSec,
      title: d.title.trim() || h.title,
      customSubtitles: d.subtitles,
      ...d.settings,
      showTitleOverlay: d.settings.showTitle,
      titleBgColor: d.settings.titleBgColor || "#FFF6E0",
      titleTextColor: d.settings.titleTextColor || "#111111",
    };
  };

  const doRender = async (ids: string[]) => {
    if (!job) return;
    const clips = highlights.filter((h) => ids.includes(h.id)).map(buildPayload).filter((c): c is RenderClipPayload => Boolean(c));
    if (clips.length === 0) {
      setError("Pilih minimal satu klip untuk dirender.");
      return;
    }
    setError(null);
    setNotice(null);
    setRendering(true);
    try {
      const res = await renderClips(job.id, clips, deleteSourceAfter);
      setJob(res.job || (await getJob(job.id)));
    } catch (e) {
      setRendering(false);
      setError(e instanceof Error ? e.message : "Gagal memulai render.");
    }
  };

  const addManualFromSegment = (start: number) => {
    if (!job) return;
    const target = job.targetDuration || settings.targetDuration || 60;
    const end = Math.min(job.meta?.duration || start + target, start + target);
    const idx = manualHighlights.length + 1;
    setManualHighlights((m) => [...m, makeManualHighlight(job.transcript, start, end, idx)]);
    setNotice("Klip manual ditambahkan ke daftar rekomendasi.");
  };

  const addManualRange = () => {
    if (!job) return;
    const s = parseTime(manualStart);
    const e = parseTime(manualEnd);
    if (s === null || e === null || e <= s) {
      setError("Isi waktu mulai & selesai yang valid (contoh 01:20 dan 02:10).");
      return;
    }
    const r = clampRange(s, e, job.meta?.duration);
    const idx = manualHighlights.length + 1;
    setManualHighlights((m) => [...m, makeManualHighlight(job.transcript, r.startSec, r.endSec, idx)]);
    setManualStart("");
    setManualEnd("");
    setError(null);
    setNotice("Klip manual ditambahkan ke daftar rekomendasi.");
  };

  const filteredTranscript = useMemo(() => {
    const t = job?.transcript || [];
    const q = transcriptQuery.trim().toLowerCase();
    return q ? t.filter((s) => s.text.toLowerCase().includes(q)) : t;
  }, [job?.transcript, transcriptQuery]);

  const selectedIds = highlights.filter((h) => drafts[h.id]?.selected).map((h) => h.id);
  const processing = job?.status === "analyzing" || job?.status === "rendering";
  const jobProgress = Math.max(0, Math.min(100, Math.round(Number(job?.progress ?? 0) || 0)));
  const canEdit = job && (job.status === "ready" || job.status === "done" || (job.status === "error" && (job.highlights || []).length > 0));
  const rendered = job?.renderedClips || [];

  return (
    <div className="mx-auto w-full max-w-6xl px-3 pb-16 pt-3 sm:px-6 sm:pt-5">
      {/* Header */}
      <header className={`${card} sticky top-2 z-30 flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4`}>
        <div className="flex min-w-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-mark.png" alt="Logo Urus Klip" className="h-10 w-10 shrink-0 rounded-xl object-contain" />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold leading-tight sm:text-xl">Urus Klip</h1>
            <p className="hidden truncate text-xs text-[#6D4C41] sm:block dark:text-[#D7B48C]">AI Video Clipper · Auto-Fokus Pembicara</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="worker-status"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
              workerOnline
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                : workerOnline === false
                  ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                  : "border-[#EADAC9] bg-[#F5ECE3] text-[#6D4C41] dark:border-[#533B32] dark:bg-[#3E2723] dark:text-[#D7B48C]"
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${workerOnline ? "bg-emerald-500" : workerOnline === false ? "bg-red-500" : "bg-[#C69763] klip-pulse"}`} />
            {workerOnline ? "Online" : workerOnline === false ? "Offline" : "Mengecek..."}
          </span>
          <button
            type="button"
            data-testid="cookies-button"
            onClick={() => setCookiesOpen(true)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
              cookies?.configured
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
            }`}
          >
            <Cookie className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Cookies YouTube</span>
            <span className="sm:hidden">Cookies</span>
            {cookies?.configured ? <span>· {cookies.count}</span> : null}
          </button>
          <button
            type="button"
            aria-label="Pengaturan default"
            onClick={() => {
              setSettingsDraft(settings);
              setSettingsOpen(true);
            }}
            className="rounded-full border border-[#EADAC9] p-2 hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
          >
            <Settings2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={dark ? "Mode terang" : "Mode gelap"}
            onClick={toggleTheme}
            className="rounded-full border border-[#EADAC9] p-2 hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Hero */}
      <section className="mt-5 px-1">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#F5ECE3] px-3 py-1 text-xs font-semibold text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#D7B48C]">
          <Sparkles className="h-3.5 w-3.5" /> Deteksi poin penting otomatis
        </div>
        <h2 className="mt-2 text-2xl font-bold leading-tight sm:text-3xl">Ubah video panjang jadi klip pendek siap posting</h2>
        <p className="mt-1.5 max-w-2xl text-sm text-[#6D4C41] dark:text-[#D7B48C]">
          AI mencari momen terbaik, mengikuti pembicara aktif, lalu menambahkan judul &amp; subtitle. Pilih rasio 9:16, 16:9, 1:1, atau 4:5.
        </p>
      </section>

      {(error || notice) && (
        <div
          role="status"
          className={`mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm ${
            error
              ? "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
              : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
          }`}
        >
          {error ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="min-w-0 flex-1 break-words">{error || notice}</span>
          <button type="button" aria-label="Tutup pesan" onClick={() => { setError(null); setNotice(null); }} className="text-xs underline">
            Tutup
          </button>
        </div>
      )}

      {/* Input */}
      <section className={`${card} mt-5 p-4 sm:p-5`}>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#F5ECE3] p-1 dark:bg-[#180F0C]" role="tablist">
          {(
            [
              { id: "youtube", label: "Link YouTube", short: "YouTube", icon: Youtube },
              { id: "gdrive", label: "Google Drive", short: "Drive", icon: HardDrive },
              { id: "upload", label: "Upload Lokal", short: "Upload", icon: Upload },
            ] as { id: SourceTab; label: string; short: string; icon: typeof Youtube }[]
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={`flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition sm:text-sm ${
                  active ? "bg-white text-[#3E2723] shadow-sm dark:bg-[#3E2723] dark:text-[#FBF8F4]" : "text-[#6D4C41] hover:text-[#3E2723] dark:text-[#D7B48C]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate sm:hidden">{t.short}</span>
                <span className="hidden truncate sm:inline">{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-4">
          {tab !== "upload" ? (
            <div>
              <label htmlFor="video-url" className={labelCls}>
                {tab === "youtube" ? "Link Video YouTube" : "Link Video Google Drive"}
              </label>
              <div className="relative">
                <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A66E43]" />
                <input
                  id="video-url"
                  type="url"
                  inputMode="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={tab === "youtube" ? "https://youtu.be/..." : "https://drive.google.com/file/d/..."}
                  className={`${inputCls} pl-9`}
                />
              </div>
              {tab === "gdrive" && (
                <p className="mt-1.5 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                  Pastikan izin file Google Drive diatur ke <b>&quot;Siapa saja yang memiliki link&quot;</b>.
                </p>
              )}
            </div>
          ) : (
            <div>
              <span className={labelCls}>File Video (MP4 / MOV / MKV / WEBM)</span>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) setFile(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition ${
                  dragOver ? "border-[#A66E43] bg-[#F5ECE3] dark:bg-[#3E2723]" : "border-[#D7B48C] bg-[#FBF8F4] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#180F0C] dark:hover:bg-[#3E2723]"
                }`}
              >
                <FileVideo className="h-8 w-8 text-[#A66E43]" />
                {file ? (
                  <p className="max-w-full break-all text-sm font-medium">
                    {file.name} <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">({formatBytes(file.size)})</span>
                  </p>
                ) : (
                  <p className="text-sm">
                    Seret &amp; lepas video di sini, atau <span className="font-semibold text-[#A66E43] underline">pilih file</span>
                  </p>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
              </div>
            </div>
          )}
        </div>

        <div className="mt-4">
          <label htmlFor="focus-topics" className={labelCls}>
            Fokus Poin / Topik Penting <span className="font-normal normal-case">(opsional)</span>
          </label>
          <input
            id="focus-topics"
            value={focusTopics}
            onChange={(e) => setFocusTopics(e.target.value)}
            placeholder="mis. tips jualan, modal kecil, strategi"
            className={inputCls}
          />
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <span className={labelCls}>Durasi Target Klip</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <ChipGroup
                options={[30, 60, 90, 120].map((d) => ({ value: d, label: `${d}d` }))}
                value={customDuration.trim() ? -1 : duration}
                onChange={(d) => {
                  setDuration(d);
                  setCustomDuration("");
                }}
                ariaLabel="Durasi target"
              />
              <input
                aria-label="Durasi kustom (detik)"
                type="number"
                min={10}
                max={300}
                value={customDuration}
                onChange={(e) => setCustomDuration(e.target.value)}
                placeholder="Kustom (detik)"
                className="w-32 rounded-lg border border-[#EADAC9] bg-[#FBF8F4] px-2.5 py-1.5 text-xs outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]"
              />
            </div>
          </div>
          {tab !== "upload" && (
            <div>
              <span className={labelCls}>Kualitas Unduhan Sumber</span>
              <ChipGroup options={QUALITY_OPTS} value={downloadQuality} onChange={setDownloadQuality} ariaLabel="Kualitas unduhan" />
            </div>
          )}
          <div>
            <span className={labelCls}>Jumlah Rekomendasi Klip</span>
            <ChipGroup
              options={[3, 5, 6, 8, 10].map((n) => ({ value: n, label: String(n) }))}
              value={maxHighlights}
              onChange={setMaxHighlights}
              ariaLabel="Jumlah rekomendasi"
            />
          </div>
          <div>
            <span className={labelCls}>Bahasa Ucapan</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)} className={inputCls}>
              <option value="auto">Deteksi otomatis</option>
              <option value="id">Bahasa Indonesia</option>
              <option value="en">English</option>
            </select>
          </div>
        </div>

        <div className="mt-4 rounded-xl bg-[#FBF8F4] p-3 text-xs text-[#6D4C41] dark:bg-[#180F0C] dark:text-[#D7B48C]">
          Default render: rasio <b>{settings.ratio}</b> · kualitas <b>{settings.quality}</b> · fokus <b>{FOCUS_OPTS.find((f) => f.value === settings.faceFocus)?.label}</b> · subtitle{" "}
          <b>{STYLE_OPTS.find((s) => s.value === settings.subtitleStyle)?.label}</b>. Bisa diubah per klip setelah analisis.
        </div>

        <button type="button" data-testid="analyze-button" onClick={startAnalyze} disabled={submitting || Boolean(processing)} className={`${btnPrimary} mt-4 w-full py-3 text-base`}>
          {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
          {submitting ? (uploadPct !== null ? `Mengunggah ${uploadPct}%...` : "Memulai analisis...") : "Analisis & Cari Poin Penting"}
        </button>
      </section>

      {/* Job */}
      <div ref={resultRef} />
      {job && (
        <section className={`${card} mt-5 p-4 sm:p-5`} data-testid="job-panel">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              {job.meta?.thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={job.meta.thumbnail} alt="" className="hidden h-16 w-28 shrink-0 rounded-lg object-cover sm:block" />
              ) : null}
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#A66E43]">Job {job.id}</p>
                <h3 className="break-words text-base font-bold sm:text-lg">{job.meta?.title || job.sourceUrl || "Video upload"}</h3>
                <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                  {job.meta?.uploader ? `${job.meta.uploader} · ` : ""}
                  {job.meta?.duration ? `Durasi ${formatTime(job.meta.duration)} · ` : ""}
                  {formatDateTime(job.createdAt)}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  job.status === "error"
                    ? "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                    : processing
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                      : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                }`}
              >
                {statusLabel(job.status)}
              </span>
              <button type="button" aria-label="Hapus job" onClick={() => askDeleteJob(job)} className="rounded-lg p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>

          {processing && (
            <div className="mt-4 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2 text-sm font-medium">
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#A66E43]" />
                  <span className="min-w-0 break-words">{job.stage || "Memproses..."}</span>
                </div>
                <span
                  className="shrink-0 text-2xl font-bold leading-none tabular-nums text-[#6D4C41] dark:text-[#E8C9A0] sm:text-3xl"
                  aria-live="polite"
                  data-testid="job-progress-pct"
                >
                  {jobProgress}%
                </span>
              </div>
              <div
                className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-[#EADAC9] dark:bg-[#3E2723]"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={jobProgress}
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#C69763] to-[#6D4C41] transition-all duration-300 ease-out"
                  style={{ width: `${Math.max(3, jobProgress)}%` }}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-full bg-[#EADAC9]/70 px-2 py-0.5 font-semibold text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#E8C9A0]">
                  {job.status === "rendering" ? "Render klip" : "Analisis video"}
                </span>
                {job.status === "analyzing" && transcriptSourceLabel(job) && (
                  <span className="rounded-full border border-[#D7B48C] px-2 py-0.5 font-medium text-[#6D4C41] dark:border-[#6D4C41] dark:text-[#D7B48C]">
                    {transcriptSourceLabel(job)}
                  </span>
                )}
              </div>
              {(job.logs || []).length > 0 && (
                <ul className="mt-2 max-h-32 space-y-0.5 overflow-y-auto font-mono text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                  {(job.logs || []).slice(-8).map((l, i) => (
                    <li key={i} className="break-words">
                      › {l}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {job.status === "error" && job.error && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{job.error}</span>
            </div>
          )}

          {!processing && job.meta?.transcriptSource && (job.status === "ready" || job.status === "done") && (
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded-full border border-[#D7B48C] bg-[#FBF8F4] px-2 py-0.5 font-medium text-[#6D4C41] dark:border-[#6D4C41] dark:bg-[#180F0C] dark:text-[#D7B48C]">
                {job.meta.transcriptSource === "youtube_subtitles" ? "Transkrip: Subtitle YouTube Instan" : "Transkrip: Whisper AI"}
              </span>
            </div>
          )}

          {/* Highlights */}
          {canEdit && highlights.length > 0 && (
            <div className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 text-base font-bold">
                  <Scissors className="h-4 w-4 text-[#A66E43]" /> Rekomendasi Klip ({highlights.length})
                </h4>
                <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">{selectedIds.length} dipilih</span>
              </div>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {highlights.map((h, i) => {
                  const d = drafts[h.id];
                  if (!d) return null;
                  const tone = scoreTone(h.score);
                  const s = parseTime(d.startText);
                  const e = parseTime(d.endText);
                  const dur = s !== null && e !== null ? Math.max(0, e - s) : h.endSec - h.startSec;
                  return (
                    <article
                      key={h.id}
                      data-testid="clip-card"
                      className={`rounded-2xl border p-3 transition sm:p-4 ${
                        d.selected ? "border-[#C69763] bg-[#FBF8F4] dark:bg-[#180F0C]" : "border-[#EADAC9] bg-white opacity-80 dark:border-[#3E2723] dark:bg-[#241713]"
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Pilih klip ${i + 1}`}
                          checked={d.selected}
                          onChange={(ev) => updateDraft(h.id, { selected: ev.target.checked })}
                          className="mt-1.5 h-4 w-4 shrink-0 accent-[#6D4C41]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {typeof h.score === "number" ? (
                              <span
                                className={`rounded-md px-2 py-0.5 text-xs font-bold ${
                                  tone === "high"
                                    ? "bg-emerald-600 text-white"
                                    : tone === "mid"
                                      ? "bg-[#C69763] text-white"
                                      : "bg-[#EADAC9] text-[#3E2723]"
                                }`}
                              >
                                Skor {h.score}
                              </span>
                            ) : (
                              <span className="rounded-md bg-[#6D4C41] px-2 py-0.5 text-xs font-bold text-white">Manual</span>
                            )}
                            <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                              {formatTime(h.startSec)} – {formatTime(h.endSec)} · {Math.round(dur)}d
                            </span>
                          </div>
                          <input
                            aria-label="Judul klip"
                            value={d.title}
                            onChange={(ev) => updateDraft(h.id, { title: ev.target.value })}
                            className="mt-2 w-full rounded-lg border border-transparent bg-transparent px-1 py-1 text-sm font-semibold outline-none hover:border-[#EADAC9] focus:border-[#A66E43] focus:bg-white dark:focus:bg-[#241713]"
                          />
                          {h.reason && <p className="mt-0.5 px-1 text-xs text-[#6D4C41] dark:text-[#D7B48C]">{h.reason}</p>}
                          {h.excerpt && <p className="mt-1.5 line-clamp-3 px-1 text-xs italic text-[#6D4C41]/90 dark:text-[#D7B48C]/90">“{h.excerpt}”</p>}
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1 text-xs">
                          Mulai
                          <input
                            value={d.startText}
                            onChange={(ev) => updateDraft(h.id, { startText: ev.target.value })}
                            className="w-20 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]"
                          />
                        </label>
                        <label className="flex items-center gap-1 text-xs">
                          Selesai
                          <input
                            value={d.endText}
                            onChange={(ev) => updateDraft(h.id, { endText: ev.target.value })}
                            className="w-20 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]"
                          />
                        </label>
                        <button type="button" onClick={() => updateDraft(h.id, { expanded: !d.expanded })} className={`${btnGhost} ml-auto px-2.5 py-1 text-xs`}>
                          Edit Klip <ChevronDown className={`h-3.5 w-3.5 transition ${d.expanded ? "rotate-180" : ""}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => doRender([h.id])}
                          disabled={rendering || Boolean(processing)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#3E2723] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#241713] disabled:opacity-50"
                        >
                          <Clapperboard className="h-3.5 w-3.5" /> Render Klip Ini
                        </button>
                      </div>

                      {d.expanded && (
                        <div className="mt-3 space-y-3 rounded-xl border border-[#EADAC9] bg-white p-3 dark:border-[#533B32] dark:bg-[#241713]">
                          <ClipSettingsEditor value={d.settings} onChange={(v) => updateDraft(h.id, { settings: v })} />
                          <div>
                            <div className="flex items-center justify-between">
                              <span className={labelCls}>Edit Subtitle ({d.subtitles.length} baris)</span>
                              <button
                                type="button"
                                onClick={() => updateDraft(h.id, { subtitles: [...d.subtitles, { start: d.subtitles.at(-1)?.end ?? 0, end: (d.subtitles.at(-1)?.end ?? 0) + 2, text: "" }] })}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#A66E43]"
                              >
                                <Plus className="h-3.5 w-3.5" /> Baris
                              </button>
                            </div>
                            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                              {d.subtitles.length === 0 && <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">Tidak ada subtitle.</p>}
                              {d.subtitles.map((line, li) => (
                                <div key={li} className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    step="0.1"
                                    aria-label="Mulai subtitle"
                                    value={line.start}
                                    onChange={(ev) => {
                                      const subs = d.subtitles.map((x, xi) => (xi === li ? { ...x, start: Number(ev.target.value) } : x));
                                      updateDraft(h.id, { subtitles: subs });
                                    }}
                                    className="w-16 rounded-md border border-[#EADAC9] bg-[#FBF8F4] px-1.5 py-1 text-xs dark:border-[#533B32] dark:bg-[#180F0C]"
                                  />
                                  <input
                                    type="number"
                                    step="0.1"
                                    aria-label="Selesai subtitle"
                                    value={line.end}
                                    onChange={(ev) => {
                                      const subs = d.subtitles.map((x, xi) => (xi === li ? { ...x, end: Number(ev.target.value) } : x));
                                      updateDraft(h.id, { subtitles: subs });
                                    }}
                                    className="w-16 rounded-md border border-[#EADAC9] bg-[#FBF8F4] px-1.5 py-1 text-xs dark:border-[#533B32] dark:bg-[#180F0C]"
                                  />
                                  <input
                                    aria-label="Teks subtitle"
                                    value={line.text}
                                    onChange={(ev) => {
                                      const subs = d.subtitles.map((x, xi) => (xi === li ? { ...x, text: ev.target.value } : x));
                                      updateDraft(h.id, { subtitles: subs });
                                    }}
                                    className="min-w-0 flex-1 rounded-md border border-[#EADAC9] bg-[#FBF8F4] px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#180F0C]"
                                  />
                                  <button
                                    type="button"
                                    aria-label="Hapus baris subtitle"
                                    onClick={() => updateDraft(h.id, { subtitles: d.subtitles.filter((_, xi) => xi !== li) })}
                                    className="rounded-md p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              <div className="mt-4 flex flex-col gap-3 rounded-xl bg-[#F5ECE3] p-3 sm:flex-row sm:items-center sm:justify-between dark:bg-[#180F0C]">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-[#6D4C41]" checked={deleteSourceAfter} onChange={(e) => setDeleteSourceAfter(e.target.checked)} />
                  Hapus video sumber setelah render (hemat disk)
                </label>
                <button
                  type="button"
                  onClick={() => doRender(selectedIds)}
                  disabled={rendering || Boolean(processing) || selectedIds.length === 0}
                  className={btnPrimary}
                >
                  {rendering || job.status === "rendering" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clapperboard className="h-4 w-4" />}
                  Render Semua Terpilih ({selectedIds.length})
                </button>
              </div>
            </div>
          )}

          {/* Manual clip & transcript */}
          {canEdit && (job.transcript || []).length > 0 && (
            <div className="mt-5 rounded-xl border border-[#EADAC9] dark:border-[#533B32]">
              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2.5 text-sm font-semibold"
              >
                <span className="flex items-center gap-2">
                  <Plus className="h-4 w-4 text-[#A66E43]" /> Tambah Klip Manual dari Transkrip ({(job.transcript || []).length} segmen)
                </span>
                <ChevronDown className={`h-4 w-4 transition ${showTranscript ? "rotate-180" : ""}`} />
              </button>
              {showTranscript && (
                <div className="border-t border-[#EADAC9] p-3 dark:border-[#533B32]">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="text-xs">
                      Mulai
                      <input value={manualStart} onChange={(e) => setManualStart(e.target.value)} placeholder="00:30" className="mt-1 block w-24 rounded-lg border border-[#EADAC9] bg-[#FBF8F4] px-2 py-1.5 text-xs dark:border-[#533B32] dark:bg-[#180F0C]" />
                    </label>
                    <label className="text-xs">
                      Selesai
                      <input value={manualEnd} onChange={(e) => setManualEnd(e.target.value)} placeholder="01:20" className="mt-1 block w-24 rounded-lg border border-[#EADAC9] bg-[#FBF8F4] px-2 py-1.5 text-xs dark:border-[#533B32] dark:bg-[#180F0C]" />
                    </label>
                    <button type="button" onClick={addManualRange} className={`${btnGhost} py-1.5 text-xs`}>
                      <Plus className="h-3.5 w-3.5" /> Tambah Rentang
                    </button>
                  </div>
                  <div className="relative mt-3">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A66E43]" />
                    <input value={transcriptQuery} onChange={(e) => setTranscriptQuery(e.target.value)} placeholder="Cari kata di transkrip..." className={`${inputCls} pl-9`} />
                  </div>
                  <ul className="mt-2 max-h-72 divide-y divide-[#EADAC9] overflow-y-auto dark:divide-[#3E2723]">
                    {filteredTranscript.map((seg) => (
                      <li key={seg.id} className="flex items-start gap-2 py-2 text-sm">
                        <span className="w-14 shrink-0 pt-0.5 font-mono text-xs text-[#A66E43]">{formatTime(seg.start)}</span>
                        <span className="min-w-0 flex-1 break-words">{seg.text}</span>
                        <button type="button" onClick={() => addManualFromSegment(seg.start)} className="shrink-0 rounded-lg border border-[#EADAC9] px-2 py-1 text-xs font-semibold hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]">
                          + Klip
                        </button>
                      </li>
                    ))}
                    {filteredTranscript.length === 0 && <li className="py-3 text-center text-xs text-[#6D4C41]">Tidak ada hasil.</li>}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Rendered */}
          {rendered.length > 0 && (
            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 text-base font-bold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Hasil Klip ({rendered.length})
                </h4>
                <a href={job.zipUrl || zipUrlFor(job.id)} className={btnGhost} download>
                  <Download className="h-4 w-4" /> Download Semua (ZIP)
                </a>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {rendered.map((c) => (
                  <div key={c.fileName} className="rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
                    <div className="flex justify-center overflow-hidden rounded-xl bg-black">
                      <video src={c.streamUrl} controls playsInline preload="metadata" className="max-h-[420px] w-full object-contain" />
                    </div>
                    <p className="mt-2 line-clamp-2 text-sm font-semibold">{c.title}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1 text-[11px]">
                      <span className="rounded-md bg-[#F5ECE3] px-1.5 py-0.5 dark:bg-[#3E2723]">{c.ratio}</span>
                      <span className="rounded-md bg-[#F5ECE3] px-1.5 py-0.5 dark:bg-[#3E2723]">
                        {c.width}×{c.height}
                      </span>
                      <span className="rounded-md bg-[#F5ECE3] px-1.5 py-0.5 dark:bg-[#3E2723]">{Math.round(c.durationSec)}d</span>
                      <span className="rounded-md bg-[#F5ECE3] px-1.5 py-0.5 dark:bg-[#3E2723]">{formatBytes(c.sizeBytes)}</span>
                      {c.tracking?.mode && (
                        <span className="rounded-md bg-[#F5ECE3] px-1.5 py-0.5 dark:bg-[#3E2723]">
                          Wajah {c.tracking.facesDetectedFrames ?? 0}/{c.tracking.totalSampledFrames ?? 0} frame
                        </span>
                      )}
                    </div>
                    <a href={c.downloadUrl} download className={`${btnPrimary} mt-3 w-full`}>
                      <Download className="h-4 w-4" /> Download MP4
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* History */}
      <section className={`${card} mt-5 p-4 sm:p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-bold">
            <History className="h-4 w-4 shrink-0 text-[#A66E43]" /> Riwayat Job
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {failedHistoryJobs.length > 0 && (
              <button
                type="button"
                data-testid="bulk-delete-failed"
                onClick={askBulkDeleteFailed}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-100 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Hapus Gagal ({failedHistoryJobs.length})</span>
              </button>
            )}
            {history.length > 0 && (
              <button
                type="button"
                data-testid="bulk-select-toggle"
                aria-pressed={selectMode}
                onClick={toggleSelectMode}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                  selectMode
                    ? "border-[#6D4C41] bg-[#6D4C41] text-white hover:bg-[#3E2723]"
                    : "border-[#EADAC9] bg-white text-[#3E2723] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]"
                }`}
              >
                <CheckSquare className="h-3.5 w-3.5 shrink-0" />
                <span>{selectMode ? "Selesai" : "Pilih Banyak"}</span>
              </button>
            )}
            <button type="button" onClick={refreshHistory} className={`${btnGhost} px-2.5 py-1.5 text-xs`}>
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${historyLoading ? "animate-spin" : ""}`} />
              <span>Muat ulang</span>
            </button>
          </div>
        </div>
        {selectMode && history.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 dark:border-[#533B32] dark:bg-[#180F0C]">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="bulk-select-all"
                disabled={selectableHistoryIds.length === 0}
                onClick={toggleSelectAllHistory}
                className={`${btnGhost} px-2.5 py-1.5 text-xs`}
              >
                {allSelectableSelected ? "Batal Pilih" : "Pilih Semua"}
              </button>
              <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">{validSelectedIds.length} terpilih</span>
            </div>
            <button
              type="button"
              data-testid="bulk-delete-selected"
              disabled={validSelectedIds.length === 0}
              onClick={askBulkDeleteSelected}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>Hapus Terpilih ({validSelectedIds.length})</span>
            </button>
          </div>
        )}
        {history.length === 0 ? (
          <p className="mt-3 text-sm text-[#6D4C41] dark:text-[#D7B48C]">Belum ada riwayat. Mulai analisis video pertamamu!</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#EADAC9] dark:divide-[#3E2723]">
            {history.map((h) => {
              const isActive = h.status === "analyzing" || h.status === "rendering";
              const checked = validSelectedIds.includes(h.id);
              return (
                <li key={h.id} className="flex items-center gap-2 py-2.5">
                  {selectMode && (
                    <input
                      type="checkbox"
                      data-testid={`history-checkbox-${h.id}`}
                      aria-label={`Pilih job ${h.meta?.title || h.id}`}
                      disabled={isActive}
                      checked={checked}
                      onChange={() => toggleSelectHistoryItem(h.id)}
                      title={isActive ? "Job sedang diproses dan tidak bisa dihapus" : undefined}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[#6D4C41] disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  )}
                  <button type="button" onClick={() => openJob(h.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    {h.meta?.thumbnail ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={h.meta.thumbnail} alt="" className="h-10 w-16 shrink-0 rounded-md object-cover" />
                    ) : (
                      <div className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md bg-[#F5ECE3] dark:bg-[#3E2723]">
                        <FileVideo className="h-4 w-4 text-[#A66E43]" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{h.meta?.title || h.sourceUrl || h.id}</p>
                      <p className="truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                        {statusLabel(h.status)} · {h.highlightsCount ?? 0} rekomendasi · {h.renderedCount ?? 0} klip · {formatDateTime(h.createdAt)}
                      </p>
                    </div>
                  </button>
                  <button type="button" aria-label={`Hapus ${h.id}`} onClick={() => askDeleteJob(h)} className="shrink-0 rounded-lg p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <footer className="mt-8 text-center text-xs text-[#6D4C41] dark:text-[#D7B48C]">Urus Klip · AI Video Clipper oleh Sabak Sentral</footer>

      {/* Settings modal */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4" onClick={() => setSettingsOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pengaturan default"
            className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-[#EADAC9] bg-white p-5 shadow-2xl sm:rounded-3xl dark:border-[#533B32] dark:bg-[#241713]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Settings2 className="h-5 w-5 text-[#A66E43]" /> Pengaturan Default
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <span className={labelCls}>Durasi Target Klip (detik)</span>
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={settingsDraft.targetDuration}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, targetDuration: Number(e.target.value) })}
                  className={inputCls}
                />
              </div>
              <div>
                <span className={labelCls}>Jumlah Rekomendasi</span>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={settingsDraft.maxHighlights}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, maxHighlights: Number(e.target.value) })}
                  className={inputCls}
                />
              </div>
              <div>
                <span className={labelCls}>Kualitas Unduhan Sumber</span>
                <ChipGroup options={QUALITY_OPTS} value={settingsDraft.downloadQuality} onChange={(downloadQuality) => setSettingsDraft({ ...settingsDraft, downloadQuality })} ariaLabel="Kualitas unduhan default" />
              </div>
            </div>
            <div className="mt-4">
              <ClipSettingsEditor value={pickClipSettings(settingsDraft)} onChange={(v) => setSettingsDraft({ ...settingsDraft, ...v })} />
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setSettingsOpen(false)} className={btnGhost}>
                Batal
              </button>
              <button type="button" onClick={askSaveSettings} className={btnPrimary}>
                Simpan Pengaturan Default
              </button>
            </div>
          </div>
        </div>
      )}

      <CookiesPanel open={cookiesOpen} onClose={() => setCookiesOpen(false)} status={cookies} onStatusChange={setCookies} requestConfirm={setConfirm} />
      <ConfirmModal config={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
