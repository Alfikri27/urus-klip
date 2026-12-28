import type {
  AppSettings,
  ClipSettings,
  Highlight,
  JobRecord,
  MusicDefaults,
  MusicItem,
  MusicMode,
  MusicNicheConfig,
  RetentionMinutes,
  RetentionUnit,
  SubtitleLine,
  TitleFormat,
  TitleSize,
  TranscriptSegment,
} from "./types";

export const DEFAULT_TITLE_ACCENTS: Record<TitleFormat, string> = {
  bottom_white_card: "#C81E1E",
  top_quote: "#FFD600",
  none: "#C81E1E",
};

export const VALID_TITLE_FORMATS: readonly TitleFormat[] = ["bottom_white_card", "top_quote", "none"];
export const VALID_TITLE_SIZES: readonly TitleSize[] = ["small", "medium", "large"];

export function normalizeTitleFormat(raw: unknown, showTitleFallback = true): TitleFormat {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if ((VALID_TITLE_FORMATS as readonly string[]).includes(trimmed)) {
      return trimmed as TitleFormat;
    }
  }
  return showTitleFallback ? "bottom_white_card" : "none";
}

export const DEFAULT_MUSIC_VOLUME = 18;
export const DEFAULT_MUSIC_MODE: MusicMode = "auto_niche";

export const BUILT_IN_MUSIC_NICHES: readonly MusicNicheConfig[] = [
  { id: "umum", label: "Umum / Default", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "horor", label: "Horor / Misteri", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "edukasi", label: "Edukasi", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "cinta", label: "Cinta / Romansa", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "bisnis", label: "Bisnis / Cuan", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "kesehatan", label: "Kesehatan", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "motivasi", label: "Motivasi", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "komedi", label: "Komedi / Santai", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "berita", label: "Berita / Kasus", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
  { id: "drama", label: "Drama / Cerita", musicId: null, volume: DEFAULT_MUSIC_VOLUME },
];

export const BUILT_IN_NICHE_IDS = new Set(BUILT_IN_MUSIC_NICHES.map((n) => n.id));
const BUILT_IN_NICHE_LABEL_MAP = new Map(BUILT_IN_MUSIC_NICHES.map((n) => [n.id, n.label]));

export function clampMusicVolume(raw: unknown, fallback = DEFAULT_MUSIC_VOLUME): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function normalizeMusicMode(raw: unknown, fallback: MusicMode = DEFAULT_MUSIC_MODE): MusicMode {
  return raw === "manual" || raw === "auto_niche" ? raw : fallback;
}

export function slugifyNicheId(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 32);
}

export function cloneBuiltInNiches(): MusicNicheConfig[] {
  return BUILT_IN_MUSIC_NICHES.map((n) => ({ ...n }));
}

export function normalizeMusicNiches(raw: unknown): MusicNicheConfig[] {
  if (!Array.isArray(raw)) {
    return cloneBuiltInNiches();
  }
  const out: MusicNicheConfig[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<MusicNicheConfig>;
    const id = slugifyNicheId(String(obj.id || obj.label || ""));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = String(obj.label || "").replace(/\s+/g, " ").trim().slice(0, 60) || BUILT_IN_NICHE_LABEL_MAP.get(id) || id;
    const musicId = typeof obj.musicId === "string" && obj.musicId.trim() ? obj.musicId.trim() : null;
    out.push({
      id,
      label,
      musicId,
      volume: clampMusicVolume(obj.volume, DEFAULT_MUSIC_VOLUME),
    });
  }
  if (!seen.has("umum")) {
    out.unshift({ id: "umum", label: "Umum / Default", musicId: null, volume: DEFAULT_MUSIC_VOLUME });
  }
  return out;
}

