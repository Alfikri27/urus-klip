import type { AppSettings, ClipSettings, Highlight, SubtitleLine, TitleFormat, TitleSize, TranscriptSegment } from "./types";

export const DEFAULT_TITLE_ACCENTS: Record<TitleFormat, string> = {
  bottom_white_card: "#C81E1E",
  top_quote: "#FFD600",
  none: "#C81E1E",
};

export const VALID_TITLE_SIZES: readonly TitleSize[] = ["small", "medium", "large"];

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
};

export function resolveDefaultAccentColor(format: TitleFormat): string {
  return DEFAULT_TITLE_ACCENTS[format] || "#C81E1E";
}

export function normalizeAppSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  let titleFormat: TitleFormat = merged.titleFormat;
  if (!raw?.titleFormat) {
    titleFormat = raw?.showTitle === false ? "none" : "bottom_white_card";
  }
  const showTitle = titleFormat !== "none";
  const rawBg = typeof merged.titleBgColor === "string" ? merged.titleBgColor.trim() : "";
  const upperBg = rawBg.toUpperCase();
  const isLegacyBannerBg = !raw?.titleFormat && (upperBg === "#FFF6E0" || upperBg === "#FFD600");
  const titleBgColor = !rawBg || isLegacyBannerBg ? "#FFFFFF" : rawBg;
  const titleAccentColor = merged.titleAccentColor || resolveDefaultAccentColor(titleFormat);
  const titleSize = normalizeTitleSize(raw?.titleSize ?? merged.titleSize);
  const frameEnabled = raw?.frameEnabled !== undefined ? Boolean(raw.frameEnabled) : true;
  const frameColor = merged.frameColor || "#047857";
  return {
    ...merged,
    titleFormat,
    titleSize,
    showTitle,
    titleBgColor,
    titleTextColor: merged.titleTextColor || "#111111",
    titleAccentColor,
    customTitle: merged.customTitle || "",
    frameEnabled,
    frameColor,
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
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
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
