"use client";

import { useEffect, useRef, useState } from "react";
import { Clock, FileVideo, HardDrive, Loader2, Scissors, UploadCloud, X } from "lucide-react";
import { formatDurationLabel, formatPotongBytes, formatPotongTime } from "@/lib/potong-segments";
import { DurationSelector } from "./DurationSelector";
import { SegmentPreview } from "./SegmentPreview";

const ACCEPTED = ".mp4,.mov,.mkv,.webm,video/mp4,video/quicktime,video/x-matroska,video/webm";

export function LocalUploadTab({
  segmentSeconds,
  busy,
  uploadPercent,
  onChangeSegmentSeconds,
  onStartUploadSplit,
}: {
  segmentSeconds: number;
  busy: boolean;
  uploadPercent: number | null;
  onChangeSegmentSeconds: (seconds: number) => void;
  onStartUploadSplit: (file: File, segmentSeconds: number) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      setDurationSec(0);
      return;
    }
    const objUrl = URL.createObjectURL(selectedFile);
    setPreviewUrl(objUrl);
    return () => URL.revokeObjectURL(objUrl);
  }, [selectedFile]);

  return (
    <div className="space-y-5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (!busy && e.dataTransfer.files?.[0]) setSelectedFile(e.dataTransfer.files[0]);
        }}
        className={`rounded-2xl border-2 border-dashed p-6 text-center ${dragActive ? "border-[#A66E43] bg-[#F5ECE3]" : "border-[#D7B48C] bg-[#FBF8F4] dark:border-[#4A352C] dark:bg-[#1B120E]"}`}
      >
        <input ref={fileInputRef} type="file" accept={ACCEPTED} disabled={busy} onChange={(e) => setSelectedFile(e.target.files?.[0] || null)} className="hidden" />
        <UploadCloud className="mx-auto h-8 w-8 text-[#A66E43]" />
        <h3 className="mt-3 text-sm font-bold">Tarik & letakkan video di sini, atau pilih dari HP / PC</h3>
        <p className="mt-1 text-xs text-[#6D4C41] dark:text-[#D7B48C]">Mendukung MP4, MOV, MKV, dan WEBM.</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button type="button" disabled={busy} onClick={() => fileInputRef.current?.click()} className="inline-flex items-center gap-2 rounded-xl bg-[#3E2723] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 dark:bg-[#A66E43]">
            <FileVideo className="h-4 w-4" />
            {selectedFile ? "Ganti File Video" : "Pilih File Video"}
          </button>
          {selectedFile && !busy && (
            <button type="button" onClick={() => { setSelectedFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }} className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-sm font-semibold">
              <X className="h-4 w-4" /> Hapus Pilihan
            </button>
          )}
        </div>
      </div>

      {selectedFile && previewUrl && (
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-3.5 lg:grid-cols-12 dark:border-[#3F2C24] dark:bg-[#1B120E]">
          <div className="lg:col-span-7">
            <video
              key={previewUrl}
              controls
              playsInline
              preload="metadata"
              src={previewUrl}
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) setDurationSec(Math.round(dur * 10) / 10);
              }}
              className="aspect-video w-full rounded-xl bg-black"
            />
          </div>
          <div className="rounded-xl border border-[#EADAC9] bg-white p-4 lg:col-span-5 dark:border-[#3F2C24] dark:bg-[#241713]">
            <h3 className="break-words text-sm font-bold">{selectedFile.name}</h3>
            <div className="mt-3 space-y-2 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
              <div className="flex justify-between gap-2"><span className="inline-flex items-center gap-1.5"><HardDrive className="h-3.5 w-3.5" /> Ukuran</span><span className="font-semibold">{formatPotongBytes(selectedFile.size)}</span></div>
              <div className="flex justify-between gap-2"><span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> Durasi</span><span className="font-mono font-bold">{durationSec > 0 ? formatPotongTime(durationSec) : "Membaca..."}</span></div>
            </div>
            {uploadPercent !== null && (
              <div className="mt-4">
                <div className="flex justify-between text-xs font-semibold"><span>Mengunggah video...</span><span>{uploadPercent}%</span></div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#EADAC9]"><div className="h-full bg-[#A66E43]" style={{ width: `${uploadPercent}%` }} /></div>
              </div>
            )}
          </div>
        </div>
      )}

      <div>
        <label className="mb-2 block text-sm font-bold">Durasi Potong Per Part</label>
        <DurationSelector valueSeconds={segmentSeconds} onChange={onChangeSegmentSeconds} disabled={busy} />
      </div>
      {durationSec > 0 && <SegmentPreview durationSec={durationSec} segmentSeconds={segmentSeconds} />}
      <div className="flex flex-col gap-3 border-t border-[#EADAC9] pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-[#3D2B24]">
        <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">File dikirim ke worker Potong lalu dipotong FULL sampai detik terakhir.</p>
        <button
          type="button"
          disabled={busy || !selectedFile}
          onClick={() => selectedFile && void onStartUploadSplit(selectedFile, segmentSeconds)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#A66E43] px-6 py-3.5 text-sm font-bold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
          Potong Per {formatDurationLabel(segmentSeconds)}
        </button>
      </div>
    </div>
  );
}
