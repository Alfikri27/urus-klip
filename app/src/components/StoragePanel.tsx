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
  DEFAULT_RETENTION_MINUTES,
  RETENTION_OPTIONS,
  RETENTION_UNIT_OPTIONS,
  convertRetentionInputToMinutes,
  formatDateTime,
  formatRetentionDuration,
  formatRetentionRule,
  formatStorageSize,
  resolveSummaryRetentionMinutes,
  retentionMinutesToCustomFields,
} from "@/lib/format";
import type { RetentionMinutes, RetentionUnit, StorageSummary } from "@/lib/types";

interface StoragePanelProps {
  summary: StorageSummary | null;
  loading: boolean;
  busy: boolean;
  notice: { tone: "ok" | "err"; text: string } | null;
  onRefresh: () => void;
  onSaveRetention: (minutes: RetentionMinutes) => void;
  onCleanupNow: () => void;
}

const cardCls =
  "rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]";
const btnGhostCls =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] bg-white px-3 py-1.5 text-xs font-medium text-[#3E2723] transition hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]";
const fieldCls =
  "min-h-[42px] w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm text-[#3E2723] outline-none transition focus:border-[#6D4C41] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#FBF8F4]";

export function StoragePanel({
  summary,
  loading,
  busy,
  notice,
  onRefresh,
  onSaveRetention,
  onCleanupNow,
}: StoragePanelProps) {
  const savedMinutes: RetentionMinutes = resolveSummaryRetentionMinutes(summary);
  const initialCustom = retentionMinutesToCustomFields(savedMinutes);
  const [selectedMinutes, setSelectedMinutes] = useState<RetentionMinutes>(savedMinutes);
  const [customAmount, setCustomAmount] = useState(initialCustom.amount);
  const [customUnit, setCustomUnit] = useState<RetentionUnit>(initialCustom.unit);
  const [customError, setCustomError] = useState<string | null>(null);

  const syncFromMinutes = (minutes: RetentionMinutes) => {
    setSelectedMinutes(minutes);
    const fields = retentionMinutesToCustomFields(minutes);
    setCustomAmount(fields.amount);
    setCustomUnit(fields.unit);
    setCustomError(null);
  };

  useEffect(() => {
    if (!summary) return;
    syncFromMinutes(resolveSummaryRetentionMinutes(summary));
    // Sinkronkan ulang hanya saat nilai tersimpan berubah (muat ulang / simpan).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary?.retentionMinutes, summary?.retentionDays, summary?.retentionEnabled]);

  const applyCustomDraft = (amount: string, unit: RetentionUnit) => {
    setCustomAmount(amount);
    setCustomUnit(unit);
    setCustomError(null);
    try {
      const minutes = convertRetentionInputToMinutes(amount, unit);
      setSelectedMinutes(minutes);
    } catch {
      setSelectedMinutes(Number.NaN);
    }
  };

  const pendingMinutes = (() => {
    if (selectedMinutes === 0) return 0;
    try {
      return convertRetentionInputToMinutes(customAmount, customUnit);
    } catch {
      return null;
    }
  })();

  const saveDisabled =
    busy || !summary || (pendingMinutes !== null && pendingMinutes === savedMinutes);
  const activeRuleText = formatRetentionRule(summary ? savedMinutes : DEFAULT_RETENTION_MINUTES);

  const handleSaveClick = () => {
    if (!summary || busy) return;
    if (selectedMinutes === 0) {
      setCustomError(null);
      onSaveRetention(0);
      return;
    }
    try {
      const minutes = convertRetentionInputToMinutes(customAmount, customUnit);
      setCustomError(null);
      setSelectedMinutes(minutes);
      onSaveRetention(minutes);
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "Durasi retensi tidak valid.");
    }
  };

  return (
    <section className={`${cardCls} mt-5 w-full max-w-full min-w-0 overflow-x-hidden`} data-testid="storage-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 max-w-full">
          <h3 className="flex items-center gap-2 text-base font-bold text-[#3E2723] dark:text-[#FBF8F4]">
            <HardDrive className="h-4 w-4 shrink-0 text-[#A66E43]" />
            <span className="min-w-0 break-words">Urus Klip — Penyimpanan</span>
          </h3>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading || busy}
          className={`${btnGhostCls} shrink-0`}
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
            className="mt-0.5 break-words text-lg font-bold tabular-nums text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? formatStorageSize(summary.activeBytes) : "—"}
          </p>
          <p className="break-words text-xs text-[#6D4C41] dark:text-[#D7B48C]">
            {summary ? `${summary.activeFileCount} file aktif` : "Menghubungkan ke worker..."}
          </p>
        </div>

        <div className="min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 dark:border-[#533B32] dark:bg-[#180F0C]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
            Riwayat Tersimpan
          </p>
          <p
            data-testid="storage-history-count"
            className="mt-0.5 break-words text-lg font-bold tabular-nums text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? `${summary.historyCount} job` : "—"}
          </p>
          <p className="break-words text-xs text-[#6D4C41] dark:text-[#D7B48C]">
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
            className="mt-0.5 break-words text-lg font-bold text-[#3E2723] dark:text-[#FBF8F4]"
          >
            {summary ? formatRetentionDuration(savedMinutes) : "—"}
          </p>
          <p className="flex items-start gap-1 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
            <Clock className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0 break-words">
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
        <p className="mb-2 break-words text-xs leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">
          Default 10 menit. Pilih preset, atau ketik durasi sendiri lalu simpan.
        </p>
        <div className="grid w-full min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-4" role="radiogroup" aria-label="Pilihan retensi file video">
          {RETENTION_OPTIONS.map((opt) => {
            const active = pendingMinutes === opt.value || (opt.value === 0 && selectedMinutes === 0);
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`retention-opt-${opt.value}`}
                disabled={busy || !summary}
                onClick={() => syncFromMinutes(opt.value)}
                className={`min-h-[40px] w-full min-w-0 whitespace-normal break-words rounded-xl border px-2 py-2 text-center text-xs font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-50 ${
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

        <div className="mt-3 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
            Durasi kustom
          </p>
          <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Angka durasi retensi</span>
              <input
                type="text"
                inputMode="numeric"
                data-testid="retention-custom-amount"
                disabled={busy || !summary}
                value={customAmount}
                onChange={(e) => applyCustomDraft(e.target.value, customUnit)}
                placeholder="Contoh: 45"
                className={fieldCls}
              />
            </label>
            <label className="min-w-0 sm:w-32">
              <span className="sr-only">Satuan durasi retensi</span>
              <select
                data-testid="retention-custom-unit"
                disabled={busy || !summary}
                value={customUnit}
                onChange={(e) => applyCustomDraft(customAmount, e.target.value as RetentionUnit)}
                className={fieldCls}
              >
                {RETENTION_UNIT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {customError && (
            <p data-testid="retention-custom-error" className="mt-2 break-words text-xs text-red-700 dark:text-red-300">
              {customError}
            </p>
          )}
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
          disabled={saveDisabled}
          onClick={handleSaveClick}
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
          className="inline-flex min-h-[42px] w-full min-w-0 items-center justify-center gap-2 rounded-xl border border-[#C69763] bg-[#F5ECE3] px-3 py-2.5 text-xs font-semibold text-[#3E2723] transition hover:bg-[#EADAC9] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto sm:px-4 sm:text-sm dark:border-[#6D4C41] dark:bg-[#3E2723] dark:text-[#FBF8F4] dark:hover:bg-[#533B32]"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4 shrink-0 text-[#A66E43] dark:text-[#D7B48C]" />}
          <span className="break-words text-center">Bersihkan File Lama Sekarang</span>
        </button>
      </div>
    </section>
  );
}
