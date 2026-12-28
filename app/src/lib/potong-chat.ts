import { formatDurationLabel, type PotongQuality } from "./potong-segments";

export function minutesToSeconds(minutes: number): number {
  return Math.max(5, Math.round(minutes * 60));
}

export function potongQualityLabel(q: PotongQuality): string {
  return q === "best" ? "Tertinggi" : `${q}p`;
}

export function describePotongSettings(segmentSeconds: number, quality: PotongQuality): string {
  return `${formatDurationLabel(segmentSeconds)} per part, resolusi ${potongQualityLabel(quality)}`;
}

export function pickValidParts(requested: number[], available: number[]): number[] {
  const set = new Set(available);
  return [...new Set(requested)].filter((n) => set.has(n)).sort((a, b) => a - b);
}

export function isPotongChatAction(type: string): boolean {
  return type.startsWith("potong_");
}
