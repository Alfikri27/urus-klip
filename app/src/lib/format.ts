import type { AppSettings, Highlight, SubtitleLine, TranscriptSegment } from "./types";

export const DEFAULT_SETTINGS: AppSettings = {
  targetDuration: 60,
  maxHighlights: 6,
  downloadQuality: "720p",
  language: "auto",
  ratio: "9:16",
  quality: "720p",
  faceFocus: "auto",
  subtitleEnabled: true,
  subtitleStyle: "kasual",
  subtitleSize: "md",
  subtitlePosition: "bottom",
  showTitle: true,
  titleBgColor: "#FFF6E0",
  titleTextColor: "#111111",
};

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
