"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Clapperboard,
  Cookie,
  Bot,
  Download,
  ExternalLink,
  FileVideo,
  HardDrive,
  History,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Moon,
  MessageCircle,
  MoreVertical,
  Music2,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  Send,
  Upload,
  X,
  Youtube,
} from "lucide-react";
import { PotongSection, potongPartPublicUrl, type PotongHandle } from "./potong/PotongSection";
import { ConfirmModal } from "./ConfirmModal";
import { CookiesPanel } from "./CookiesPanel";
import { StoragePanel } from "./StoragePanel";
import { DownloadCountdown } from "./DownloadCountdown";
import { ChatPanel } from "./ChatPanel";
import { GeminiUsageStrip } from "./GeminiUsageStrip";
import { ManyPagePanel } from "./ManyPagePanel";
import { AutomationPanel } from "./AutomationPanel";
import { ChannelWatchPanel } from "./ChannelWatchPanel";
import { TelegramBotPanel } from "./TelegramBotPanel";
import { planChatActions, type ChatAction, type ManyPagePrefill } from "@/lib/chat";
import { AUTO_DELETED_MESSAGE, isJobGoneError } from "@/lib/countdown";
import {
  ChipGroup,
  ClipRenderSettings,
  QUALITY_OPTS,
  STYLE_OPTS,
} from "./ClipRenderSettings";
import { choicesOf, quickOf, rangeOf } from "@/lib/clip-options";
import {
  analyzeUpload,
  analyzeUrl,
  bulkDeleteJobs,
  deleteAiKey,
  deleteJob,
  deleteMusicItem,
  fetchAiSettings,
  fetchAutomationChannels,
  fetchAutomationStatus,
  fetchCookiesStatus,
  fetchHealth,
  fetchMusicLibrary,
  fetchOwnerSession,
  logoutOwner,
  fetchStorageSummary,
  saveAutomationRule,
  setAutomationEnabled,
  getJob,
  sendDownloadIntent,
  importMusicUrl,
  listJobsPage,
  fetchClipCaption,
  prepareManyPage,
  renderClips,
  runStorageCleanup,
  saveAiSettings,
  saveMusicDefaults,
  updateStorageRetention,
  uploadMusicFile,
  zipUrlFor,
} from "@/lib/api";
import { streamingCaptionHoldReason } from "@/lib/handoff-caption";
import { notifyGeminiUsageChanged } from "@/lib/gemini-cost";
import {
  BUILT_IN_NICHE_IDS,
  DEFAULT_DELETE_SOURCE_AFTER,
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_SETTINGS,
  clampMusicVolume,
  clampRange,
  cloneBuiltInNiches,
  formatBytes,
  formatDateTime,
  formatRetentionDuration,
  formatRetentionRule,
  resolveSummaryRetentionMinutes,
  formatStorageSize,
  formatTime,
  isDriveUrl,
  isJobFilesExpired,
  isYouTubeUrl,
  makeManualHighlight,
  mergeUniqueJobs,
  normalizeAppSettings,
  normalizeMusicDefaults,
  normalizeMusicMode,
  normalizeMusicNiches,
  parseTime,
  readDeleteSourceAfterPref,
  resolveMusicForClip,
  scoreTone,
  statusLabel,
  writeDeleteSourceAfterPref,
} from "@/lib/format";
import { fetchSharedSettings, fromShared, saveSharedPatch, saveSharedSettings, toShared } from "@/lib/server-settings";
import { useSharedSync } from "@/lib/useSharedSync";
import {
  applyClipEditChange,
  applyGlobalRenderStyleToAllDrafts,
  buildRenderClipPayload,
  normalizeClipSettings,
  pickClipSettings,
  resolveDisplayedClipSettings,
  syncGlobalRenderStyleToDrafts,
  syncHighlightsWithDrafts,
  type ClipDraft,
} from "@/lib/renderSync";
import type {
  AiSettingsStatus,
  AppSettings,
  ClipSettings,
  ConfirmDialogConfig,
  CookiesStatus,
  Highlight,
  JobRecord,
  MusicDefaults,
  MusicItem,
  MusicNicheConfig,
  Quality,
  RenderClipPayload,
  RenderedClip,
  RetentionMinutes,
  SourceTab,
  StorageSummary,
} from "@/lib/types";

const SETTINGS_KEY = "urus-klip-settings";
const THEME_KEY = "urus-klip-theme";
const HISTORY_PAGE_SIZE = 20;
const DURATION_RANGE = rangeOf("durasiTarget");
const COUNT_RANGE = rangeOf("jumlahKlip");

const card = "rounded-2xl border border-[#EADAC9] bg-white shadow-sm dark:border-[#3E2723] dark:bg-[#241713]";
const inputCls =
  "w-full rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 text-sm outline-none transition focus:border-[#A66E43] focus:ring-2 focus:ring-[#C69763]/30 dark:border-[#533B32] dark:bg-[#180F0C]";
const btnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-60";
const btnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[#EADAC9] bg-white px-3 py-2 text-sm font-medium transition hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:bg-[#241713] dark:hover:bg-[#3E2723]";
const menuItemCls =
  "flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium hover:bg-[#F5ECE3] dark:hover:bg-[#3E2723]";
const toggleCardCls = `${card} mt-5 flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-bold`;
const labelCls = "mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]";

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

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const GEMINI_MODEL_OPTS = [
  { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite — Default, Cepat & Hemat" },
  { value: "gemini-3.5-flash", label: "Gemini 3.5 Flash — Lebih Mendalam" },
  { value: "gemini-flash-latest", label: "Gemini Flash Latest" },
] as const;

export function UrusKlipApp() {
  const [dark, setDark] = useState(false);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [cookies, setCookies] = useState<CookiesStatus | null>(null);
  const [cookiesOpen, setCookiesOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmDialogConfig | null>(null);

  const [aiSettings, setAiSettings] = useState<AiSettingsStatus | null>(null);
  const [useAiAnalyze, setUseAiAnalyze] = useState(true);
  const aiToggleTouchedRef = useRef(false);
  const [geminiKeyInput, setGeminiKeyInput] = useState("");
  const [aiModelDraft, setAiModelDraft] = useState(DEFAULT_GEMINI_MODEL);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiPanelMsg, setAiPanelMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [musicItems, setMusicItems] = useState<MusicItem[]>([]);
  const [musicNiches, setMusicNiches] = useState<MusicNicheConfig[]>(() => cloneBuiltInNiches());
  const [musicLoading, setMusicLoading] = useState(false);
  const [musicBusy, setMusicBusy] = useState(false);
  const [musicNotice, setMusicNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renderStyle, setRenderStyle] = useState<ClipSettings>(() => pickClipSettings(DEFAULT_SETTINGS));
  const [renderStyleOpen, setRenderStyleOpen] = useState(true);
  const [formSettingsOpen, setFormSettingsOpen] = useState(false);
  const [clipStyleOpen, setClipStyleOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [integration, setIntegration] = useState<"automation" | "manypage" | "watch" | "telegram" | null>(null);
  const [section, setSection] = useState<"klip" | "potong">("klip");
  const potongRef = useRef<PotongHandle>(null);
  const [potongManyJob, setPotongManyJob] = useState<import("@/lib/potong-types").PotongJob | null>(null);
  const [handoffClipId, setHandoffClipId] = useState<string | null>(null);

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
  const [deleteSourceAfter, setDeleteSourceAfter] = useState(DEFAULT_DELETE_SOURCE_AFTER);
  const [rendering, setRendering] = useState(false);

  const [history, setHistory] = useState<JobRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyFailedCount, setHistoryFailedCount] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const loadedHistoryPagesRef = useRef(1);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);

  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageNotice, setStorageNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [manualStart, setManualStart] = useState("");
  const [manualEnd, setManualEnd] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [manyPageRequest, setManyPageRequest] = useState<ManyPagePrefill | null>(null);

  const applyDefaultSettings = useCallback((s: AppSettings) => {
    const nextClipStyle = pickClipSettings(s);
    setSettings(s);
    setSettingsDraft(s);
    setRenderStyle(nextClipStyle);
    setDrafts((prev) => syncGlobalRenderStyleToDrafts(prev, nextClipStyle));
    setMusicNiches(normalizeMusicNiches(s.musicNiches));
    setDuration(s.targetDuration);
    setDownloadQuality(s.downloadQuality);
    setMaxHighlights(s.maxHighlights);
    setLanguage(s.language);
  }, []);

  const [syncReady, setSyncReady] = useState(false);
  const initialMusicRef = useRef<Promise<void> | null>(null);

  // Init: theme, settings, worker, cookies, history
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
    let local = DEFAULT_SETTINGS;
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        local = normalizeAppSettings(JSON.parse(raw) as Partial<AppSettings>);
        applyDefaultSettings(local);
      }
    } catch {}
    setDeleteSourceAfter(readDeleteSourceAfterPref());
  }, [applyDefaultSettings]);

  const applyAiStatus = useCallback((st: AiSettingsStatus, forceToggleSync = false) => {
    setAiSettings(st);
    setAiModelDraft(st.aiModel || DEFAULT_GEMINI_MODEL);
    if (forceToggleSync || !aiToggleTouchedRef.current) {
      setUseAiAnalyze(Boolean(st.hasGeminiKey && st.aiEnabled));
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const h = await fetchHealth();
      setWorkerOnline(Boolean(h.ok));
      if (typeof h.hasGeminiKey === "boolean") {
        applyAiStatus({
          ok: true,
          aiEnabled: Boolean(h.aiEnabled),
          hasGeminiKey: h.hasGeminiKey,
          aiModel: h.aiModel || DEFAULT_GEMINI_MODEL,
          aiProvider: h.aiProvider || "gemini",
        });
      }
    } catch {
      setWorkerOnline(false);
    }
    try {
      setCookies(await fetchCookiesStatus());
    } catch {
      setCookies(null);
    }
    try {
      const s = await fetchAiSettings();
      applyAiStatus(s);
    } catch {
      // worker offline or older endpoint
    }
  }, [applyAiStatus]);

  const applyMusicDefaultsToState = useCallback(
    (def: Partial<MusicDefaults>, options?: { persistLocal?: boolean; overwriteAllDrafts?: boolean }) => {
      const normalized = normalizeMusicDefaults(def);
      const clipMusicPatch = {
        musicEnabled: normalized.musicEnabled,
        musicMode: normalized.musicMode,
        musicId: normalized.musicId,
        musicVolume: normalized.musicVolume,
      };
      setMusicNiches(normalized.niches);
      setSettings((prev) => {
        const next: AppSettings = { ...prev, ...clipMusicPatch, musicNiches: normalized.niches };
        if (options?.persistLocal) {
          try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
          } catch {}
        }
        return next;
      });
      setSettingsDraft((prev) => ({ ...prev, ...clipMusicPatch, musicNiches: normalized.niches }));
      setRenderStyle((prev) => ({ ...prev, ...clipMusicPatch }));
      setDrafts((prev) => {
        const next: Record<string, ClipDraft> = {};
        for (const [id, dr] of Object.entries(prev)) {
          if (options?.overwriteAllDrafts) {
            next[id] = { ...dr, musicCustomized: false, settings: { ...dr.settings, ...clipMusicPatch } };
          } else if (!dr.musicCustomized && !dr.customized) {
            next[id] = { ...dr, settings: { ...dr.settings, ...clipMusicPatch } };
          } else if (!dr.musicCustomized) {
            next[id] = { ...dr, settings: { ...dr.settings, ...clipMusicPatch } };
          } else {
            next[id] = dr;
          }
        }
        return next;
      });
    },
    [],
  );

  const refreshMusic = useCallback(async () => {
    setMusicLoading(true);
    try {
      const data = await fetchMusicLibrary();
      setMusicItems(data.items || []);
      if (data.defaults) {
        applyMusicDefaultsToState(data.defaults);
      }
    } catch {
      // worker offline or older endpoint
    } finally {
      setMusicLoading(false);
    }
  }, [applyMusicDefaultsToState]);

  const refreshStorage = useCallback(async () => {
    setStorageLoading(true);
    try {
      const summary = await fetchStorageSummary();
      setStorageSummary(summary);
    } catch {
      // worker offline atau belum mendukung endpoint storage
    } finally {
      setStorageLoading(false);
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const pagesToFetch = Math.max(1, loadedHistoryPagesRef.current);
      let merged: JobRecord[] = [];
      let total = 0;
      let hasMore = false;
      let failedCount = 0;
      let lastLoadedPage = 1;

      for (let p = 1; p <= pagesToFetch; p++) {
        const res = await listJobsPage(p, HISTORY_PAGE_SIZE);
        merged = mergeUniqueJobs(merged, res.jobs);
        total = res.total;
        hasMore = res.hasMore;
        failedCount = res.failedCount;
        lastLoadedPage = p;
        if (!res.hasMore || res.jobs.length === 0) break;
      }

      loadedHistoryPagesRef.current = lastLoadedPage;
      setHistory(merged);
      setHistoryTotal(total);
      setHistoryPage(lastLoadedPage);
      setHistoryHasMore(hasMore);
      setHistoryFailedCount(failedCount);
      setSelectedHistoryIds((prev) => prev.filter((id) => merged.some((j) => j.id === id)));
    } catch {
      // worker offline
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadMoreHistory = async () => {
    if (historyLoadingMore || !historyHasMore) return;
    setHistoryLoadingMore(true);
    try {
      const nextPage = historyPage + 1;
      const res = await listJobsPage(nextPage, HISTORY_PAGE_SIZE);
      setHistory((prev) => mergeUniqueJobs(prev, res.jobs));
      setHistoryPage(nextPage);
      loadedHistoryPagesRef.current = nextPage;
      setHistoryTotal(res.total);
      setHistoryHasMore(res.hasMore);
      setHistoryFailedCount(res.failedCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat riwayat berikutnya.");
    } finally {
      setHistoryLoadingMore(false);
    }
  };

  // Default yang diubah dari bot Telegram menyusul dari server, setelah default musik dimuat.
  useEffect(() => {
    let local = DEFAULT_SETTINGS;
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) local = normalizeAppSettings(JSON.parse(raw) as Partial<AppSettings>);
    } catch {}
    initialMusicRef.current ??= refreshMusic();
    void Promise.all([fetchSharedSettings(), initialMusicRef.current]).then(([shared]) => {
      if (shared) {
        const merged = normalizeAppSettings(fromShared(shared, local));
        // Daftar niche milik perpustakaan musik worker, bukan bagian pengaturan bersama.
        setSettings((prev) => ({ ...merged, musicNiches: prev.musicNiches }));
        setSettingsDraft((prev) => ({ ...merged, musicNiches: prev.musicNiches }));
        const style = pickClipSettings(merged);
        setRenderStyle(style);
        setDrafts((prev) => syncGlobalRenderStyleToDrafts(prev, style));
        setDuration(merged.targetDuration);
        setCustomDuration("");
        setDownloadQuality(merged.downloadQuality);
        setMaxHighlights(merged.maxHighlights);
        setLanguage(merged.language);
        if (typeof shared.hapusSumber === "boolean") setDeleteSourceAfter(shared.hapusSumber);
        if (shared.judulAI === false) {
          aiToggleTouchedRef.current = true;
          setUseAiAnalyze(false);
        }
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
        } catch {}
      }
      setSyncReady(true);
    });
  }, [refreshMusic]);

  // Form utama -> server: judul sendiri dan fokus topik khusus per video, jadi tidak ikut otomatis.
  const typedDuration = customDuration.trim() ? Number(customDuration) : duration;
  const formShared = useMemo(() => {
    const out = toShared({
      ...settings,
      ...renderStyle,
      targetDuration: typedDuration,
      maxHighlights,
      downloadQuality,
      language,
    });
    delete out.teksJudul;
    if (!(typedDuration >= DURATION_RANGE.min && typedDuration <= DURATION_RANGE.max)) delete out.durasiTarget;
    out.hapusSumber = deleteSourceAfter;
    return out;
  }, [settings, renderStyle, typedDuration, maxHighlights, downloadQuality, language, deleteSourceAfter]);
  useSharedSync(formShared, syncReady);

  useEffect(() => {
    refreshStatus();
    refreshHistory();
    refreshStorage();
    const t = setInterval(refreshStatus, 30000);
    return () => clearInterval(t);
  }, [refreshStatus, refreshHistory, refreshStorage]);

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
          refreshStorage();
          notifyGeminiUsageChanged();
          if (j.status === "error") setError(j.error || "Proses gagal.");
        }
      } catch {}
    };
    const t = setInterval(tick, 2500);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [jobId, jobStatus, refreshHistory, refreshStorage]);

  // Hitung mundur unduh: sinkronkan dengan worker & tangani penghapusan otomatis
  const autoDeleteActive = Boolean(jobId && jobStatus === "done" && job?.autoDeleteAfterDownload);
  const handleAutoDeleted = useCallback(() => {
    setJob(null);
    setManualHighlights([]);
    setDrafts({});
    setError(null);
    setNotice(AUTO_DELETED_MESSAGE);
    refreshHistory();
    refreshStorage();
  }, [refreshHistory, refreshStorage]);

  useEffect(() => {
    if (!autoDeleteActive || !jobId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const j = await getJob(jobId);
        if (cancelled) return;
        if (!j.autoDeleteAfterDownload) {
          setJob((prev) => (prev && prev.id === jobId ? { ...prev, autoDeleteAfterDownload: false } : prev));
          return;
        }
        setJob((prev) =>
          prev && prev.id === jobId
            ? {
                ...prev,
                autoDeleteAfterDownload: j.autoDeleteAfterDownload,
                downloadDeadlineAt: j.downloadDeadlineAt,
                downloadState: j.downloadState,
                downloadedClips: j.downloadedClips,
                serverTime: j.serverTime,
              }
            : prev
        );
      } catch (e) {
        if (!cancelled && isJobGoneError(e)) handleAutoDeleted();
      }
    };
    const t = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [autoDeleteActive, jobId, handleAutoDeleted]);

  const onDownloadClick = useCallback(() => {
    if (!jobId) return;
    setJob((prev) => (prev && prev.id === jobId && prev.autoDeleteAfterDownload ? { ...prev, downloadState: "downloading" } : prev));
    sendDownloadIntent(jobId).then((r) => {
      if (r.gone) handleAutoDeleted();
    });
  }, [jobId, handleAutoDeleted]);

  const highlights = useMemo<Highlight[]>(() => [...(job?.highlights || []), ...manualHighlights], [job?.highlights, manualHighlights]);

  // Build & sync drafts when highlights or global renderStyle change (keep explicit per-clip overrides)
  useEffect(() => {
    setDrafts((prev) => syncHighlightsWithDrafts(prev, highlights, renderStyle));
  }, [highlights, renderStyle]);

  const updateDraft = (id: string, patch: Partial<ClipDraft>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...patch } }));

  const handleGlobalRenderStyleChange = (nextStyle: ClipSettings) => {
    const normalized = normalizeClipSettings(nextStyle);
    setRenderStyle(normalized);
    setDrafts((prev) => syncGlobalRenderStyleToDrafts(prev, normalized));
  };

  const applyRenderStyleToAll = () => {
    setDrafts((prev) => applyGlobalRenderStyleToAllDrafts(prev, renderStyle));
    setNotice("Pengaturan tampilan, bingkai & musik diterapkan ke semua klip.");
  };

  const startAnalyze = async (override: ReturnType<typeof planChatActions>["form"] = {}) => {
    const sourceTab = override.tab ?? tab;
    const sourceUrl = override.url ?? url;
    const topics = override.focusTopics ?? focusTopics;
    const highlightsWanted = override.maxHighlights ?? maxHighlights;
    setError(null);
    setNotice(null);
    const targetDuration = override.targetDuration ?? (customDuration.trim() ? Number(customDuration) : duration);
    if (!Number.isFinite(targetDuration) || targetDuration < DURATION_RANGE.min || targetDuration > DURATION_RANGE.max) {
      setError(`Durasi target harus antara ${DURATION_RANGE.min} sampai ${DURATION_RANGE.max} detik.`);
      return;
    }
    if (sourceTab !== "upload") {
      const u = sourceUrl.trim();
      if (!u) {
        setError(sourceTab === "youtube" ? "Masukkan link YouTube dulu ya." : "Masukkan link Google Drive dulu ya.");
        return;
      }
      if (sourceTab === "youtube" && !isYouTubeUrl(u)) {
        setError("Link tidak terlihat seperti link YouTube. Contoh: https://youtu.be/xxxx");
        return;
      }
      if (sourceTab === "gdrive" && !isDriveUrl(u)) {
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
    // Pengaturan yang dipakai sekarang menjadi titik mulai bot Telegram.
    void saveSharedPatch({
      ...formShared,
      durasiTarget: Math.round(targetDuration),
      ...(aiSettings?.hasGeminiKey ? { judulAI: useAiAnalyze } : {}),
    });
    try {
      const aiEnabledForJob = Boolean(aiSettings?.hasGeminiKey && useAiAnalyze);
      let res: { jobId: string; job: JobRecord };
      if (sourceTab === "upload" && file) {
        setUploadPct(0);
        res = await analyzeUpload(
          file,
          { focusTopics: topics, targetDuration, maxHighlights: highlightsWanted, language: override.language ?? language, aiEnabled: aiEnabledForJob },
          setUploadPct,
        );
      } else {
        res = await analyzeUrl({
          sourceType: sourceTab === "gdrive" ? "gdrive" : "youtube",
          url: sourceUrl.trim(),
          downloadQuality: override.downloadQuality ?? downloadQuality,
          focusTopics: topics,
          targetDuration,
          maxHighlights: highlightsWanted,
          language: override.language ?? language,
          aiEnabled: aiEnabledForJob,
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
          refreshStorage();
        } catch (e) {
          setError(e instanceof Error ? e.message : "Gagal menghapus job.");
          throw e;
        }
      },
    });
  };

  const failedHistoryJobs = useMemo(() => history.filter((h) => h.status === "error"), [history]);
  const totalFailedJobs = Math.max(historyFailedCount, failedHistoryJobs.length);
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
      refreshStorage();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal menghapus job.");
      throw e;
    }
  };

  const askBulkDeleteFailed = () => {
    const count = totalFailedJobs;
    if (count === 0) return;
    setConfirm({
      title: "Hapus semua job gagal?",
      message: `Apakah Anda yakin ingin menghapus ${count} job gagal? Semua file video dan klip di dalamnya akan ikut terhapus.`,
      cancelLabel: "Batal",
      confirmLabel: "Hapus",
      tone: "danger",
      onConfirm: () => runBulkDelete({ status: "error" }),
    });
  };

  const askSaveRetention = (minutes: RetentionMinutes) => {
    const ruleDesc = formatRetentionRule(minutes);
    setConfirm({
      title: "Simpan pengaturan retensi?",
      message: `Apakah Anda yakin ingin menyimpan pengaturan retensi? ${ruleDesc}.`,
      cancelLabel: "Batal",
      confirmLabel: "Ya, Simpan",
      tone: "primary",
      onConfirm: async () => {
        setStorageBusy(true);
        setStorageNotice(null);
        try {
          const updated = await updateStorageRetention(minutes);
          setStorageSummary(updated);
          const saved = resolveSummaryRetentionMinutes(updated);
          const msg =
            saved > 0
              ? `Pengaturan retensi disimpan: auto-hapus file video setelah ${formatRetentionDuration(saved)}.`
              : "Pengaturan retensi disimpan: auto-hapus dinonaktifkan.";
          setStorageNotice({ tone: "ok", text: msg });
          setNotice(msg);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal menyimpan pengaturan retensi.";
          setStorageNotice({ tone: "err", text: msg });
          throw e;
        } finally {
          setStorageBusy(false);
        }
      },
    });
  };

  const askCleanupStorageNow = () => {
    const savedMinutes = resolveSummaryRetentionMinutes(storageSummary);
    const lastActive =
      storageSummary?.lastActiveRetentionMinutes && storageSummary.lastActiveRetentionMinutes > 0
        ? storageSummary.lastActiveRetentionMinutes
        : 10;
    const minutesHint = savedMinutes > 0 ? savedMinutes : lastActive;
    const durationHint = formatRetentionDuration(minutesHint);
    const extraInfo =
      storageSummary && savedMinutes === 0
        ? `Auto-hapus sedang nonaktif, pembersihan manual akan memakai batas ${durationHint}. Catatan riwayat teks tetap disimpan.`
        : `File video yang lebih lama dari ${durationHint} akan dihapus, sedangkan catatan riwayat teks tetap disimpan.`;
    setConfirm({
      title: "Bersihkan file video lama sekarang?",
      message: `Apakah Anda yakin ingin menghapus file video lama? ${extraInfo}`,
      cancelLabel: "Batal",
      confirmLabel: "Ya, Bersihkan",
      tone: "danger",
      onConfirm: async () => {
        setStorageBusy(true);
        setStorageNotice(null);
        try {
          const res = await runStorageCleanup();
          if (res.summary) {
            setStorageSummary(res.summary);
          } else {
            await refreshStorage();
          }
          await refreshHistory();
          if (job?.id) {
            try {
              const freshJob = await getJob(job.id);
              setJob(freshJob);
            } catch {
              // abaikan bila job sudah dihapus
            }
          }
          const summaryMsg =
            res.deletedFiles > 0
              ? `Pembersihan selesai: ${res.deletedFiles} file dihapus, hemat ${formatStorageSize(res.freedBytes)} (${res.cleanedJobs} job dibersihkan).`
              : `Tidak ada file video lama yang melewati batas ${formatRetentionDuration(res.retentionMinutesUsed ?? minutesHint)}.`;
          setStorageNotice({ tone: "ok", text: summaryMsg });
          setNotice(summaryMsg);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal membersihkan file video lama.";
          setStorageNotice({ tone: "err", text: msg });
          throw e;
        } finally {
          setStorageBusy(false);
        }
      },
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

  const openSettingsModal = () => {
    setSettingsDraft(settings);
    setGeminiKeyInput("");
    setAiModelDraft(aiSettings?.aiModel || DEFAULT_GEMINI_MODEL);
    setAiPanelMsg(null);
    setSettingsOpen(true);
    fetchAiSettings()
      .then((s) => applyAiStatus(s))
      .catch(() => {});
  };

  const askSaveAiKey = () => {
    const trimmedKey = geminiKeyInput.trim();
    if (!trimmedKey && !aiSettings?.hasGeminiKey) {
      setAiPanelMsg({ tone: "err", text: "Masukkan Gemini API Key terlebih dahulu." });
      return;
    }
    if (trimmedKey && /[\r\n\s]/.test(trimmedKey)) {
      setAiPanelMsg({ tone: "err", text: "API Key tidak boleh mengandung spasi atau baris baru." });
      return;
    }
    const replacingKey = Boolean(trimmedKey);
    setConfirm({
      title: replacingKey ? "Simpan Key AI Gemini?" : "Simpan Model AI Gemini?",
      message: replacingKey
        ? `API Key Gemini akan disimpan aman di server worker (tidak pernah dikirim balik ke browser) dengan model ${aiModelDraft}.`
        : `Model AI Gemini akan diperbarui menjadi ${aiModelDraft}.`,
      confirmLabel: "Ya, Simpan",
      tone: "primary",
      onConfirm: async () => {
        setAiBusy(true);
        setAiPanelMsg(null);
        try {
          const updated = await saveAiSettings({
            ...(trimmedKey ? { geminiApiKey: trimmedKey, aiEnabled: true } : {}),
            aiModel: aiModelDraft,
          });
          aiToggleTouchedRef.current = false;
          applyAiStatus(updated, true);
          setGeminiKeyInput("");
          setAiPanelMsg({
            tone: "ok",
            text: replacingKey
              ? `Key AI Gemini tersimpan aman (model ${updated.aiModel}).`
              : `Model AI Gemini diperbarui ke ${updated.aiModel}.`,
          });
          setNotice("Pengaturan AI Gemini berhasil disimpan.");
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal menyimpan pengaturan AI Gemini.";
          setAiPanelMsg({ tone: "err", text: msg });
          throw e;
        } finally {
          setAiBusy(false);
        }
      },
    });
  };

  const askDeleteAiKey = () => {
    setConfirm({
      title: "Hapus Key AI Gemini?",
      message: "API Key Gemini akan dihapus dari worker. Analisis video berikutnya akan memakai Mode Lokal sampai key baru dipasang.",
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: async () => {
        setAiBusy(true);
        setAiPanelMsg(null);
        try {
          const updated = await deleteAiKey();
          aiToggleTouchedRef.current = false;
          applyAiStatus(updated, true);
          setGeminiKeyInput("");
          setAiPanelMsg({ tone: "ok", text: "Key AI Gemini berhasil dihapus. Mode Lokal aktif." });
          setNotice("Key AI Gemini telah dihapus.");
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal menghapus key AI Gemini.";
          setAiPanelMsg({ tone: "err", text: msg });
          throw e;
        } finally {
          setAiBusy(false);
        }
      },
    });
  };

  const handleImportMusicUrl = async (rawUrl: string): Promise<MusicItem | null> => {
    setMusicBusy(true);
    setMusicNotice(null);
    try {
      const res = await importMusicUrl(rawUrl);
      setMusicItems(res.items || []);
      setMusicNotice({ tone: "ok", text: `Musik "${res.item.name}" berhasil diambil dan disimpan permanen.` });
      setNotice(`Musik "${res.item.name}" berhasil ditambahkan.`);
      return res.item;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Gagal mengambil audio dari link.";
      setMusicNotice({ tone: "err", text: msg });
      return null;
    } finally {
      setMusicBusy(false);
    }
  };

  const handleUploadMusicFile = async (pickedFile: File): Promise<MusicItem | null> => {
    setMusicBusy(true);
    setMusicNotice(null);
    try {
      const res = await uploadMusicFile(pickedFile);
      setMusicItems(res.items || []);
      setMusicNotice({ tone: "ok", text: `Musik "${res.item.name}" berhasil diunggah dan disimpan permanen.` });
      setNotice(`Musik "${res.item.name}" berhasil ditambahkan.`);
      return res.item;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Gagal mengunggah file musik.";
      setMusicNotice({ tone: "err", text: msg });
      return null;
    } finally {
      setMusicBusy(false);
    }
  };

  const askDeleteMusic = (item: MusicItem) => {
    setConfirm({
      title: "Hapus musik latar?",
      message: `Musik "${item.name}" akan dihapus permanen dari server worker.`,
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: async () => {
        setMusicBusy(true);
        setMusicNotice(null);
        try {
          const res = await deleteMusicItem(item.id);
          setMusicItems(res.items || []);
          const clearDeletedId = (curId: string | null) => (curId === item.id ? null : curId);
          const clearNiches = (list: MusicNicheConfig[] | undefined) =>
            normalizeMusicNiches(list).map((n) => (n.musicId === item.id ? { ...n, musicId: null } : n));
          setMusicNiches((prev) => clearNiches(prev));
          setSettings((prev) => ({
            ...prev,
            musicId: clearDeletedId(prev.musicId),
            musicNiches: clearNiches(prev.musicNiches),
          }));
          setSettingsDraft((prev) => ({
            ...prev,
            musicId: clearDeletedId(prev.musicId),
            musicNiches: clearNiches(prev.musicNiches),
          }));
          setRenderStyle((prev) => ({
            ...prev,
            musicId: clearDeletedId(prev.musicId),
          }));
          setDrafts((prev) => {
            const next: Record<string, ClipDraft> = {};
            for (const [id, dr] of Object.entries(prev)) {
              next[id] =
                dr.settings.musicId === item.id
                  ? { ...dr, settings: { ...dr.settings, musicId: null } }
                  : dr;
            }
            return next;
          });
          setMusicNotice({ tone: "ok", text: `Musik "${item.name}" berhasil dihapus.` });
          setNotice(`Musik "${item.name}" telah dihapus.`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal menghapus musik.";
          setMusicNotice({ tone: "err", text: msg });
          throw e;
        } finally {
          setMusicBusy(false);
        }
      },
    });
  };

  const handleMusicNichesChange = (nextNiches: MusicNicheConfig[]) => {
    const normalized = normalizeMusicNiches(nextNiches);
    setMusicNiches(normalized);
    setSettingsDraft((prev) => ({ ...prev, musicNiches: normalized }));
  };

  const askDeleteNiche = (niche: MusicNicheConfig) => {
    if (niche.id === "umum" || BUILT_IN_NICHE_IDS.has(niche.id)) {
      setMusicNotice({ tone: "err", text: "Niche bawaan tidak dapat dihapus." });
      return;
    }
    setConfirm({
      title: "Hapus niche kustom?",
      message: `Niche "${niche.label}" akan dihapus dari daftar musik otomatis. Klip tanpa niche khusus akan fallback ke Umum / Default.`,
      confirmLabel: "Ya, Hapus Niche",
      tone: "danger",
      onConfirm: async () => {
        setMusicBusy(true);
        setMusicNotice(null);
        const filtered = normalizeMusicNiches(musicNiches.filter((n) => n.id !== niche.id));
        try {
          const res = await saveMusicDefaults({
            musicEnabled: Boolean(renderStyle.musicEnabled),
            musicMode: normalizeMusicMode(renderStyle.musicMode, DEFAULT_MUSIC_MODE),
            musicId: renderStyle.musicId || null,
            musicVolume: clampMusicVolume(renderStyle.musicVolume, DEFAULT_MUSIC_VOLUME),
            niches: filtered,
          });
          applyMusicDefaultsToState(res.defaults, { persistLocal: true });
          setMusicNotice({ tone: "ok", text: `Niche "${niche.label}" berhasil dihapus.` });
          setNotice(`Niche "${niche.label}" telah dihapus.`);
        } catch {
          // Tetap hapus di state lokal bila worker belum terhubung
          handleMusicNichesChange(filtered);
          setMusicNotice({ tone: "ok", text: `Niche "${niche.label}" dihapus dari daftar (klik Simpan Seterusnya saat worker online).` });
        } finally {
          setMusicBusy(false);
        }
      },
    });
  };

  const askApplyMusicDefaults = (nextDefaults: MusicDefaults) => {
    const normalized = normalizeMusicDefaults(nextDefaults);
    const chosen = musicItems.find((m) => m.id === normalized.musicId);
    const configuredNicheCount = normalized.niches.filter((n) => Boolean(n.musicId)).length;
    const summary = normalized.musicEnabled
      ? normalized.musicMode === "auto_niche"
        ? `Mode Auto per Niche aktif (${configuredNicheCount} niche punya lagu)`
        : chosen
          ? `Mode 1 Lagu Manual: "${chosen.name}" aktif dengan volume ${normalized.musicVolume}%`
          : `Mode 1 Lagu Manual aktif (volume ${normalized.musicVolume}%)`
      : `Musik latar dimatikan (mode ${normalized.musicMode === "auto_niche" ? "Auto per Niche" : "1 Lagu Manual"})`;
    setConfirm({
      title: "Simpan pengaturan musik seterusnya?",
      message: `${summary}. Pengaturan ini beserta daftar niche akan disimpan permanen di server worker dan perangkat ini untuk semua klip berikutnya.`,
      confirmLabel: "Ya, Simpan Seterusnya",
      tone: "primary",
      onConfirm: async () => {
        setMusicBusy(true);
        setMusicNotice(null);
        try {
          const res = await saveMusicDefaults(normalized);
          applyMusicDefaultsToState(res.defaults, { persistLocal: true, overwriteAllDrafts: true });
          setMusicNotice({ tone: "ok", text: "Pengaturan musik & niche tersimpan permanen untuk seterusnya." });
          setNotice("Default musik latar & niche berhasil disimpan seterusnya.");
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Gagal menyimpan pengaturan musik permanen.";
          setMusicNotice({ tone: "err", text: msg });
          throw e;
        } finally {
          setMusicBusy(false);
        }
      },
    });
  };

  const musicDefaultsFor = (style: ClipSettings): MusicDefaults => ({
    musicEnabled: Boolean(style.musicEnabled),
    musicMode: normalizeMusicMode(style.musicMode, DEFAULT_MUSIC_MODE),
    musicId: style.musicId || null,
    musicVolume: clampMusicVolume(style.musicVolume, DEFAULT_MUSIC_VOLUME),
    niches: musicNiches,
  });

  const currentMusicDefaults = useMemo<MusicDefaults>(
    () => ({
      musicEnabled: Boolean(renderStyle.musicEnabled),
      musicMode: normalizeMusicMode(renderStyle.musicMode, DEFAULT_MUSIC_MODE),
      musicId: renderStyle.musicId || null,
      musicVolume: clampMusicVolume(renderStyle.musicVolume, DEFAULT_MUSIC_VOLUME),
      niches: musicNiches,
    }),
    [renderStyle.musicEnabled, renderStyle.musicMode, renderStyle.musicId, renderStyle.musicVolume, musicNiches],
  );

  const musicPanelProps = {
    musicItems,
    musicNiches,
    onMusicNichesChange: handleMusicNichesChange,
    onDeleteNiche: askDeleteNiche,
    musicLoading,
    musicBusy,
    musicNotice,
    onImportMusicUrl: handleImportMusicUrl,
    onUploadMusicFile: handleUploadMusicFile,
    onDeleteMusic: askDeleteMusic,
    onApplyMusicDefaults: askApplyMusicDefaults,
  };

  const askSaveSettings = () => {
    setConfirm({
      title: "Simpan pengaturan default?",
      message: "Pengaturan ini akan dipakai sebagai default untuk analisis dan klip berikutnya, di web maupun di bot Telegram.",
      confirmLabel: "Ya, Simpan",
      tone: "primary",
      onConfirm: () => {
        const s = normalizeAppSettings({ ...settingsDraft, musicNiches });
        const nextClipStyle = pickClipSettings(s);
        setSettings(s);
        setSettingsDraft(s);
        setRenderStyle(nextClipStyle);
        setDrafts((prev) => syncGlobalRenderStyleToDrafts(prev, nextClipStyle));
        setMusicNiches(normalizeMusicNiches(s.musicNiches));
        setDuration(s.targetDuration);
        setDownloadQuality(s.downloadQuality);
        setMaxHighlights(s.maxHighlights);
        setLanguage(s.language);
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
        } catch {}
        setSettingsOpen(false);
        setNotice("Pengaturan default tersimpan.");
        void saveSharedSettings(s).then((ok) => {
          if (!ok) setNotice("Pengaturan tersimpan di perangkat ini, tetapi belum tersinkron ke bot Telegram.");
        });
      },
    });
  };

  const buildPayload = (
    h: Highlight,
    fromDrafts: Record<string, ClipDraft> = drafts,
    style: ClipSettings = renderStyle,
  ): RenderClipPayload | null => {
    const d = fromDrafts[h.id];
    if (!d) return null;
    return buildRenderClipPayload({
      highlight: h,
      draft: d,
      globalStyle: style,
      musicDefaults: musicDefaultsFor(style),
      maxDurationSec: job?.meta?.duration,
    });
  };

  const doRender = async (
    ids: string[],
    fromDrafts: Record<string, ClipDraft> = drafts,
    style: ClipSettings = renderStyle,
  ) => {
    if (!job) return;
    const clips = highlights.filter((h) => ids.includes(h.id)).map((h) => buildPayload(h, fromDrafts, style)).filter((c): c is RenderClipPayload => Boolean(c));
    if (clips.length === 0) {
      setError("Pilih minimal satu klip untuk dirender.");
      return;
    }
    setError(null);
    setNotice(null);
    setRendering(true);
    try {
      const res = await renderClips(job.id, clips, deleteSourceAfter, musicDefaultsFor(style));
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
  const jobFilesExpired = isJobFilesExpired(job);
  const anyRenderedClipAvailable = !jobFilesExpired && rendered.some((c) => c.fileAvailable !== false);
  const hasGeminiKey = Boolean(aiSettings?.hasGeminiKey);
  const jobAnalysisSource = job?.analysisSource || job?.meta?.analysisSource;

  // --- Urus Jadwal ---
  const scheduleInJadwal = async (c: RenderedClip) => {
    if (!job) return;
    const id = job.id;
    // Tab dibuka saat klik (sebelum await) agar tidak diblokir browser.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setHandoffClipId(c.id);
    setError(null);
    const title = c.title.replace(/\*/g, "").trim();
    try {
      const packed = await fetchClipCaption({ jobId: id, clipId: c.id });
      const caption = packed.caption;
      const hold = streamingCaptionHoldReason(packed);
      if (hold) throw new Error(hold);
      // Tahan file di worker dulu (hapus otomatis 60 detik), tanpa membuat draft ManyPage.
      let held = false;
      try {
        held = (await prepareManyPage({ jobId: id, clipId: c.id, caption, channelIds: [] })).filesHeld;
      } catch (err) {
        if (packed.required) throw err instanceof Error ? err : new Error("Link versi lengkap belum tersedia. Penjadwalan ditahan.");
        // Validasi ManyPage gagal: worker tetap sudah menahan file sebelum memvalidasi.
      }
      const res = await fetch("/api/jadwal/handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "compose",
          clip: {
            jobId: id,
            file: c.fileName,
            title,
            caption,
            videoUrl: c.streamUrl,
            thumbnailUrl: c.thumbnailUrl,
            aspectRatio: c.ratio,
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; url?: string; error?: string } | null;
      if (!data?.ok || !data.url) throw new Error(data?.error || "Gagal membuka Urus Jadwal.");
      // Status hitung mundur di layar mengikuti worker.
      const fresh = held ? null : await getJob(id).catch(() => null);
      if (held || fresh) {
        setJob((prev) =>
          prev && prev.id === id
            ? { ...prev, autoDeleteAfterDownload: fresh?.autoDeleteAfterDownload ?? false, downloadDeadlineAt: fresh?.downloadDeadlineAt ?? null }
            : prev,
        );
      }
      if (tab) tab.location.href = data.url;
      else window.location.assign(data.url);
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : "Gagal membuka Urus Jadwal.");
    } finally {
      setHandoffClipId(null);
    }
  };

  const formSummary = [
    `${customDuration.trim() || duration}d`,
    tab !== "upload" ? downloadQuality : null,
    renderStyle.ratio,
    hasGeminiKey && useAiAnalyze ? "AI Aktif" : "Mode Lokal",
  ]
    .filter(Boolean)
    .join(" · ");

  // --- Chat asisten ---
  const buildChatState = () => ({
    form: {
      tab,
      url,
      focusTopics,
      targetDuration: customDuration.trim() ? Number(customDuration) : duration,
      maxHighlights,
      downloadQuality,
      language,
    },
    job: job ? { id: job.id, status: job.status, title: job.meta?.title, durationSec: job.meta?.duration } : null,
    clips: highlights.map((h) => ({
      id: h.id,
      title: drafts[h.id]?.title || h.title,
      start: drafts[h.id]?.startText,
      end: drafts[h.id]?.endText,
      score: h.score,
      selected: Boolean(drafts[h.id]?.selected),
    })),
    renderedClips: rendered.map((c) => ({ id: c.id, title: c.title })),
    renderSettings: renderStyle,
    music: musicItems.map((m) => ({ id: m.id, name: m.name })),
    section,
    potong: potongRef.current?.getChatState() || null,
  });

  const handleChatActions = (actions: ChatAction[]): string | null => {
    const plan = planChatActions(
      {
        highlights,
        drafts,
        renderStyle,
        musicIds: musicItems.map((m) => m.id),
        canRender: Boolean(canEdit) && !processing && !rendering && !jobFilesExpired,
        maxDurationSec: job?.meta?.duration,
      },
      actions,
    );
    const skipped = [...new Set(plan.skipped)];
    if (!plan.lines.length) return skipped.join(" ") || "Tidak ada aksi yang bisa dijalankan.";
    setConfirm({
      title: "Jalankan aksi dari chat?",
      message: [...plan.lines, ...skipped.map((s) => `Dilewati: ${s}`)].map((l) => `• ${l}`).join("\n"),
      confirmLabel: "Ya, Jalankan",
      onConfirm: async () => {
        const f = plan.form;
        if (f.tab) setTab(f.tab);
        if (f.url !== undefined) setUrl(f.url);
        if (f.focusTopics !== undefined) setFocusTopics(f.focusTopics);
        if (f.targetDuration !== undefined) {
          setDuration(f.targetDuration);
          setCustomDuration(String(f.targetDuration));
        }
        if (f.maxHighlights !== undefined) setMaxHighlights(f.maxHighlights);
        if (f.downloadQuality) setDownloadQuality(f.downloadQuality);
        if (f.language) setLanguage(f.language);
        setRenderStyle(plan.renderStyle);
        setDrafts(plan.drafts);
        // Tidak di-await: progres tampil di halaman, error tampil di banner.
        if (plan.startAnalyze) {
          if (submitting || processing) setError("Masih ada proses berjalan. Coba lagi setelah selesai.");
          else void startAnalyze(f);
        }
        if (plan.renderIds) void doRender(plan.renderIds, plan.drafts, plan.renderStyle);
        if (plan.potong.length) {
          setSection("potong");
          try {
            await potongRef.current?.applyChatActions(plan.potong);
            setPotongManyJob(potongRef.current?.getActiveJob() || null);
          } catch (e) {
            setError(e instanceof Error ? e.message : "Aksi potong dari chat gagal.");
            throw e;
          }
        }
        if (plan.manypage) {
          // Bila sekalian render, klip baru belum ada: panel cukup terisi setelah render selesai.
          if (plan.renderIds) setNotice("Setelah render selesai, buka menu ⋮ → Kirim manual ke ManyPage, lalu \"Siapkan pengiriman\" (dalam 60 detik).");
          else {
            setPotongManyJob(null);
            setIntegration("manypage");
            setManyPageRequest(plan.manypage);
          }
        }
        if (plan.automation.length) {
          try {
          const session = await fetchOwnerSession();
          if (!session.loggedIn) {
            window.location.reload();
            throw new Error("Sesi pemilik habis. Login lagi di halaman depan, lalu ulangi konfirmasi.");
          }
          const status = await fetchAutomationStatus();
          const channels = (await fetchAutomationChannels()).channels;
          for (const action of plan.automation) {
            if (action.type === "save_automation_rule") {
              const existing = action.id
                ? status.rules.find((r) => r.id === action.id)
                : action.name
                  ? status.rules.find((r) => r.name === action.name)
                  : undefined;
              const channel =
                channels.find((c) => c.id === (action.channelId || existing?.channelId)) ||
                channels.find((c) => c.name === (action.channelName || existing?.channelName));
              if (!channel) throw new Error("Channel tujuan ManyPage tidak ditemukan. Sebutkan nama channel yang ada.");
              await saveAutomationRule({
                id: existing?.id,
                name: action.name || existing?.name,
                source: action.source || existing?.source,
                channelId: channel.id,
                times: action.times || existing?.times,
                clipsPerVideo: action.clipsPerVideo || existing?.clipsPerVideo,
                focusTopics: action.focusTopics !== undefined ? action.focusTopics : existing?.focusTopics || "",
                targetDuration: action.targetDuration || existing?.targetDuration || 60,
              });
            } else if (action.type === "set_automation_enabled") {
              const rule = action.id
                ? status.rules.find((r) => r.id === action.id)
                : status.rules.find((r) => r.name === action.name);
              if (!rule) throw new Error("Aturan auto-posting tidak ditemukan.");
              await setAutomationEnabled(rule.id, action.enabled);
            }
          }
          setIntegration("automation");
          setNotice("Perubahan auto-posting disimpan. Aturan baru tetap nonaktif sampai diaktifkan.");
          } catch (e) {
            setError(e instanceof Error ? e.message : "Gagal menyimpan auto-posting.");
            throw e;
          }
        }
      },
    });
    return null;
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-3 pb-24 pt-3 sm:px-6 sm:pt-5">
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
            data-testid="ai-status-badge"
            onClick={openSettingsModal}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
              hasGeminiKey
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "border-[#EADAC9] bg-[#F5ECE3] text-[#6D4C41] hover:bg-[#EADAC9] dark:border-[#533B32] dark:bg-[#3E2723] dark:text-[#D7B48C]"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>{hasGeminiKey ? "AI Gemini Aktif" : "Mode Lokal"}</span>
          </button>
          <button
            type="button"
            aria-label="Pengaturan default"
            onClick={openSettingsModal}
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
          <button
            type="button"
            data-testid="logout-button"
            aria-label="Keluar"
            onClick={() =>
              setConfirm({
                title: "Keluar dari Urus Klip?",
                message: "Sesi pemilik akan diakhiri. Untuk memakai aplikasi lagi, login sekali di halaman depan.",
                confirmLabel: "Ya, Keluar",
                tone: "danger",
                onConfirm: async () => {
                  try {
                    await logoutOwner();
                    window.location.assign("/");
                  } catch (e) {
                    setError(e instanceof Error ? e.message : "Gagal keluar.");
                    throw e;
                  }
                },
              })
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-[#EADAC9] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Keluar</span>
          </button>
          <button
            type="button"
            data-testid="more-menu-button"
            aria-label="Menu lainnya"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            className="rounded-full border border-[#EADAC9] p-2 hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div
                role="menu"
                data-testid="more-menu"
                onKeyDown={(e) => e.key === "Escape" && setMenuOpen(false)}
                className="absolute right-2 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-[#EADAC9] bg-white p-1.5 shadow-2xl dark:border-[#533B32] dark:bg-[#241713]"
              >
                <a role="menuitem" href="/api/jadwal/handoff" target="_blank" rel="noopener" onClick={() => setMenuOpen(false)} className={menuItemCls}>
                  <Calendar className="h-4 w-4 shrink-0 text-[#A66E43]" />
                  <span className="min-w-0 flex-1">Integrasi ManyPage · Urus Jadwal</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
                </a>
                {(
                  [
                    { id: "automation", label: "Auto-Posting Rutin", icon: Bot },
                    { id: "watch", label: "Auto-Clipper Daftar YouTube", icon: Youtube },
                    { id: "manypage", label: "Kirim manual ke ManyPage", icon: Send },
                    { id: "telegram", label: "Hubungkan Bot Telegram", icon: MessageCircle },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      if (m.id === "manypage") {
                        setPotongManyJob(section === "potong" ? potongRef.current?.getActiveJob() || null : null);
                      }
                      setIntegration(m.id);
                    }}
                    className={menuItemCls}
                  >
                    <m.icon className="h-4 w-4 shrink-0 text-[#A66E43]" />
                    <span className="min-w-0 flex-1">{m.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  data-testid="menu-logout"
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirm({
                      title: "Keluar dari Urus Klip?",
                      message: "Sesi pemilik akan diakhiri. Untuk memakai aplikasi lagi, login sekali di halaman depan.",
                      confirmLabel: "Ya, Keluar",
                      tone: "danger",
                      onConfirm: async () => {
                        try {
                          await logoutOwner();
                          window.location.assign("/");
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "Gagal keluar.");
                          throw e;
                        }
                      },
                    });
                  }}
                  className={menuItemCls}
                >
                  <LogOut className="h-4 w-4 shrink-0 text-[#A66E43]" />
                  <span className="min-w-0 flex-1">Keluar</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      <div role="tablist" aria-label="Bagian aplikasi" className="mt-4 grid grid-cols-2 gap-2 rounded-2xl bg-[#F5ECE3] p-1.5 dark:bg-[#1B120E]">
        <button type="button" role="tab" data-testid="section-klip" aria-selected={section === "klip"} onClick={() => setSection("klip")} className={`rounded-xl px-3 py-2.5 text-sm font-bold ${section === "klip" ? "bg-[#3E2723] text-white dark:bg-[#A66E43]" : "text-[#6D4C41] dark:text-[#D7B48C]"}`}>
          Urus Klip
        </button>
        <button type="button" role="tab" data-testid="section-potong" aria-selected={section === "potong"} onClick={() => setSection("potong")} className={`rounded-xl px-3 py-2.5 text-sm font-bold ${section === "potong" ? "bg-[#3E2723] text-white dark:bg-[#A66E43]" : "text-[#6D4C41] dark:text-[#D7B48C]"}`}>
          Urus Potong
        </button>
      </div>

      {(error || notice) && section === "potong" && (
        <div role="status" className={`mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm ${error ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>
          <span className="min-w-0 flex-1 break-words">{error || notice}</span>
          <button type="button" aria-label="Tutup pesan" onClick={() => { setError(null); setNotice(null); }} className="text-xs underline">Tutup</button>
        </div>
      )}

      <div className={section === "potong" ? "" : "hidden"}>
        <PotongSection
          ref={potongRef}
          cookies={cookies}
          requestConfirm={setConfirm}
          onOpenCookies={() => setCookiesOpen(true)}
          onOpenManyPage={(prefill) => {
            setPotongManyJob(potongRef.current?.getActiveJob() || null);
            setManyPageRequest(prefill || {});
            setIntegration("manypage");
          }}
          onSchedulePart={async (potongJob, partIndex) => {
            const part = potongPartPublicUrl(potongJob, partIndex);
            if (!part) throw new Error("Part tidak ditemukan.");
            const tab = window.open("", "_blank");
            if (tab) tab.opener = null;
            try {
              let videoUrl = part.streamUrl;
              const packed = await fetchClipCaption({
                jobId: potongJob.id,
                clipId: part.filename,
                filename: part.filename,
                source: "potong",
              });
              const hold = streamingCaptionHoldReason(packed);
              if (hold) throw new Error(hold);
              try {
                const held = await prepareManyPage({
                  jobId: potongJob.id,
                  clipId: part.filename,
                  filename: part.filename,
                  source: "potong",
                  caption: packed.caption,
                  title: part.title,
                  channelIds: [],
                });
                if (held.summary?.videoUrl) videoUrl = held.summary.videoUrl;
              } catch (err) {
                if (packed.required) throw err instanceof Error ? err : new Error("Link versi lengkap belum tersedia. Penjadwalan ditahan.");
                // Worker Clip lama belum menyalin part: pakai URL publik worker Potong.
              }
              const res = await fetch("/api/jadwal/handoff", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "compose",
                  clip: {
                    jobId: potongJob.id,
                    file: part.filename,
                    title: part.title,
                    caption: packed.caption,
                    videoUrl,
                    thumbnailUrl: potongJob.thumbnail,
                    aspectRatio: "16:9",
                  },
                }),
              });
              const data = (await res.json().catch(() => null)) as { ok?: boolean; url?: string; error?: string } | null;
              if (!data?.ok || !data.url) throw new Error(data?.error || "Gagal membuka Urus Jadwal.");
              if (tab) tab.location.href = data.url;
              else window.location.assign(data.url);
            } catch (e) {
              tab?.close();
              setError(e instanceof Error ? e.message : "Gagal membuka Urus Jadwal.");
            }
          }}
        />
      </div>

      <div className={section === "klip" ? "" : "hidden"}>
      <div className="mt-4">
        <GeminiUsageStrip testId="klip-gemini-usage" requestConfirm={setConfirm} />
      </div>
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

        <div className="mt-4 rounded-xl border border-[#EADAC9] dark:border-[#533B32]">
          <button
            type="button"
            data-testid="form-settings-toggle"
            aria-expanded={formSettingsOpen}
            onClick={() => setFormSettingsOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold">Pengaturan Klip &amp; Render</span>
              {!formSettingsOpen && (
                <span data-testid="form-settings-summary" className="block truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                  {formSummary}
                </span>
              )}
            </span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-[#A66E43] transition ${formSettingsOpen ? "rotate-180" : ""}`} />
          </button>
          {formSettingsOpen && (
        <div className="border-t border-[#EADAC9] px-3 pb-3 dark:border-[#533B32]">
        <div className="mt-3">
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
                options={quickOf("durasiTarget").map((d) => ({ value: d, label: `${d}d` }))}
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
                min={DURATION_RANGE.min}
                max={DURATION_RANGE.max}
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
              options={quickOf("jumlahKlip").map((n) => ({ value: n, label: String(n) }))}
              value={maxHighlights}
              onChange={setMaxHighlights}
              ariaLabel="Jumlah rekomendasi"
            />
          </div>
          <div>
            <span className={labelCls}>Bahasa Ucapan</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)} className={inputCls}>
              {choicesOf("bahasa").map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Toggle Analisis & Judul AI (Gemini Flash) */}
        <div className="mt-4 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 dark:border-[#533B32] dark:bg-[#180F0C]">
          <div className="flex items-start justify-between gap-3">
            <label
              htmlFor="toggle-ai-analyze"
              className={`flex min-w-0 flex-1 items-start gap-2.5 ${hasGeminiKey ? "cursor-pointer" : "cursor-not-allowed opacity-75"}`}
            >
              <input
                id="toggle-ai-analyze"
                data-testid="toggle-ai-analyze"
                type="checkbox"
                checked={hasGeminiKey && useAiAnalyze}
                disabled={!hasGeminiKey}
                onChange={(e) => {
                  aiToggleTouchedRef.current = true;
                  setUseAiAnalyze(e.target.checked);
                  void saveSharedPatch({ judulAI: e.target.checked });
                }}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#6D4C41]"
              />
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
                  <span>Analisis &amp; Judul AI (Gemini Flash)</span>
                  {hasGeminiKey && (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {aiSettings?.aiModel || DEFAULT_GEMINI_MODEL}
                    </span>
                  )}
                </span>
                {hasGeminiKey ? (
                  <span className="mt-0.5 block text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                    {useAiAnalyze
                      ? "Aktif: pilih momen paling menarik & buat judul hook otomatis (1 panggilan hemat token)."
                      : "Dimatikan: memakai analisis heuristik lokal di perangkat."}
                  </span>
                ) : (
                  <span className="mt-0.5 block text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                    Key Gemini belum terpasang (saat ini Mode Lokal). Pasang API Key di <b>Pengaturan → AI Gemini</b>.
                  </span>
                )}
              </span>
            </label>
            {!hasGeminiKey && (
              <button
                type="button"
                onClick={openSettingsModal}
                className="shrink-0 rounded-lg border border-[#EADAC9] bg-white px-2.5 py-1 text-xs font-semibold text-[#6D4C41] transition hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#D7B48C] dark:hover:bg-[#3E2723]"
              >
                Pasang Key
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] dark:border-[#533B32] dark:bg-[#180F0C]">
          <button
            type="button"
            onClick={() => setRenderStyleOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]"
          >
            <span className="min-w-0 truncate">
              Pengaturan Render &amp; Preview 9:16 ·{" "}
              <span className="font-normal text-[#6D4C41] dark:text-[#D7B48C]">
                {renderStyle.titleFormat === "bottom_white_card"
                  ? "Kotak Putih Bawah"
                  : renderStyle.titleFormat === "top_quote"
                    ? "Quote Atas"
                    : "Tanpa Judul"}{" "}
                · {renderStyle.frameEnabled ? "Bingkai Aktif" : "Tanpa Bingkai"} ·{" "}
                {STYLE_OPTS.find((s) => s.value === renderStyle.subtitleStyle)?.label}
                {renderStyle.musicEnabled
                  ? renderStyle.musicMode === "auto_niche"
                    ? " · Musik Auto Niche"
                    : renderStyle.musicId
                      ? ` · Musik ${clampMusicVolume(renderStyle.musicVolume, DEFAULT_MUSIC_VOLUME)}%`
                      : " · Musik Aktif"
                  : ""}
              </span>
            </span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-[#A66E43] transition ${renderStyleOpen ? "rotate-180" : ""}`} />
          </button>
          {renderStyleOpen && (
            <div className="border-t border-[#EADAC9] p-3 sm:p-4 dark:border-[#533B32]">
              <ClipRenderSettings
                value={renderStyle}
                onChange={handleGlobalRenderStyleChange}
                sampleTitle={highlights[0]?.title}
                {...musicPanelProps}
              />
            </div>
          )}
        </div>

        </div>
          )}
        </div>

        <button type="button" data-testid="analyze-button" onClick={() => startAnalyze()} disabled={submitting || Boolean(processing)} className={`${btnPrimary} mt-4 w-full py-3 text-base`}>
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
                {job.streamingLink ? (
                  <p className="mt-1 break-all text-xs">
                    Versi lengkap:{" "}
                    <a href={job.streamingLink} target="_blank" rel="noreferrer" className="font-semibold underline">
                      {job.streamingLink}
                    </a>
                  </p>
                ) : job.sourceType === "youtube" ? (
                  <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                    {job.streamingError || "Versi lengkap belum tersimpan di Urus Streaming. Pengiriman ditahan."}
                  </p>
                ) : null}
                <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                  {job.meta?.uploader ? `${job.meta.uploader} · ` : ""}
                  {job.meta?.duration ? `Durasi ${formatTime(job.meta.duration)} · ` : ""}
                  {formatDateTime(job.createdAt)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {jobFilesExpired && (
                <span
                  data-testid="job-expired-badge"
                  className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                >
                  File dibersihkan (riwayat tersimpan)
                </span>
              )}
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

          {jobFilesExpired && (
            <div
              data-testid="job-expired-notice"
              className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2.5 text-xs leading-relaxed text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">
                File video mentah &amp; klip untuk job ini sudah dibersihkan otomatis
                {job.filesCleanedAt ? ` pada ${formatDateTime(job.filesCleanedAt)}` : ""}. Catatan riwayat teks, transkrip, dan daftar klip tetap tersimpan.
              </span>
            </div>
          )}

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

          {!processing && (job.meta?.transcriptSource || jobAnalysisSource) && (job.status === "ready" || job.status === "done") && (
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
              {job.meta?.transcriptSource && (
                <span className="rounded-full border border-[#D7B48C] bg-[#FBF8F4] px-2 py-0.5 font-medium text-[#6D4C41] dark:border-[#6D4C41] dark:bg-[#180F0C] dark:text-[#D7B48C]">
                  {job.meta.transcriptSource === "youtube_subtitles" ? "Transkrip: Subtitle YouTube Instan" : "Transkrip: Whisper AI"}
                </span>
              )}
              {jobAnalysisSource && (
                <span
                  data-testid="job-analysis-source"
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                    jobAnalysisSource === "gemini"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                      : "border-[#EADAC9] bg-[#F5ECE3] text-[#6D4C41] dark:border-[#533B32] dark:bg-[#3E2723] dark:text-[#D7B48C]"
                  }`}
                >
                  {jobAnalysisSource === "gemini" ? <Sparkles className="h-3 w-3 shrink-0" /> : null}
                  {jobAnalysisSource === "gemini" ? "AI Gemini" : "Lokal"}
                </span>
              )}
            </div>
          )}

          {/* Highlights */}
          {canEdit && highlights.length > 0 && (
            <div className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="flex items-center gap-2 text-base font-bold">
                    <Scissors className="h-4 w-4 text-[#A66E43]" /> Rekomendasi Klip ({highlights.length})
                  </h4>
                  {jobAnalysisSource && (
                    <span
                      data-testid="highlights-source-badge"
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                        jobAnalysisSource === "gemini"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                          : "border-[#EADAC9] bg-[#F5ECE3] text-[#6D4C41] dark:border-[#533B32] dark:bg-[#3E2723] dark:text-[#D7B48C]"
                      }`}
                    >
                      {jobAnalysisSource === "gemini" ? <Sparkles className="h-3 w-3 shrink-0" /> : null}
                      {jobAnalysisSource === "gemini" ? "AI Gemini" : "Lokal"}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={applyRenderStyleToAll} className={`${btnGhost} px-2.5 py-1 text-xs`}>
                    Terapkan Tampilan ke Semua Klip
                  </button>
                  <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">{selectedIds.length} dipilih</span>
                </div>
              </div>
              <div className="mt-3 rounded-2xl border border-[#EADAC9] bg-white p-3 sm:p-4 dark:border-[#533B32] dark:bg-[#241713]">
                <button
                  type="button"
                  aria-expanded={clipStyleOpen}
                  onClick={() => setClipStyleOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left text-xs font-bold uppercase tracking-wide text-[#A66E43]"
                >
                  <span className="min-w-0">Pengaturan Tampilan &amp; Render Semua Klip (Live Preview)</span>
                  <ChevronDown className={`h-4 w-4 shrink-0 transition ${clipStyleOpen ? "rotate-180" : ""}`} />
                </button>
                {clipStyleOpen && (
                  <div className="mt-3">
                    <ClipRenderSettings
                      value={renderStyle}
                      onChange={handleGlobalRenderStyleChange}
                      sampleTitle={drafts[highlights[0]?.id]?.title || highlights[0]?.title}
                      {...musicPanelProps}
                    />
                  </div>
                )}
              </div>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {highlights.map((h, i) => {
                  const d = drafts[h.id];
                  if (!d) return null;
                  const tone = scoreTone(h.score);
                  const s = parseTime(d.startText);
                  const e = parseTime(d.endText);
                  const dur = s !== null && e !== null ? Math.max(0, e - s) : h.endSec - h.startSec;
                  const resolvedMusic = resolveMusicForClip({
                    niche: h.niche,
                    musicOverride: Boolean(d.musicCustomized),
                    clipMusicEnabled: d.settings.musicEnabled,
                    clipMusicId: d.settings.musicId,
                    clipMusicVolume: d.settings.musicVolume,
                    defaults: currentMusicDefaults,
                    items: musicItems,
                  });
                  const musicBadgeText = d.musicCustomized
                    ? resolvedMusic.musicEnabled && resolvedMusic.musicName
                      ? `Manual: ${resolvedMusic.musicName} (${resolvedMusic.musicVolume}%)`
                      : "Musik: Mati (Manual)"
                    : currentMusicDefaults.musicEnabled
                      ? resolvedMusic.musicEnabled && resolvedMusic.musicName
                        ? resolvedMusic.source === "umum_fallback"
                          ? `Auto (Umum): ${resolvedMusic.musicName} (${resolvedMusic.musicVolume}%)`
                          : resolvedMusic.source === "default_fallback"
                            ? `Auto (Default): ${resolvedMusic.musicName} (${resolvedMusic.musicVolume}%)`
                            : resolvedMusic.source === "manual"
                              ? `${resolvedMusic.musicName} (${resolvedMusic.musicVolume}%)`
                              : `Auto: ${resolvedMusic.musicName} (${resolvedMusic.musicVolume}%)`
                        : "Belum ada lagu niche"
                      : "Musik nonaktif";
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
                            <span
                              data-testid="clip-niche-badge"
                              className="inline-flex max-w-full items-center gap-1 rounded-md border border-[#EADAC9] bg-[#F5ECE3] px-1.5 py-0.5 text-[11px] font-semibold text-[#6D4C41] dark:border-[#533B32] dark:bg-[#3E2723] dark:text-[#E8C9A0]"
                            >
                              <Tag className="h-3 w-3 shrink-0" />
                              <span className="truncate">{resolvedMusic.nicheLabel}</span>
                            </span>
                            <span
                              data-testid="clip-music-badge"
                              title={musicBadgeText}
                              className={`inline-flex max-w-[210px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                                resolvedMusic.musicEnabled
                                  ? d.musicCustomized
                                    ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                  : "border-[#EADAC9] bg-white/80 text-[#6D4C41] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#D7B48C]"
                              }`}
                            >
                              <Music2 className="h-3 w-3 shrink-0" />
                              <span className="truncate">{musicBadgeText}</span>
                            </span>
                            {d.customized && (
                              <span
                                data-testid="clip-visual-custom-badge"
                                className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                              >
                                Tampilan kustom
                              </span>
                            )}
                            <span className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                              {formatTime(h.startSec)} – {formatTime(h.endSec)} · {Math.round(dur)}d
                            </span>
                          </div>
                          <input
                            aria-label="Judul klip"
                            value={d.title}
                            onChange={(ev) => updateDraft(h.id, { title: ev.target.value, titleEdited: true })}
                            placeholder="Edit judul klip... (pakai *kata* untuk warna aksen)"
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
                          disabled={rendering || Boolean(processing) || jobFilesExpired}
                          title={jobFilesExpired ? "File video sumber sudah dibersihkan otomatis" : undefined}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#3E2723] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#241713] disabled:opacity-50"
                        >
                          <Clapperboard className="h-3.5 w-3.5" /> Render Klip Ini
                        </button>
                      </div>

                      {d.expanded && (() => {
                        const effectiveClipSettings = resolveDisplayedClipSettings(
                          d,
                          renderStyle,
                          currentMusicDefaults,
                          resolvedMusic,
                        );
                        return (
                        <div className="mt-3 space-y-3 rounded-xl border border-[#EADAC9] bg-white p-3 dark:border-[#533B32] dark:bg-[#241713]">
                          <ClipRenderSettings
                            value={effectiveClipSettings}
                            onChange={(v) => {
                              setDrafts((prev) => {
                                const current = prev[h.id];
                                if (!current) return prev;
                                return {
                                  ...prev,
                                  [h.id]: applyClipEditChange(current, effectiveClipSettings, v),
                                };
                              });
                            }}
                            sampleTitle={d.title}
                            compact
                            clipNiche={h.niche || "umum"}
                            clipMusicOverride={Boolean(d.musicCustomized)}
                            resolvedClipMusic={resolvedMusic}
                            onResetClipMusicOverride={() =>
                              updateDraft(h.id, {
                                musicCustomized: false,
                                settings: {
                                  ...d.settings,
                                  musicEnabled: currentMusicDefaults.musicEnabled,
                                  musicMode: currentMusicDefaults.musicMode,
                                  musicId: currentMusicDefaults.musicId,
                                  musicVolume: currentMusicDefaults.musicVolume,
                                },
                              })
                            }
                            {...musicPanelProps}
                          />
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
                        );
                      })()}
                    </article>
                  );
                })}
              </div>

              <div className="mt-4 flex flex-col gap-3 rounded-xl bg-[#F5ECE3] p-3 sm:flex-row sm:items-center sm:justify-between dark:bg-[#180F0C]">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[#6D4C41]"
                    checked={deleteSourceAfter}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setDeleteSourceAfter(next);
                      writeDeleteSourceAfterPref(next);
                    }}
                  />
                  Hapus video sumber setelah render (hemat disk)
                </label>
                <button
                  type="button"
                  onClick={() => doRender(selectedIds)}
                  disabled={rendering || Boolean(processing) || selectedIds.length === 0 || jobFilesExpired}
                  title={jobFilesExpired ? "File video sumber sudah dibersihkan otomatis" : undefined}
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
                {anyRenderedClipAvailable ? (
                  <a href={job.zipUrl || zipUrlFor(job.id)} onClick={onDownloadClick} className={btnGhost} download>
                    <Download className="h-4 w-4" /> Download Semua (ZIP)
                  </a>
                ) : (
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                    File dibersihkan (riwayat tersimpan)
                  </span>
                )}
              </div>
              {job.autoDeleteAfterDownload && anyRenderedClipAvailable && (
                <DownloadCountdown state={job.downloadState} deadlineAt={job.downloadDeadlineAt} serverTime={job.serverTime} />
              )}
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {rendered.map((c) => {
                  const clipExpired = jobFilesExpired || c.fileAvailable === false;
                  return (
                    <div key={c.fileName} className="rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
                      {clipExpired ? (
                        c.thumbnailUrl ? (
                          <div className="relative flex justify-center overflow-hidden rounded-xl bg-black/90">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={c.thumbnailUrl}
                              alt={c.title}
                              className="max-h-[320px] w-full object-contain opacity-75"
                            />
                            <span className="absolute bottom-2 left-2 right-2 rounded-lg bg-black/75 px-2.5 py-1 text-center text-[11px] font-medium text-amber-200">
                              File dibersihkan (riwayat tersimpan)
                            </span>
                          </div>
                        ) : (
                          <div className="flex min-h-[120px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#D7B48C] bg-[#F5ECE3]/70 p-4 text-center dark:border-[#533B32] dark:bg-[#241713]">
                            <FileVideo className="h-6 w-6 text-[#A66E43]" />
                            <span className="text-xs font-semibold text-[#6D4C41] dark:text-[#D7B48C]">
                              File dibersihkan (riwayat tersimpan)
                            </span>
                          </div>
                        )
                      ) : (
                        <div className="flex justify-center overflow-hidden rounded-xl bg-black">
                          <video
                            src={c.streamUrl}
                            poster={c.thumbnailUrl}
                            controls
                            playsInline
                            preload="metadata"
                            className="max-h-[420px] w-full object-contain"
                          />
                        </div>
                      )}
                      <p className="mt-2 line-clamp-2 text-sm font-semibold">{c.title}</p>
                      {job.streamingLink ? (
                        <p className="mt-1 break-all text-[11px]">
                          <a href={job.streamingLink} target="_blank" rel="noreferrer" className="underline">
                            {job.streamingLink}
                          </a>
                        </p>
                      ) : null}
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
                      {clipExpired ? (
                        <p className="mt-3 rounded-xl border border-[#EADAC9] bg-white px-3 py-2 text-xs leading-relaxed text-[#6D4C41] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#D7B48C]">
                          File sudah dibersihkan otomatis, riwayat tetap tersimpan.
                        </p>
                      ) : (
                        <a href={c.downloadUrl} download onClick={onDownloadClick} className={`${btnPrimary} mt-3 w-full`}>
                          <Download className="h-4 w-4" /> Download MP4
                        </a>
                      )}
                      {!clipExpired && (
                        <button
                          type="button"
                          data-testid="schedule-jadwal-button"
                          onClick={() => scheduleInJadwal(c)}
                          disabled={handoffClipId !== null}
                          className={`${btnGhost} mt-2 w-full`}
                        >
                          {handoffClipId === c.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calendar className="h-4 w-4" />} Jadwalkan di Urus Jadwal
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Storage panel */}
      <button type="button" data-testid="storage-toggle" aria-expanded={storageOpen} onClick={() => setStorageOpen((v) => !v)} className={toggleCardCls}>
        <span className="flex min-w-0 items-center gap-2">
          <HardDrive className="h-4 w-4 shrink-0 text-[#A66E43]" />
          <span className="truncate">
            Penyimpanan{storageSummary ? ` · ${formatStorageSize(storageSummary.activeBytes)}` : ""}
          </span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-[#A66E43] transition ${storageOpen ? "rotate-180" : ""}`} />
      </button>
      {storageOpen && (
      <StoragePanel
        summary={storageSummary}
        loading={storageLoading}
        busy={storageBusy}
        notice={storageNotice}
        onRefresh={refreshStorage}
        onSaveRetention={askSaveRetention}
        onCleanupNow={askCleanupStorageNow}
      />
      )}

      {/* History */}
      <button type="button" data-testid="history-toggle" aria-expanded={historyOpen} onClick={() => setHistoryOpen((v) => !v)} className={toggleCardCls}>
        <span className="flex min-w-0 items-center gap-2">
          <History className="h-4 w-4 shrink-0 text-[#A66E43]" />
          <span className="truncate">Riwayat Job{historyTotal > 0 ? ` · ${historyTotal}` : ""}</span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-[#A66E43] transition ${historyOpen ? "rotate-180" : ""}`} />
      </button>
      {historyOpen && (
      <section className={`${card} mt-2 p-4 sm:p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-base font-bold">
              <History className="h-4 w-4 shrink-0 text-[#A66E43]" /> Riwayat Job
            </h3>
            {historyTotal > 0 && (
              <p data-testid="history-count-info" className="mt-0.5 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                Menampilkan {history.length} dari {historyTotal}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {totalFailedJobs > 0 && (
              <button
                type="button"
                data-testid="bulk-delete-failed"
                onClick={askBulkDeleteFailed}
                className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-100 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Hapus Gagal ({totalFailedJobs})</span>
              </button>
            )}
            {history.length > 0 && (
              <button
                type="button"
                data-testid="bulk-select-toggle"
                aria-pressed={selectMode}
                onClick={toggleSelectMode}
                className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                  selectMode
                    ? "border-[#6D4C41] bg-[#6D4C41] text-white hover:bg-[#3E2723]"
                    : "border-[#EADAC9] bg-white text-[#3E2723] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]"
                }`}
              >
                <CheckSquare className="h-3.5 w-3.5 shrink-0" />
                <span>{selectMode ? "Selesai" : "Pilih Banyak"}</span>
              </button>
            )}
            <button type="button" onClick={refreshHistory} className={`${btnGhost} min-h-[36px] px-2.5 py-1.5 text-xs`}>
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
          <>
            <ul className="mt-3 divide-y divide-[#EADAC9] dark:divide-[#3E2723]">
              {history.map((h) => {
                const isActive = h.status === "analyzing" || h.status === "rendering";
                const checked = validSelectedIds.includes(h.id);
                const expired = isJobFilesExpired(h);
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
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{h.meta?.title || h.sourceUrl || h.id}</p>
                        <p className="truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                          {statusLabel(h.status)} · {h.highlightsCount ?? 0} rekomendasi · {h.renderedCount ?? 0} klip · {formatDateTime(h.createdAt)}
                        </p>
                        {expired && (
                          <span
                            data-testid={`history-expired-${h.id}`}
                            className="mt-1 inline-block max-w-full truncate rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                          >
                            File dibersihkan (riwayat tersimpan)
                          </span>
                        )}
                      </div>
                    </button>
                    <button type="button" aria-label={`Hapus ${h.id}`} onClick={() => askDeleteJob(h)} className="shrink-0 rounded-lg p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
            {(historyTotal > 0 || historyHasMore) && (
              <div className="mt-3 flex flex-col items-center justify-between gap-2 border-t border-[#EADAC9] pt-3 sm:flex-row dark:border-[#3E2723]">
                <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                  Menampilkan {history.length} dari {historyTotal || history.length}
                </p>
                {historyHasMore && (
                  <button
                    type="button"
                    data-testid="history-load-more"
                    disabled={historyLoadingMore}
                    onClick={loadMoreHistory}
                    className={`${btnGhost} min-h-[40px] w-full px-4 py-2 text-xs font-semibold sm:w-auto`}
                  >
                    {historyLoadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    <span>{historyLoadingMore ? "Memuat..." : "Muat Lebih Banyak"}</span>
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </section>
      )}
      </div>

      <footer className="mt-8 text-center text-xs text-[#6D4C41] dark:text-[#D7B48C]">Urus Klip · AI Video Clipper oleh Sabak Sentral</footer>

      {/* Integrasi: dibuka dari menu titik tiga atau chat */}
      <div
        className={integration ? "fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4" : "hidden"}
        onClick={() => setIntegration(null)}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            integration === "manypage"
              ? "Kirim ke ManyPage"
              : integration === "watch"
                ? "Auto-Clipper Daftar YouTube"
                : integration === "telegram"
                  ? "Hubungkan Bot Telegram"
                : "Auto-Posting Rutin"
          }
          data-testid="integration-modal"
          className="max-h-[92dvh] w-full max-w-3xl overflow-x-hidden overflow-y-auto rounded-t-3xl bg-[#FBF8F4] p-3 shadow-2xl sm:rounded-3xl dark:bg-[#180F0C]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex justify-end">
            <button type="button" aria-label="Tutup panel" onClick={() => setIntegration(null)} className={`${btnGhost} px-2.5 py-1.5 text-xs`}>
              <X className="h-3.5 w-3.5" /> Tutup
            </button>
          </div>
          <div className={integration === "manypage" ? "" : "hidden"}>
          <ManyPagePanel
            job={section === "potong" ? null : job}
            potongJob={section === "potong" ? potongManyJob : null}
            request={manyPageRequest}
            requestConfirm={setConfirm}
            onFilesHeld={(id) =>
              setJob((prev) => (prev && prev.id === id ? { ...prev, autoDeleteAfterDownload: false, downloadDeadlineAt: null } : prev))
            }
            onFileRemoved={(id, clipId, jobExpired) =>
              setJob((prev) =>
                prev && prev.id === id
                  ? {
                      ...prev,
                      autoDeleteAfterDownload: false,
                      downloadDeadlineAt: null,
                      ...(jobExpired ? { fileStatus: "expired" } : {}),
                      renderedClips: prev.renderedClips?.map((c) => (c.id === clipId ? { ...c, fileAvailable: false } : c)),
                    }
                  : prev
              )
            }
          />
          </div>
          <div className={integration === "automation" ? "" : "hidden"}>
            <AutomationPanel requestConfirm={setConfirm} />
          </div>
          <div className={integration === "watch" ? "" : "hidden"}>
            <ChannelWatchPanel requestConfirm={setConfirm} />
          </div>
          {integration === "telegram" && <TelegramBotPanel requestConfirm={setConfirm} />}
        </div>
      </div>

      {/* Settings modal */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => {
            setSettingsOpen(false);
            setGeminiKeyInput("");
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pengaturan default"
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-[#EADAC9] bg-white p-5 shadow-2xl sm:rounded-3xl dark:border-[#533B32] dark:bg-[#241713]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Settings2 className="h-5 w-5 text-[#A66E43]" /> Pengaturan Default
            </h2>

            {/* AI Gemini Settings */}
            <div
              data-testid="ai-gemini-settings"
              className="mt-4 rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-4 dark:border-[#533B32] dark:bg-[#180F0C]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 shrink-0 text-[#A66E43]" />
                  <h3 className="text-sm font-bold text-[#3E2723] dark:text-[#FBF8F4]">AI Gemini</h3>
                </div>
                <span
                  data-testid="ai-key-status"
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    hasGeminiKey
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                      : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${hasGeminiKey ? "bg-emerald-500" : "bg-amber-500"}`} />
                  {hasGeminiKey ? "Terpasang" : "Belum terpasang"}
                </span>
              </div>
              <div className="mt-3">
                <GeminiUsageStrip testId="settings-gemini-usage" requestConfirm={setConfirm} />
              </div>
              <p className="mt-1.5 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
                API Key disimpan aman di server worker dan tidak pernah ditampilkan kembali di browser.
              </p>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="gemini-api-key" className={labelCls}>
                    {hasGeminiKey ? "Ganti API Key Gemini" : "API Key Gemini"}
                  </label>
                  <input
                    id="gemini-api-key"
                    data-testid="gemini-api-key-input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                    placeholder={hasGeminiKey ? "Kosongkan bila tidak mengganti key" : "Tempel Gemini API Key..."}
                    className={inputCls}
                  />
                </div>
                <div className="min-w-0">
                  <label htmlFor="gemini-model-select" className={labelCls}>
                    Model Gemini
                  </label>
                  <select
                    id="gemini-model-select"
                    data-testid="gemini-model-select"
                    value={aiModelDraft}
                    onChange={(e) => setAiModelDraft(e.target.value)}
                    className={inputCls}
                  >
                    {GEMINI_MODEL_OPTS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                    {!GEMINI_MODEL_OPTS.some((opt) => opt.value === aiModelDraft) && aiModelDraft ? (
                      <option value={aiModelDraft}>{aiModelDraft}</option>
                    ) : null}
                  </select>
                </div>
              </div>

              {aiPanelMsg && (
                <div
                  className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
                    aiPanelMsg.tone === "ok"
                      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                      : "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-200"
                  }`}
                >
                  {aiPanelMsg.tone === "ok" ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 break-words">{aiPanelMsg.text}</span>
                </div>
              )}

              <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                {hasGeminiKey ? (
                  <button
                    type="button"
                    data-testid="delete-ai-key-button"
                    onClick={askDeleteAiKey}
                    disabled={aiBusy}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:bg-[#241713] dark:text-red-300 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    <span>Hapus Key AI</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                    Otomatis fallback ke Mode Lokal bila key tidak tersedia.
                  </span>
                )}
                <button
                  type="button"
                  data-testid="save-ai-key-button"
                  onClick={askSaveAiKey}
                  disabled={aiBusy}
                  className={`${btnPrimary} px-4 py-2 text-xs`}
                >
                  {aiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                  <span>Simpan Key AI</span>
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <span className={labelCls}>Durasi Target Klip (detik)</span>
                <input
                  type="number"
                  min={DURATION_RANGE.min}
                  max={DURATION_RANGE.max}
                  value={settingsDraft.targetDuration}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, targetDuration: Number(e.target.value) })}
                  className={inputCls}
                />
              </div>
              <div>
                <span className={labelCls}>Jumlah Rekomendasi</span>
                <input
                  type="number"
                  min={COUNT_RANGE.min}
                  max={COUNT_RANGE.max}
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
              <ClipRenderSettings
                value={pickClipSettings(settingsDraft)}
                onChange={(v) => setSettingsDraft({ ...settingsDraft, ...v })}
                compact
                {...musicPanelProps}
              />
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setGeminiKeyInput("");
                }}
                className={btnGhost}
              >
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
      <ChatPanel buildState={buildChatState} onActions={handleChatActions} requestConfirm={setConfirm} />
      <ConfirmModal config={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
