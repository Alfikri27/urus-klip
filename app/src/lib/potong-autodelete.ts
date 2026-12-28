import type { PotongJob } from "./potong-types";

export const POTONG_AUTO_DELETE_SECONDS = 60;

export function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
  const mm = Math.floor(totalSec / 60);
  const ss = totalSec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function remainingMs(deadlineAt: number, now: number): number {
  return Math.max(0, deadlineAt - now);
}

export function computeDeadline(job: PotongJob | null, receivedAt: number): number | null {
  if (!job || job.status !== "done" || !job.doneAt) return null;
  if (typeof job.autoDeleteInMs !== "number") return null;
  return receivedAt + Math.max(0, job.autoDeleteInMs);
}

export type AutoDeleteView = "hidden" | "counting" | "paused";

export function autoDeleteView(job: PotongJob, deadlineAt: number | null): AutoDeleteView {
  if (job.status !== "done" || !job.doneAt) return "hidden";
  return deadlineAt !== null ? "counting" : "paused";
}

export function countdownText(ms: number, remainingParts: number): string {
  const base = `Unduh dalam ${formatCountdown(ms)} sebelum file & data dihapus otomatis`;
  return remainingParts > 0 ? `${base} (sisa ${remainingParts} part)` : base;
}

export const MSG_EXPIRED = "File dan data job dihapus otomatis karena tidak diunduh dalam 1 menit";
export const MSG_DELIVERED = "File sudah terkirim dan dihapus otomatis dari server";