export function normalizeMusicDefaults(raw: Partial<MusicDefaults> | null | undefined): MusicDefaults {
  if (!raw || typeof raw !== "object") {
    return {
      musicEnabled: false,
      musicMode: DEFAULT_MUSIC_MODE,
      musicId: null,
      musicVolume: DEFAULT_MUSIC_VOLUME,
      niches: cloneBuiltInNiches(),
    };
  }
  const musicId = typeof raw.musicId === "string" && raw.musicId.trim() ? raw.musicId.trim() : null;
  return {
    musicEnabled: Boolean(raw.musicEnabled),
    musicMode: normalizeMusicMode(raw.musicMode, DEFAULT_MUSIC_MODE),
    musicId,
    musicVolume: clampMusicVolume(raw.musicVolume, DEFAULT_MUSIC_VOLUME),
    niches: normalizeMusicNiches(raw.niches),
  };
}

export function getNicheLabel(nicheId: string | undefined | null, niches?: MusicNicheConfig[]): string {
  const slug = slugifyNicheId(String(nicheId || "")) || "umum";
  const fromList = (niches || []).find((n) => n.id === slug);
  if (fromList) return fromList.label;
  return BUILT_IN_NICHE_LABEL_MAP.get(slug) || slug;
}

export interface ResolvedClipMusic {
  musicEnabled: boolean;
  musicId: string | null;
  musicName: string | null;
  musicVolume: number;
  nicheId: string;
  nicheLabel: string;
  source: "manual_override" | "manual" | "niche" | "umum_fallback" | "default_fallback" | "none";
}

export function resolveMusicForClip(params: {
  niche?: string | null;
  musicOverride?: boolean;
  clipMusicEnabled?: boolean;
  clipMusicId?: string | null;
  clipMusicVolume?: number;
  defaults: MusicDefaults;
  items: MusicItem[];
}): ResolvedClipMusic {
  const def = normalizeMusicDefaults(params.defaults);
  const byId = new Map((params.items || []).map((item) => [item.id, item]));
  const nicheId = slugifyNicheId(String(params.niche || "")) || "umum";
  const nicheLabel = getNicheLabel(nicheId, def.niches);

  const effectiveEnabled = params.musicOverride
    ? Boolean(params.clipMusicEnabled)
    : Boolean(def.musicEnabled);

  if (!effectiveEnabled) {
    return {
      musicEnabled: false,
      musicId: null,
      musicName: null,
      musicVolume: clampMusicVolume(
        params.musicOverride ? params.clipMusicVolume : def.musicVolume,
        DEFAULT_MUSIC_VOLUME,
      ),
      nicheId,
      nicheLabel,
      source: "none",
    };
  }

  if (params.musicOverride) {
    const id = params.clipMusicId || null;
    const track = id ? byId.get(id) : undefined;
    const vol = clampMusicVolume(params.clipMusicVolume ?? def.musicVolume, DEFAULT_MUSIC_VOLUME);
    return {
      musicEnabled: Boolean(track),
      musicId: track ? track.id : null,
      musicName: track ? track.name : null,
      musicVolume: vol,
      nicheId,
      nicheLabel,
      source: track ? "manual_override" : "none",
    };
  }

  if (def.musicMode === "manual") {
    const track = def.musicId ? byId.get(def.musicId) : undefined;
    return {
      musicEnabled: Boolean(track),
      musicId: track ? track.id : null,
      musicName: track ? track.name : null,
      musicVolume: def.musicVolume,
      nicheId,
      nicheLabel,
      source: track ? "manual" : "none",
    };
  }

  // auto_niche: niche -> umum -> main musicId
  const nicheEntry = def.niches.find((n) => n.id === nicheId);
  if (nicheEntry?.musicId) {
    const track = byId.get(nicheEntry.musicId);
    if (track) {
      return {
        musicEnabled: true,
        musicId: track.id,
        musicName: track.name,
        musicVolume: clampMusicVolume(nicheEntry.volume, def.musicVolume),
        nicheId,
        nicheLabel,
        source: "niche",
      };
    }
  }

  const umumEntry = def.niches.find((n) => n.id === "umum");
  if (umumEntry?.musicId) {
    const track = byId.get(umumEntry.musicId);
    if (track) {
      return {
        musicEnabled: true,
        musicId: track.id,
        musicName: track.name,
        musicVolume: clampMusicVolume(umumEntry.volume, def.musicVolume),
        nicheId,
        nicheLabel,
        source: "umum_fallback",
      };
    }
  }

  if (def.musicId) {
    const track = byId.get(def.musicId);
    if (track) {
      return {
        musicEnabled: true,
        musicId: track.id,
        musicName: track.name,
        musicVolume: def.musicVolume,
        nicheId,
        nicheLabel,
        source: "default_fallback",
      };
    }
  }

  return {
    musicEnabled: false,
    musicId: null,
    musicName: null,
    musicVolume: def.musicVolume,
    nicheId,
    nicheLabel,
    source: "none",
  };
}

