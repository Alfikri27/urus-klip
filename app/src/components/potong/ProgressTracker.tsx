"use client";

import { AlertCircle, CheckCircle2, Download, FileSearch, Loader2, Scissors, UploadCloud } from "lucide-react";
import type { PotongJob } from "@/lib/potong-types";

function getStageIndex(stage: string, status: string): number {
  if (status === "done" || stage === "done") return 3;
  if (stage === "splitting") return 2;
  if (stage === "downloading" || stage === "uploading") return 1;
  return 0;
}

export function ProgressTracker({
  job,
  uploadProgress,
}: {
  job: PotongJob | null;
  uploadProgress?: { fileName: string; percent: number } | null;
}) {
  if (!job && !uploadProgress) return null;
  const isUploadFlow = Boolean(uploadProgress) || job?.sourceType === "upload";
  const isError = job?.status === "error";
  const isDone = job?.status === "done";
  const activeStep = uploadProgress ? 1 : job ? getStageIndex(job.stage, job.status) : 0;
  const percent = uploadProgress
    ? Math.max(5, Math.min(55, Math.round(uploadProgress.percent * 0.55)))
    : Math.max(0, Math.min(100, Math.round(job?.percent ?? 0)));
  const message = uploadProgress
    ? `Mengunggah "${uploadProgress.fileName}" ke worker (${uploadProgress.percent}%)...`
    : job?.message || "Memproses video...";
  const stages = [
    { label: "1. Mengambil Info", icon: FileSearch },
    { label: isUploadFlow ? "2. Mengunggah Video" : "2. Mengunduh Video", icon: isUploadFlow ? UploadCloud : Download },
    { label: "3. Memotong Per Part", icon: Scissors },
    { label: "4. Siap Diunduh", icon: CheckCircle2 },
  ];

  return (
    <section aria-label="Progres pemotongan video" className={`rounded-2xl border p-4 shadow-xs sm:p-5 ${isError ? "border-red-300 bg-red-50/80" : isDone ? "border-emerald-300/80 bg-emerald-50/60" : "border-[#D7B48C]/70 bg-white dark:border-[#4A352C] dark:bg-[#241713]"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {isError ? <AlertCircle className="h-5 w-5 shrink-0 text-red-600" /> : isDone ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" /> : <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#A66E43]" />}
          <div className="min-w-0">
            <h3 className="break-words text-sm font-bold">{uploadProgress?.fileName || job?.title || "Memproses Video"}</h3>
            <p className={`break-words text-xs ${isError ? "font-medium text-red-700" : "text-[#6D4C41] dark:text-[#D7B48C]"}`}>{message}</p>
          </div>
        </div>
        <span className="shrink-0 rounded-full bg-[#F5ECE3] px-3 py-1 text-xs font-bold dark:bg-[#34231C]">{isError ? "Gagal" : `${percent}%`}</span>
      </div>
      <div className="mt-3.5 h-2.5 overflow-hidden rounded-full bg-[#EADAC9] dark:bg-[#3A2820]">
        <div className={`h-full rounded-full ${isError ? "bg-red-500" : isDone ? "bg-emerald-600" : "bg-[#A66E43]"}`} style={{ width: `${isError ? 100 : Math.max(4, percent)}%` }} />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stages.map((stage, idx) => {
          const Icon = stage.icon;
          const completed = isDone || idx < activeStep;
          const current = !isDone && !isError && idx === activeStep;
          return (
            <div key={stage.label} className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-semibold ${completed || current ? "border-[#A66E43]/40 bg-[#F5ECE3] dark:bg-[#34231C]" : "border-[#EADAC9]/70 text-[#6D4C41]/70"}`}>
              <Icon className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
              <span className="break-words">{stage.label}</span>
            </div>
          );
        })}
      </div>
      {isError && job?.error && <p className="mt-3 break-words rounded-xl border border-red-200 bg-white/80 p-3 text-xs text-red-700">{job.error}</p>}
    </section>
  );
}
