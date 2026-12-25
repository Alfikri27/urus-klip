import type { DownloadState } from "./types";

export const DEFAULT_DOWNLOAD_TTL_MS = 60000;

/** Format sisa waktu (ms) menjadi MM:SS (dibulatkan ke atas, minimal 00:00). */
export function formatCountdown(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSec = Math.ceil(safe / 1000);
  const mm = Math.floor(totalSec / 60);
  const ss = totalSec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** Selisih jam server terhadap klien (ms) berdasarkan serverTime yang diterima. */
export function computeClockSkewMs(serverTime: string | null | undefined, clientNowMs: number): number {
  if (!serverTime) return 0;
  const t = Date.parse(serverTime);
  return Number.isFinite(t) ? t - clientNowMs : 0;
}

/** Sisa waktu (ms) sampai deadline, disinkronkan ke jam server. null bila tidak ada deadline. */
export function remainingMs(
  deadlineAt: string | null | undefined,
  skewMs: number,
  clientNowMs: number
): number | null {
  if (!deadlineAt) return null;
  const d = Date.parse(deadlineAt);
  if (!Number.isFinite(d)) return null;
  return Math.max(0, d - (clientNowMs + skewMs));
}

export interface CountdownView {
  /** Apakah countdown angka ditampilkan. */
  showTimer: boolean;
  tone: "timer" | "downloading" | "cleaning";
  title: string;
  detail: string;
}

export const AUTO_DELETED_MESSAGE = "File dan data klip sudah dihapus otomatis untuk menjaga penyimpanan tetap ringan.";

export function buildCountdownView(state: DownloadState | null | undefined, remaining: number | null): CountdownView {
  const clock = formatCountdown(remaining ?? 0);
  switch (state) {
    case "downloading":
      return {
        showTimer: false,
        tone: "downloading",
        title: "Unduhan dimulai",
        detail: "File akan dibersihkan otomatis setelah unduhan selesai.",
      };
    case "downloaded":
      return {
        showTimer: false,
        tone: "cleaning",
        title: "Unduhan selesai",
        detail: "File dan data klip sedang dibersihkan otomatis.",
      };
    case "partial":
      return {
        showTimer: true,
        tone: "timer",
        title: `Klip lain masih bisa diunduh dalam ${clock}`,
        detail: "Setelah itu file dan data dihapus otomatis.",
      };
    default:
      return {
        showTimer: true,
        tone: "timer",
        title: `Unduh dalam ${clock} sebelum file dan data dihapus otomatis`,
        detail: "Klik Download MP4 atau Download Semua (ZIP) untuk menyimpan klip.",
      };
  }
}

/** Apakah error dari getJob/unduh berarti job sudah tidak ada (dihapus otomatis). */
export function isJobGoneError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /tidak ditemukan|dihapus otomatis|HTTP 404|HTTP 410/i.test(msg);
}
