import { choicesOf, quickOf } from "./clip-options";
export interface PlannedSegment {
  index: number;
  totalParts: number;
  label: string;
  fullLabel: string;
  filename: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFormatted: string;
  endFormatted: string;
  rangeFormatted: string;
  isRemainder: boolean;
}

export const DEFAULT_POTONG_WORKER_URL = "https://potong-api.sabaksentral.com";

// Sumber bersama dengan bot Telegram & MCP: app/src/shared/clip-options.json.
export const QUICK_DURATIONS_MINUTES: number[] = quickOf("potongDurasi").map((seconds) => seconds / 60);

export const POTONG_QUALITY_OPTIONS = choicesOf<"360" | "480" | "720" | "1080" | "best">("potongResolusi");

export type PotongQuality = (typeof POTONG_QUALITY_OPTIONS)[number]["value"];

export function parseYouTubeId(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const patterns = [
    /(?:(?:www|m|music)\.)?youtube\.com\/watch\?(?:[^#]*&)?v=([a-zA-Z0-9_-]{11})(?:[&#?]|$)/i,
    /(?:www\.)?youtu\.be\/([a-zA-Z0-9_-]{11})(?:[/?#&]|$)/i,
    /(?:(?:www|m)\.)?youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})(?:[/?#&]|$)/i,
    /(?:(?:www|m)\.)?youtube\.com\/live\/([a-zA-Z0-9_-]{11})(?:[/?#&]|$)/i,
    /(?:(?:www|m)\.)?youtube\.com\/embed\/([a-zA-Z0-9_-]{11})(?:[/?#&]|$)/i,
  ];
  for (const re of patterns) {
    const match = trimmed.match(re);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function buildYouTubeEmbedUrl(videoId: string): string {
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?rel=0`;
}

export function formatPotongTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatPotongBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(safe) / Math.log(1024)));
  const value = safe / Math.pow(1024, exponent);
  const formatted = exponent === 0 ? Math.round(value).toString() : value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${formatted} ${units[exponent]}`;
}

export function formatDurationLabel(segmentSeconds: number): string {
  const safe = Math.max(5, Math.floor(Number(segmentSeconds) || 300));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  if (minutes > 0 && seconds === 0) return `${minutes} Menit`;
  if (minutes > 0 && seconds > 0) return `${minutes} Menit ${seconds} Detik`;
  return `${seconds} Detik`;
}

export function planSegments(durationSec: number, segmentSeconds = 300): PlannedSegment[] {
  const dur = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0;
  const seg = Math.max(5, Math.floor(Number(segmentSeconds) || 300));
  if (dur <= 0) return [];
  const totalParts = Math.ceil(dur / seg);
  const parts: PlannedSegment[] = [];
  for (let i = 0; i < totalParts; i++) {
    const startSec = i * seg;
    const endSec = Math.min(dur, (i + 1) * seg);
    const actualDuration = Math.round((endSec - startSec) * 10) / 10;
    const index = i + 1;
    const startFormatted = formatPotongTime(startSec);
    const endFormatted = formatPotongTime(endSec);
    parts.push({
      index,
      totalParts,
      label: `Part ${index}`,
      fullLabel: `Part ${index} dari ${totalParts}`,
      filename: `part-${String(index).padStart(3, "0")}.mp4`,
      startSec,
      endSec,
      durationSec: actualDuration,
      startFormatted,
      endFormatted,
      rangeFormatted: `${startFormatted}–${endFormatted}`,
      isRemainder: i === totalParts - 1 && actualDuration < seg,
    });
  }
  return parts;
}

export function normalizePotongWorkerUrl(url: string): string {
  const cleaned = (url || "").trim().replace(/\/+$/, "");
  return cleaned || DEFAULT_POTONG_WORKER_URL;
}

export function isPotongQuality(value: unknown): value is PotongQuality {
  return POTONG_QUALITY_OPTIONS.some((opt) => opt.value === value);
}

export interface PotongSettings {
  defaultSegmentSeconds: number;
  defaultQuality: PotongQuality;
}

export const DEFAULT_POTONG_SETTINGS: PotongSettings = {
  defaultSegmentSeconds: 300,
  defaultQuality: "720",
};

export function normalizePotongSettings(raw: Partial<PotongSettings> | null | undefined): PotongSettings {
  const seconds = Math.max(5, Math.floor(Number(raw?.defaultSegmentSeconds) || 300));
  const quality = isPotongQuality(raw?.defaultQuality) ? raw.defaultQuality : "720";
  return { defaultSegmentSeconds: seconds, defaultQuality: quality };
}
