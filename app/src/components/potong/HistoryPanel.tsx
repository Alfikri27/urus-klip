"use client";

import { Archive, Clock, Film, FolderOpen, History, Loader2, RefreshCw, Trash2, UploadCloud, Youtube } from "lucide-react";
import { resolvePotongAssetUrl } from "@/lib/potong-api";
import { formatPotongBytes, formatPotongTime } from "@/lib/potong-segments";
import type { PotongJob } from "@/lib/potong-types";

function formatCreatedAt(iso: string): string {
  try {
    return new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function HistoryPanel({
  jobs,
  activeJobId,
  loading,
  onRefresh,
  onSelectJob,
  onRequestDeleteJob,
  onRequestClearAll,
  onDownloadStart,
}: {
  jobs: PotongJob[];
  activeJobId: string | null;
  loading: boolean;
  onRefresh: () => void;
  onSelectJob: (job: PotongJob) => void;
  onRequestDeleteJob: (job: PotongJob) => void;
  onRequestClearAll: () => void;
  onDownloadStart?: (job: PotongJob) => void;
}) {
  return (
    <section aria-label="Riwayat pemotongan" className="rounded-2xl border border-[#D7B48C]/70 bg-white p-4 shadow-xs sm:p-6 dark:border-[#4A352C] dark:bg-[#241713]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EADAC9] pb-4 dark:border-[#3D2B24]">
        <div className="flex items-center gap-2.5">
          <History className="h-5 w-5 text-[#A66E43]" />
          <div>
            <h2 className="text-base font-bold">Riwayat Pemotongan Terbaru</h2>
            <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">Data dari worker Urus Potong. Klik untuk membuka ulang hasil part.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onRefresh} disabled={loading} className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Segarkan
          </button>
          {jobs.length > 0 && (
            <button type="button" onClick={onRequestClearAll} className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              <Trash2 className="h-3.5 w-3.5" /> Bersihkan Semua
            </button>
          )}
        </div>
      </div>
      {loading && jobs.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-[#6D4C41]"><Loader2 className="h-4 w-4 animate-spin" /> Memuat riwayat pemotongan...</div>
      ) : jobs.length === 0 ? (
        <div className="py-10 text-center">
          <Film className="mx-auto h-8 w-8 text-[#A66E43]" />
          <p className="mt-3 text-sm font-semibold">Belum ada riwayat pemotongan</p>
        </div>
      ) : (
        <div className="mt-4 space-y-2.5">
          {jobs.map((job) => {
            const partCount = job.partCount ?? job.parts?.length ?? 0;
            const totalSize = job.totalSizeBytes || (job.parts || []).reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
            return (
              <div key={job.id} className={`flex flex-col gap-3 rounded-2xl border p-3.5 sm:flex-row sm:items-center sm:justify-between ${activeJobId === job.id ? "border-[#A66E43] bg-[#F5ECE3]/80" : "border-[#EADAC9] bg-[#FBF8F4]/70 dark:border-[#3A2820] dark:bg-[#1C130F]"}`}>
                <button type="button" onClick={() => onSelectJob(job)} className="flex min-w-0 flex-1 items-start gap-3 text-left">
                  {job.sourceType === "upload" ? <UploadCloud className="mt-1 h-5 w-5 shrink-0 text-[#A66E43]" /> : <Youtube className="mt-1 h-5 w-5 shrink-0 text-[#A66E43]" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${job.status === "done" ? "bg-emerald-100 text-emerald-800" : job.status === "error" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>
                        {job.status === "done" ? "Selesai" : job.status === "error" ? "Gagal" : `Proses ${job.percent || 0}%`}
                      </span>
                      <span className="text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">{formatCreatedAt(job.createdAt)}</span>
                    </div>
                    <p className="mt-1 break-words text-sm font-bold">{job.title}</p>
                    <div className="mt-0.5 flex flex-wrap gap-x-2.5 text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                      <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{job.durationFormatted || formatPotongTime(job.durationSec)}</span>
                      <span>Per {formatPotongTime(job.segmentSeconds)}</span>
                      {partCount > 0 && <span>{partCount} Part</span>}
                      {totalSize > 0 && <span>{formatPotongBytes(totalSize)}</span>}
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button type="button" onClick={() => onSelectJob(job)} className="inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold">
                    <FolderOpen className="h-3.5 w-3.5 text-[#A66E43]" /> Buka
                  </button>
                  {job.status === "done" && job.zipUrl && (
                    <a href={resolvePotongAssetUrl(job.zipUrl)} download onClick={() => onDownloadStart?.(job)} className="inline-flex items-center gap-1 rounded-xl bg-[#A66E43] px-3 py-1.5 text-xs font-semibold text-white">
                      <Archive className="h-3.5 w-3.5" /> ZIP
                    </a>
                  )}
                  <button type="button" onClick={() => onRequestDeleteJob(job)} aria-label={`Hapus riwayat ${job.title}`} className="rounded-xl border border-red-200 bg-red-50 p-1.5 text-red-700">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
