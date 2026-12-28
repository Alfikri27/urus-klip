"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, ClipboardPaste, Clock, ExternalLink, Loader2, Scissors, Search, User, Youtube } from "lucide-react";
import { fetchPotongVideoInfo } from "@/lib/potong-api";
import {
  POTONG_QUALITY_OPTIONS,
  buildYouTubeEmbedUrl,
  formatDurationLabel,
  formatPotongTime,
  parseYouTubeId,
  type PotongQuality,
} from "@/lib/potong-segments";
import type { PotongSplitPayload, PotongVideoInfo } from "@/lib/potong-types";
import { DurationSelector } from "./DurationSelector";
import { SegmentPreview } from "./SegmentPreview";

export function YouTubeTab({
  segmentSeconds,
  quality,
  busy,
  onChangeSegmentSeconds,
  onChangeQuality,
  onStartSplit,
  onNotify,
  initialUrl = "",
  initialInfo = null,
  onSourceChange,
}: {
  segmentSeconds: number;
  quality: PotongQuality;
  busy: boolean;
  onChangeSegmentSeconds: (seconds: number) => void;
  onChangeQuality: (quality: PotongQuality) => void;
  onStartSplit: (payload: PotongSplitPayload) => Promise<void>;
  onNotify: (message: string, tone?: "info" | "error") => void;
  initialUrl?: string;
  initialInfo?: PotongVideoInfo | null;
  onSourceChange?: (url: string, info: PotongVideoInfo | null) => void;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<PotongVideoInfo | null>(initialInfo);
  const lastLoadedVideoIdRef = useRef<string | null>(initialInfo ? parseYouTubeId(initialUrl) : null);

  useEffect(() => {
    onSourceChange?.(url, videoInfo);
  }, [url, videoInfo, onSourceChange]);

  const detectedVideoId = parseYouTubeId(url);
  const activeEmbedId = videoInfo?.id || detectedVideoId;

  const loadInfoForUrl = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!parseYouTubeId(trimmed)) {
      setInfoError("Link YouTube tidak valid. Gunakan format youtube.com/watch?v=..., youtu.be/..., shorts/..., atau live/...");
      return;
    }
    setLoadingInfo(true);
    setInfoError(null);
    try {
      const res = await fetchPotongVideoInfo(trimmed, segmentSeconds);
      setVideoInfo(res.info);
      lastLoadedVideoIdRef.current = parseYouTubeId(trimmed);
    } catch (err) {
      setInfoError(err instanceof Error ? err.message : "Gagal memuat info video YouTube.");
      setVideoInfo(null);
    } finally {
      setLoadingInfo(false);
    }
  };

  useEffect(() => {
    if (!detectedVideoId) {
      setVideoInfo(null);
      lastLoadedVideoIdRef.current = null;
      return;
    }
    if (detectedVideoId === lastLoadedVideoIdRef.current) return;
    const timer = setTimeout(() => {
      void loadInfoForUrl(url);
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detectedVideoId, url]);

  return (
    <div className="space-y-5">
      <div>
        <label htmlFor="potong-youtube-url" className="mb-2 flex items-center gap-2 text-sm font-bold">
          <Youtube className="h-4 w-4 text-[#A66E43]" />
          Tempel Link Video YouTube
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id="potong-youtube-url"
            type="url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setInfoError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void loadInfoForUrl(url);
              }
            }}
            placeholder="https://www.youtube.com/watch?v=... / youtu.be/... / shorts/... / live/..."
            className="min-w-0 flex-1 rounded-xl border border-[#D7B48C]/85 bg-[#FBF8F4] px-4 py-3 text-sm outline-none focus:border-[#A66E43] dark:border-[#4A352C] dark:bg-[#1B120E]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                try {
                  const text = await navigator.clipboard.readText();
                  if (!text.trim()) return onNotify("Clipboard kosong.", "error");
                  setUrl(text.trim());
                  onNotify("Link ditempel dari clipboard.");
                } catch {
                  onNotify("Akses clipboard ditolak browser. Tempel manual dengan Ctrl+V.", "error");
                }
              }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#D7B48C]/85 bg-[#F5ECE3] px-4 py-3 text-sm font-semibold disabled:opacity-50 sm:flex-none dark:border-[#4A352C] dark:bg-[#32221B]"
            >
              <ClipboardPaste className="h-4 w-4 text-[#A66E43]" />
              Tempel
            </button>
            <button
              type="button"
              onClick={() => void loadInfoForUrl(url)}
              disabled={loadingInfo || !url.trim()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#3E2723] px-4 py-3 text-sm font-semibold text-[#FBF8F4] disabled:opacity-50 sm:flex-none dark:bg-[#A66E43]"
            >
              {loadingInfo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Muat Video
            </button>
          </div>
        </div>
        {infoError && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-words">{infoError}</span>
          </div>
        )}
      </div>

      {activeEmbedId && (
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-3.5 lg:grid-cols-12 dark:border-[#3F2C24] dark:bg-[#1B120E]">
          <div className="lg:col-span-7">
            <div className="overflow-hidden rounded-xl border border-[#D7B48C]/60 bg-black">
              <iframe
                key={activeEmbedId}
                src={videoInfo?.embedUrl || buildYouTubeEmbedUrl(activeEmbedId)}
                title={videoInfo?.title || "Pratinjau Video YouTube"}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="aspect-video w-full"
              />
            </div>
          </div>
          <div className="flex min-w-0 flex-col justify-between gap-3 lg:col-span-5">
            {loadingInfo && !videoInfo ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#D7B48C] p-6 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-[#A66E43]" />
                <p className="text-sm font-semibold">Mengambil detail video...</p>
              </div>
            ) : videoInfo ? (
              <div className="rounded-xl border border-[#EADAC9] bg-white p-3.5 dark:border-[#3F2C24] dark:bg-[#241713]">
                <h3 className="break-words text-sm font-bold">{videoInfo.title}</h3>
                <div className="mt-3 space-y-1.5 border-t border-[#EADAC9] pt-3 text-xs text-[#6D4C41] dark:border-[#3D2B24] dark:text-[#D7B48C]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5"><User className="h-3.5 w-3.5 text-[#A66E43]" /> Channel</span>
                    <span className="break-words text-right font-semibold text-[#3E2723] dark:text-[#FBF8F4]">{videoInfo.channel}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5 text-[#A66E43]" /> Durasi Total</span>
                    <span className="font-mono font-bold">{videoInfo.durationFormatted || formatPotongTime(videoInfo.duration)}</span>
                  </div>
                </div>
                {videoInfo.webpageUrl && (
                  <a href={videoInfo.webpageUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#6D4C41] dark:text-[#D7B48C]">
                    <ExternalLink className="h-3.5 w-3.5" /> Buka di YouTube
                  </a>
                )}
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-[#D7B48C] p-5 text-center text-xs font-semibold">Video terdeteksi. Klik Muat Video untuk melihat durasi dan rencana part.</p>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <label className="mb-2 block text-sm font-bold">Durasi Potong Per Part</label>
          <DurationSelector valueSeconds={segmentSeconds} onChange={onChangeSegmentSeconds} disabled={busy} />
        </div>
        <div className="lg:col-span-5">
          <label className="mb-2 block text-sm font-bold">Pilihan Resolusi Video</label>
          <div className="flex flex-wrap gap-2">
            {POTONG_QUALITY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={busy}
                onClick={() => onChangeQuality(opt.value)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold sm:text-sm ${
                  quality === opt.value ? "bg-[#3E2723] text-[#FBF8F4] dark:bg-[#A66E43]" : "border border-[#D7B48C]/75 bg-white text-[#6D4C41] dark:border-[#4A352C] dark:bg-[#2B1D17] dark:text-[#D7B48C]"
                } disabled:opacity-50`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {videoInfo && videoInfo.duration > 0 && <SegmentPreview durationSec={videoInfo.duration} segmentSeconds={segmentSeconds} />}

      <div className="flex flex-col gap-3 border-t border-[#EADAC9] pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-[#3D2B24]">
        <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">Semua bagian dipotong FULL 100% sampai detik terakhir.</p>
        <button
          type="button"
          disabled={busy || !detectedVideoId}
          onClick={() =>
            void onStartSplit({
              url: url.trim(),
              segmentSeconds,
              quality,
              title: videoInfo?.title,
              channel: videoInfo?.channel,
              thumbnail: videoInfo?.thumbnail,
              durationSec: videoInfo?.duration,
            })
          }
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#A66E43] px-6 py-3.5 text-sm font-bold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
          Potong Per {formatDurationLabel(segmentSeconds)}
        </button>
      </div>
    </div>
  );
}
