"use client";

import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  RETENTION_OPTIONS,
  formatDateTime,
  formatRetentionRule,
  formatStorageSize,
} from "@/lib/format";
import type { RetentionDays, StorageSummary } from "@/lib/types";

interface StoragePanelProps {
  summary: StorageSummary | null;
  loading: boolean;
  busy: boolean;
  notice: { tone: "ok" | "err"; text: string } | null;
  onRefresh: () => void;
  onSaveRetention: (days: RetentionDays) => void;
  onCleanupNow: () => void;
}

const cardCls =
  "rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]";
const btnGhostCls =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] bg-white px-3 py-1.5 text-xs font-medium text-[#3E2723] transition hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]";

export function StoragePanel({
  summary,
  loading,
  busy,
  notice,
  onRefresh,
  onSaveRetention,
  onCleanupNow,
}: StoragePanelProps) {
  const savedDays: RetentionDays = summary?.retentionDays ?? 7;
  const [selectedDays, setSelectedDays] = useState<RetentionDays>(savedDays);

  useEffect(() => {
    if (summary) {
      setSelectedDays(summary.retentionDays);
    }
  }, [summary]);

  const hasRetentionChanged = summary !== null && selectedDays !== summary.retentionDays;
  const activeRuleText = formatRetentionRule(summary ? summary.retentionDays : 7);

  return (
    <section className={`${cardCls} mt-5`} data-testid="storage-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-base font-bold text-[#3E2723] dark:text-[#FBF8F4]">
            <HardDrive className="h-4 w-4 shrink-0 text-[#A66E43]" />
            <span className="truncate">Urus Klip — Penyimpanan</span>
          </h3>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading || busy}
          className={btnGhostCls}
        >
          <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${loading ? "animate-spin" : ""}`} />
          <span>Muat ulang</span>
        </button>
      </div>

      {/* Ringkasan angka penyimpanan */}
      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 dark:border-[#533B32] dark:bg-[#180F0C]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
            Ukuran Video Aktif
          </p>
          <p
            data-testid="storage-active-size"
            className="mt-0.5 truncate text-lg font-bold tabular-nums text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? formatStorageSize(summary.activeBytes) : "—"}
          </p>
          <p className="truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
            {summary ? `${summary.activeFileCount} file aktif` : "Menghubungkan ke worker..."}
          </p>
        </div>

        <div className="min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 dark:border-[#533B32] dark:bg-[#180F0C]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
            Riwayat Tersimpan
          </p>
          <p
            data-testid="storage-history-count"
            className="mt-0.5 truncate text-lg font-bold tabular-nums text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? `${summary.historyCount} job` : "—"}
          </p>
          <p className="truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
            {summary
              ? summary.cleanedJobsCount > 0
                ? `${summary.cleanedJobsCount} file sudah dibersihkan`
                : "Semua riwayat teks tersimpan"
              : "—"}
          </p>
        </div>

        <div className="min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 dark:border-[#533B32] dark:bg-[#180F0C]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
            Retensi Aktif
          </p>
          <p
            data-testid="storage-retention-status"
            className="mt-0.5 truncate text-lg font-bold text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? (summary.retentionEnabled ? `${summary.retentionDays} hari` : "Nonaktif") : "—"}
          </p>
          <p className="flex items-center gap-1 truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">
            <Clock className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {summary?.lastCleanupAt ? `Terakhir: ${formatDateTime(summary.lastCleanupAt)}` : "Belum ada pembersihan"}
            </span>
          </p>
        </div>
      </div>

      {/* Keterangan aturan aktif */}
      <div
        data-testid="storage-retention-rule"
        className="mt-3 flex items-start gap-2 rounded-xl border border-[#EADAC9] bg-[#F5ECE3]/70 px-3 py-2 text-xs leading-relaxed text-[#6D4C41] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#D7B48C]"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#A66E43]" />
        <span className="min-w-0 break-words">{activeRuleText}</span>
      </div>

      {/* Pilihan retensi */}
      <div className="mt-3">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
          Batas Retensi File Video
        </p>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="radiogroup" aria-label="Pilihan retensi file video">
          {RETENTION_OPTIONS.map((opt) => {
            const active = selectedDays === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`retention-opt-${opt.value}`}
                disabled={busy || !summary}
                onClick={() => setSelectedDays(opt.value)}
                className={`min-h-[40px] rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "border-[#6D4C41] bg-[#6D4C41] text-white shadow-sm"
                    : "border-[#EADAC9] bg-[#FBF8F4] text-[#3E2723] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Pesan hasil aksi */}
      {notice && (
        <div
          role="status"
          data-testid="storage-notice"
          className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            notice.tone === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
              : "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
          }`}
        >
          {notice.tone === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span className="min-w-0 break-words">{notice.text}</span>
        </div>
      )}

      {/* Tombol aksi: Simpan Retensi & Bersihkan Sekarang */}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          data-testid="storage-save-retention"
          disabled={busy || !summary || !hasRetentionChanged}
          onClick={() => onSaveRetention(selectedDays)}
          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:text-sm"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
          <span>Simpan Retensi</span>
        </button>

        <button
          type="button"
          data-testid="storage-cleanup-now"
          disabled={busy || !summary}
          onClick={onCleanupNow}
          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-[#C69763] bg-[#F5ECE3] px-4 py-2.5 text-xs font-semibold text-[#3E2723] transition hover:bg-[#EADAC9] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:text-sm dark:border-[#6D4C41] dark:bg-[#3E2723] dark:text-[#FBF8F4] dark:hover:bg-[#533B32]"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4 shrink-0 text-[#A66E43] dark:text-[#D7B48C]" />}
          <span>Bersihkan File Lama Sekarang</span>
        </button>
      </div>
    </section>
  );
}