export const DELETE_SOURCE_AFTER_KEY = "urus-klip-delete-source-after";
export const DEFAULT_DELETE_SOURCE_AFTER = true;

export function parseDeleteSourceAfterPref(raw: string | null | undefined): boolean {
  if (raw === "false") return false;
  if (raw === "true") return true;
  return DEFAULT_DELETE_SOURCE_AFTER;
}

export function readDeleteSourceAfterPref(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
    return parseDeleteSourceAfterPref(store?.getItem(DELETE_SOURCE_AFTER_KEY));
  } catch {
    return DEFAULT_DELETE_SOURCE_AFTER;
  }
}

export function writeDeleteSourceAfterPref(
  value: boolean,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
    store?.setItem(DELETE_SOURCE_AFTER_KEY, value ? "true" : "false");
  } catch {}
}

export function normalizeTitleSize(raw: unknown): TitleSize {
  return typeof raw === "string" && (VALID_TITLE_SIZES as readonly string[]).includes(raw)
    ? (raw as TitleSize)
    : "medium";
}

export const DEFAULT_SETTINGS: AppSettings = {
  targetDuration: 60,
  maxHighlights: 6,
  downloadQuality: "720p",
  language: "auto",
  ratio: "9:16",
  quality: "720p",
  faceFocus: "auto",
  subtitleEnabled: true,
  subtitleStyle: "hijau",
  subtitleSize: "md",
  subtitlePosition: "bottom",
  showTitle: true,
  titleFormat: "bottom_white_card",
  titleSize: "medium",
  titleBgColor: "#FFFFFF",
  titleTextColor: "#111111",
  titleAccentColor: "#C81E1E",
  customTitle: "",
  frameEnabled: true,
  frameColor: "#047857",
  musicEnabled: false,
  musicMode: DEFAULT_MUSIC_MODE,
  musicId: null,
  musicVolume: DEFAULT_MUSIC_VOLUME,
  musicNiches: cloneBuiltInNiches(),
};

export function resolveDefaultAccentColor(format: TitleFormat): string {
  return DEFAULT_TITLE_ACCENTS[format] || "#C81E1E";
}

