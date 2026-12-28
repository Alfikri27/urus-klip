"use client";

import { useState } from "react";
import { Archive, Calendar, Clock, Download, Film, HardDrive, Loader2, Play, Send, Trash2, X } from "lucide-react";
import { resolvePotongAssetUrl } from "@/lib/potong-api";
import { autoDeleteView } from "@/lib/potong-autodelete";
import { formatPotongBytes, formatPotongTime } from "@/lib/potong-segments";
import type { PotongJob } from "@/lib/potong-types";
import { AutoDeleteBanner } from "./AutoDeleteBanner";

export function JobResultsGrid({
  job,
  onRequestDeleteJob,
  deadlineAt = null,
  onAutoExpire,
  onDownloadStart,
  selectedParts = [],
  onTogglePart,
  onSchedulePart,
  schedulingIndex = null,
  onOpenManyPage,
  streamingLink = null,
  streamingNote = null,
}: {
  job: PotongJob;
  onRequestDeleteJob: (job: PotongJob) => void;
  deadlineAt?: number | null;
  onAutoExpire?: (job: PotongJob) => void;
  onDownloadStart?: (job: PotongJob) => void;
  selectedParts?: number[];
  onTogglePart?: (index: number) => void;
  onSchedulePart?: (job: PotongJob, partIndex: number) => void;
  schedulingIndex?: number | null;
  onOpenManyPage?: () => void;
  streamingLink?: string | null;
  streamingNote?: string | null;
}) {
  const [previewPartIndex, setPreviewPartIndex] = useState<number | null>(null);
  if (job.status !== "done" || !job.parts?.length) return null;
  const totalBytes = job.totalSizeBytes || job.parts.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);

  return (
    <section aria-label="Hasil potongan video" className="rounded-2xl border border-[#D7B48C]/70 bg-white p-4 shadow-sm sm:p-6 dark:border-[#4A352C] dark:bg-[#241713]">
      <div className="flex flex-col gap-4 border-b border-[#EADAC9] pb-4 lg:flex-row lg:items-center lg:justify-between dark:border-[#3D2B24]">
        <div className="flex min-w-0 items-start gap-3">
          {job.thumbnail ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={job.thumbnail} alt="" className="h-14 w-24 shrink-0 rounded-xl border object-cover" />
          ) : (
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#F5ECE3] text-[#A66E43]"><Film className="h-6 w-6" /></div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">Siap Diunduh · {job.parts.length} Part</span>
              {job.quality && <span className="rounded-full bg-[#F5ECE3] px-2.5 py-0.5 text-[11px] font-semibold">{job.quality === "best" ? "Tertinggi" : `${job.quality}p`}</span>}
            </div>
            <h2 className="mt-1 break-words text-base font-bold sm:text-lg">{job.title}</h2>
            {streamingLink ? (
              <p className="mt-1 break-all text-xs">
                Versi lengkap:{" "}
                <a href={streamingLink} target="_blank" rel="noreferrer" className="font-semibold underline">
                  {streamingLink}
                </a>
              </p>
            ) : streamingNote ? (
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">{streamingNote}</p>
            ) : null}
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
              {job.channel && <span className="break-words">{job.channel}</span>}
              <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{job.durationFormatted || formatPotongTime(job.durationSec)}</span>
              <span className="inline-flex items-center gap-1"><HardDrive className="h-3.5 w-3.5" />{formatPotongBytes(totalBytes)}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <a href={resolvePotongAssetUrl(job.zipUrl)} download onClick={() => onDownloadStart?.(job)} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#3E2723] px-4 py-2.5 text-sm font-semibold text-white sm:flex-none dark:bg-[#A66E43]">
            <Archive className="h-4 w-4" /> Download Semua (ZIP)
          </a>
          {onOpenManyPage && (
            <button type="button" data-testid="potong-open-manypage" onClick={onOpenManyPage} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-[#EADAC9] px-4 py-2.5 text-sm font-semibold sm:flex-none dark:border-[#533B32]">
              <Send className="h-4 w-4" /> Kirim ke ManyPage
            </button>
          )}
          <button type="button" onClick={() => onRequestDeleteJob(job)} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-red-700">
            <Trash2 className="h-4 w-4" /> Hapus Job
          </button>
        </div>
      </div>

      <AutoDeleteBanner
        view={autoDeleteView(job, deadlineAt)}
        deadlineAt={deadlineAt}
        remainingParts={job.deliveredParts && job.deliveredParts.length > 0 ? job.parts.length : 0}
        onExpire={() => onAutoExpire?.(job)}
      />

      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {job.parts.map((part) => {
          const open = previewPartIndex === part.index;
          const streamHref = resolvePotongAssetUrl(part.streamUrl);
          const downloadHref = resolvePotongAssetUrl(part.downloadUrl);
          return (
            <article key={part.filename || part.index} className={`flex flex-col justify-between rounded-2xl border bg-[#FBF8F4] p-4 dark:bg-[#1C130F] ${selectedParts.includes(part.index) ? "border-[#A66E43] ring-2 ring-[#A66E43]/45" : "border-[#EADAC9] dark:border-[#3D2B24]"}`}>
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-flex rounded-lg bg-[#3E2723] px-2.5 py-1 text-xs font-bold text-white dark:bg-[#A66E43]">{part.fullLabel || `Part ${part.index}`}</span>
                    <p className="mt-2 font-mono text-xs font-semibold text-[#6D4C41] dark:text-[#D7B48C]">{part.rangeFormatted}</p>
                  </div>
                  <div className="text-right text-xs">
                    <p className="font-semibold">{formatPotongTime(part.durationSec)}</p>
                    <p className="text-[#6D4C41] dark:text-[#D7B48C]">{formatPotongBytes(part.sizeBytes)}</p>
                  </div>
                </div>
                {onTogglePart && (
                  <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#6D4C41] dark:text-[#D7B48C]">
                    <input type="checkbox" checked={selectedParts.includes(part.index)} onChange={() => onTogglePart(part.index)} className="h-4 w-4 accent-[#A66E43]" />
                    Pilih part
                  </label>
                )}
                {open && (
                  <video key={streamHref} controls playsInline preload="metadata" src={streamHref} className="mt-3 aspect-video w-full rounded-xl bg-black" />
                )}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => setPreviewPartIndex(open ? null : part.index)} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold">
                  {open ? <X className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  {open ? "Tutup Preview" : "Putar Preview"}
                </button>
                <a href={downloadHref} download={part.filename} onClick={() => onDownloadStart?.(job)} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#A66E43] px-3 py-2 text-xs font-semibold text-white">
                  <Download className="h-3.5 w-3.5" /> Download Part
                </a>
                {onSchedulePart && (
                  <button
                    type="button"
                    data-testid={`potong-schedule-${part.index}`}
                    onClick={() => onSchedulePart(job, part.index)}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] px-3 py-2 text-xs font-semibold dark:border-[#533B32]"
                  >
                    {schedulingIndex === part.index ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Calendar className="h-3.5 w-3.5" />}
                    Jadwalkan di Urus Jadwal
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