export function normalizeAppSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  const rawFormat = typeof raw?.titleFormat === "string" ? raw.titleFormat.trim() : "";
  const hasValidTitleFormat = (VALID_TITLE_FORMATS as readonly string[]).includes(rawFormat);
  const titleFormat: TitleFormat = hasValidTitleFormat
    ? (rawFormat as TitleFormat)
    : raw?.showTitle === false
      ? "none"
      : "bottom_white_card";
  const showTitle = titleFormat !== "none";
  const rawBg = typeof merged.titleBgColor === "string" ? merged.titleBgColor.trim() : "";
  const upperBg = rawBg.toUpperCase();
  const isLegacyBannerBg = !hasValidTitleFormat && (upperBg === "#FFF6E0" || upperBg === "#FFD600");
  const titleBgColor = !rawBg || isLegacyBannerBg ? "#FFFFFF" : rawBg;
  const titleAccentColor =
    (typeof merged.titleAccentColor === "string" && merged.titleAccentColor.trim()) ||
    resolveDefaultAccentColor(titleFormat);
  const titleSize = normalizeTitleSize(raw?.titleSize ?? merged.titleSize);
  const frameEnabled = raw?.frameEnabled !== undefined ? Boolean(raw.frameEnabled) : true;
  const frameColor = (typeof merged.frameColor === "string" && merged.frameColor.trim()) || "#047857";
  const musicEnabled = raw?.musicEnabled !== undefined ? Boolean(raw.musicEnabled) : false;
  const musicMode = normalizeMusicMode(raw?.musicMode, DEFAULT_MUSIC_MODE);
  const musicId =
    typeof raw?.musicId === "string" && raw.musicId.trim() ? raw.musicId.trim() : null;
  const musicVolume = clampMusicVolume(raw?.musicVolume ?? merged.musicVolume, DEFAULT_MUSIC_VOLUME);
  const musicNiches = normalizeMusicNiches(raw?.musicNiches);
  return {
    ...merged,
    titleFormat,
    titleSize,
    showTitle,
    titleBgColor,
    titleTextColor: (typeof merged.titleTextColor === "string" && merged.titleTextColor.trim()) || "#111111",
    titleAccentColor,
    customTitle: merged.customTitle || "",
    frameEnabled,
    frameColor,
    musicEnabled,
    musicMode,
    musicId,
    musicVolume,
    musicNiches,
  };
}

export function switchTitleFormat(settings: ClipSettings, nextFormat: TitleFormat): ClipSettings {
  const prevDefault = resolveDefaultAccentColor(settings.titleFormat).toUpperCase();
  const curAccent = (settings.titleAccentColor || "").toUpperCase();
  const nextAccent =
    !curAccent || curAccent === prevDefault
      ? resolveDefaultAccentColor(nextFormat)
      : settings.titleAccentColor;
  return {
    ...settings,
    titleFormat: nextFormat,
    titleSize: normalizeTitleSize(settings.titleSize),
    showTitle: nextFormat !== "none",
    titleBgColor: settings.titleBgColor || "#FFFFFF",
    titleAccentColor: nextAccent,
  };
}

const PREVIEW_STOPWORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "terkait", "kalau", "jika", "bila", "ini", "itu", "untuk",
  "buat", "akan", "bisa", "dapat", "ada", "adalah", "dengan", "pada", "dalam", "oleh", "atau",
  "tapi", "tetapi", "namun", "karena", "agar", "bahwa", "sebagai", "seperti", "juga", "sudah",
  "harus", "tidak", "tak", "bukan", "jangan", "lebih", "sangat", "hanya", "cuma", "saja", "kita",
  "kami", "kamu", "anda", "mereka", "dia", "aku", "saya", "soal", "tentang", "saat", "ketika",
  "the", "a", "an", "and", "or", "in", "on", "at", "to", "for", "of", "with", "from", "is", "are",
]);
const PREVIEW_QUANT = new Set([
  "ribu", "ribuan", "juta", "jutaan", "miliar", "triliun", "ratus", "ratusan", "persen",
  "gr", "gram", "kg", "mg", "ml", "liter", "kali", "detik", "menit", "jam", "hari", "tahun",
]);

export interface EmphasisToken {
  word: string;
  accent: boolean;
}

export function parseTitleEmphasis(title: string): EmphasisToken[] {
  const raw = (title || "").replace(/\s+/g, " ").trim();
  if (!raw) return [];

  if (/\*[^*]+\*/.test(raw)) {
    const tokens: EmphasisToken[] = [];
    const re = /\*([^*]+)\*/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(raw)) !== null) {
      const before = raw.slice(lastIndex, match.index);
      for (const w of before.split(/\s+/)) {
        const clean = w.replace(/\*/g, "").trim();
        if (clean) tokens.push({ word: clean, accent: false });
      }
      for (const w of match[1].split(/\s+/)) {
        const clean = w.replace(/\*/g, "").trim();
        if (clean) tokens.push({ word: clean, accent: true });
      }
      lastIndex = match.index + match[0].length;
    }
    for (const w of raw.slice(lastIndex).split(/\s+/)) {
      const clean = w.replace(/\*/g, "").trim();
      if (clean) tokens.push({ word: clean, accent: false });
    }
    const merged: EmphasisToken[] = [];
    for (const t of tokens) {
      if (merged.length > 0 && /^[,.;:!?]+$/.test(t.word)) {
        merged[merged.length - 1] = {
          word: merged[merged.length - 1].word + t.word,
          accent: merged[merged.length - 1].accent,
        };
      } else {
        merged.push(t);
      }
    }
    return merged;
  }

  const words = raw
    .split(/\s+/)
    .map((w) => w.replace(/\*/g, "").trim())
    .filter(Boolean);
  const n = words.length;
  if (n <= 1) return words.map((w) => ({ word: w, accent: true }));

  const norm = (w: string) => w.toLowerCase().replace(/[^\w-]/g, "");
  const isStop = words.map((w) => {
    const nm = norm(w);
    return !nm || PREVIEW_STOPWORDS.has(nm);
  });

  const maxAcc = Math.max(1, Math.min(n - 1, Math.ceil(n * 0.52)));
  const selected = new Set<number>();

  // 1. Sorot frasa berangka/kuantifier + kata konten terdekat
  for (let i = 0; i < n && selected.size < maxAcc; i++) {
    if (isStop[i]) continue;
    if (/\d/.test(words[i]) || PREVIEW_QUANT.has(norm(words[i]))) {
      selected.add(i);
      if (i + 1 < n && !isStop[i + 1] && selected.size < maxAcc) selected.add(i + 1);
      if (i + 2 < n && !isStop[i + 2] && /\d/.test(words[i]) && selected.size < maxAcc) selected.add(i + 2);
    }
  }

  // 2. Sorot frasa klimaks di paruh akhir judul (menghindari stopword)
  for (let i = n - 1; i >= Math.floor(n / 2) && selected.size < maxAcc; i--) {
    if (!isStop[i]) selected.add(i);
  }
  if (selected.size === 0) {
    for (let i = n - 1; i >= 0; i--) {
      if (!isStop[i]) {
        selected.add(i);
        break;
      }
    }
  }
  return words.map((w, i) => ({ word: w, accent: selected.has(i) }));
}

export function formatTime(sec: number | undefined | null): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function parseTime(value: string): number | null {
  const v = value.trim().replace(",", ".");
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const parts = v.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  let total = 0;
  for (const p of parts) {
    if (!/^\d+(\.\d+)?$/.test(p)) return null;
    total = total * 60 + Number(p);
  }
  return total;
}

export function formatBytes(bytes: number | undefined | null): string {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const DEFAULT_RETENTION_MINUTES = 10;
export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * 60;

export const RETENTION_OPTIONS: readonly { value: RetentionMinutes; label: string; shortLabel: string }[] = [
  { value: 10, label: "10 menit", shortLabel: "10 menit" },
  { value: 30, label: "30 menit", shortLabel: "30 menit" },
  { value: 60, label: "1 jam", shortLabel: "1 jam" },
  { value: 1440, label: "24 jam", shortLabel: "24 jam" },
  { value: 4320, label: "3 hari", shortLabel: "3 hari" },
  { value: 10080, label: "7 hari", shortLabel: "7 hari" },
  { value: 0, label: "Nonaktif", shortLabel: "Nonaktif" },
];

export const RETENTION_UNIT_OPTIONS: readonly { value: RetentionUnit; label: string }[] = [
  { value: "minutes", label: "Menit" },
  { value: "hours", label: "Jam" },
  { value: "days", label: "Hari" },
];

export function formatStorageSize(bytes: number | undefined | null): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b === 0) return "0 MB";
  const gb = 1024 * 1024 * 1024;
  if (b >= gb) return `${(b / gb).toFixed(2)} GB`;
  const mb = 1024 * 1024;
  if (b >= mb) return `${(b / mb).toFixed(2)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

export function formatRetentionDuration(minutes: number | undefined | null): string {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return "Nonaktif";
  if (m === MINUTES_PER_DAY) return "24 jam";
  if (m % MINUTES_PER_DAY === 0 && m >= 2 * MINUTES_PER_DAY) return `${m / MINUTES_PER_DAY} hari`;
  if (m % MINUTES_PER_HOUR === 0 && m >= MINUTES_PER_HOUR) return `${m / MINUTES_PER_HOUR} jam`;
  return `${Math.round(m)} menit`;
}

export function retentionMinutesToCustomFields(minutes: number | undefined | null): {
  amount: string;
  unit: RetentionUnit;
} {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) {
    return { amount: String(DEFAULT_RETENTION_MINUTES), unit: "minutes" };
  }
  if (m === MINUTES_PER_DAY) {
    return { amount: "24", unit: "hours" };
  }
  if (m % MINUTES_PER_DAY === 0 && m >= 2 * MINUTES_PER_DAY) {
    return { amount: String(m / MINUTES_PER_DAY), unit: "days" };
  }
  if (m % MINUTES_PER_HOUR === 0 && m >= MINUTES_PER_HOUR) {
    return { amount: String(m / MINUTES_PER_HOUR), unit: "hours" };
  }
  return { amount: String(Math.round(m)), unit: "minutes" };
}

export function convertRetentionInputToMinutes(amountRaw: string, unit: RetentionUnit): number {
  const trimmed = String(amountRaw ?? "").trim();
  if (!trimmed) {
    throw new Error("Isi durasi retensi terlebih dahulu.");
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error("Durasi harus bilangan bulat positif. Contoh: 10.");
  }
  const amount = Number(trimmed);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Durasi harus lebih dari 0. Untuk menonaktifkan, pilih Nonaktif.");
  }
  if (unit === "hours") return amount * MINUTES_PER_HOUR;
  if (unit === "days") return amount * MINUTES_PER_DAY;
  if (unit === "minutes") return amount;
  throw new Error("Satuan durasi tidak valid. Pilih Menit, Jam, atau Hari.");
}

export function resolveSummaryRetentionMinutes(summary: {
  retentionMinutes?: number | null;
  retentionDays?: number | null;
} | null | undefined): number {
  if (!summary) return DEFAULT_RETENTION_MINUTES;
  if (typeof summary.retentionMinutes === "number" && Number.isFinite(summary.retentionMinutes)) {
    return summary.retentionMinutes;
  }
  const days = Number(summary.retentionDays);
  if (Number.isFinite(days) && days === 0) return 0;
  if (Number.isFinite(days) && days > 0 && days !== 7) return Math.round(days * MINUTES_PER_DAY);
  return DEFAULT_RETENTION_MINUTES;
}

export function formatRetentionRule(retentionMinutes: number | undefined | null): string {
  const m = Number(retentionMinutes);
  if (!Number.isFinite(m) || m <= 0) {
    return "Auto-hapus nonaktif; file video disimpan hingga dihapus manual dan catatan riwayat tetap disimpan";
  }
  return `Auto-hapus file video setelah ${formatRetentionDuration(m)}; catatan riwayat tetap disimpan`;
}

export function isJobFilesExpired(job: Pick<JobRecord, "fileStatus"> | null | undefined): boolean {
  return Boolean(job && job.fileStatus === "expired");
}

export function mergeUniqueJobs(existing: JobRecord[], incoming: JobRecord[]): JobRecord[] {
  const out: JobRecord[] = [];
  const indexById = new Map<string, number>();
  for (const item of existing) {
    if (!item || !item.id) continue;
    if (indexById.has(item.id)) {
      out[indexById.get(item.id)!] = item;
    } else {
      indexById.set(item.id, out.length);
      out.push(item);
    }
  }
  for (const item of incoming) {
    if (!item || !item.id) continue;
    if (indexById.has(item.id)) {
      out[indexById.get(item.id)!] = item;
    } else {
      indexById.set(item.id, out.length);
      out.push(item);
    }
  }
  return out;
}

export function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

export function isYouTubeUrl(url: string): boolean {
  return /(?:youtube\.com\/(?:watch\?|shorts\/|live\/|embed\/)|youtu\.be\/)/i.test(url.trim());
}

export function isDriveUrl(url: string): boolean {
  return /(?:drive|docs)\.google\.com\//i.test(url.trim());
}

export function scoreTone(score: number | undefined): "high" | "mid" | "low" {
  const s = Number(score) || 0;
  if (s >= 90) return "high";
  if (s >= 75) return "mid";
  return "low";
}

export function statusLabel(status: string | undefined): string {
  switch (status) {
    case "analyzing": return "Menganalisis";
    case "ready": return "Siap dirender";
    case "rendering": return "Merender";
    case "done": return "Selesai";
    case "error": return "Gagal";
    default: return status || "-";
  }
}

/** Ambil baris subtitle untuk rentang [startSec, endSec] dari transkrip penuh, waktunya relatif terhadap awal klip. */
export function subtitlesFromTranscript(
  transcript: TranscriptSegment[] | undefined,
  startSec: number,
  endSec: number,
): SubtitleLine[] {
  if (!transcript || transcript.length === 0) return [];
  return transcript
    .filter((seg) => seg.end > startSec && seg.start < endSec)
    .map((seg) => ({
      start: Math.max(0, Math.round((seg.start - startSec) * 100) / 100),
      end: Math.max(0.1, Math.round((Math.min(seg.end, endSec) - startSec) * 100) / 100),
      text: seg.text.trim(),
    }))
    .filter((l) => l.text.length > 0);
}

export function excerptForRange(transcript: TranscriptSegment[] | undefined, startSec: number, endSec: number): string {
  if (!transcript) return "";
  const t = transcript
    .filter((seg) => seg.end > startSec && seg.start < endSec)
    .map((s) => s.text.trim())
    .join(" ");
  return t.length > 260 ? t.slice(0, 257) + "..." : t;
}

export function makeManualHighlight(
  transcript: TranscriptSegment[] | undefined,
  startSec: number,
  endSec: number,
  index: number,
  title?: string,
): Highlight {
  const s = Math.max(0, startSec);
  const e = Math.max(s + 1, endSec);
  const excerpt = excerptForRange(transcript, s, e);
  return {
    id: `manual-${index}-${Math.round(s * 10)}`,
    title: (title || excerpt.split(/\s+/).slice(0, 8).join(" ") || `Klip manual ${index}`).trim(),
    reason: "Klip manual dari transkrip",
    score: undefined,
    startSec: Math.round(s * 100) / 100,
    endSec: Math.round(e * 100) / 100,
    durationSec: Math.round((e - s) * 100) / 100,
    matchedTopics: [],
    excerpt,
    subtitles: subtitlesFromTranscript(transcript, s, e),
    manual: true,
  };
}

export function clampRange(startSec: number, endSec: number, maxSec?: number): { startSec: number; endSec: number } {
  let s = Number.isFinite(startSec) ? Math.max(0, startSec) : 0;
  let e = Number.isFinite(endSec) ? endSec : s + 1;
  if (maxSec && maxSec > 0) {
    s = Math.min(s, Math.max(0, maxSec - 1));
    e = Math.min(e, maxSec);
  }
  if (e <= s) e = s + 1;
  return { startSec: Math.round(s * 100) / 100, endSec: Math.round(e * 100) / 100 };
}
