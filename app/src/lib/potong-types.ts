import type { PlannedSegment, PotongQuality } from "./potong-segments";

export interface PotongHealth {
  ok: boolean;
  service?: string;
  ytDlp?: boolean;
  ffmpeg?: boolean;
  activeJobs?: number;
  totalJobs?: number;
}

export interface PotongVideoInfo {
  id: string;
  title: string;
  channel: string;
  duration: number;
  durationFormatted: string;
  thumbnail: string;
  webpageUrl: string;
  embedUrl: string;
}

export interface PotongVideoInfoResponse {
  ok: boolean;
  info: PotongVideoInfo;
  segmentSeconds: number;
  plannedParts: PlannedSegment[];
}

export interface PotongJobPart {
  index: number;
  totalParts: number;
  label: string;
  fullLabel: string;
  filename: string;
  sizeBytes: number;
  durationSec: number;
  startSec?: number;
  endSec?: number;
  rangeFormatted: string;
  streamUrl: string;
  downloadUrl: string;
}

export interface PotongJob {
  id: string;
  sourceType: "youtube" | "upload" | string;
  url?: string;
  videoId?: string;
  title: string;
  channel?: string;
  thumbnail?: string;
  durationSec: number;
  durationFormatted?: string;
  segmentSeconds: number;
  quality?: string;
  status: "processing" | "done" | "error" | "queued" | string;
  stage: string;
  percent: number;
  message: string;
  createdAt: string;
  partCount?: number;
  totalSizeBytes?: number;
  parts: PotongJobPart[];
  zipUrl: string;
  error?: string | null;
  doneAt?: string;
  autoDeleteAt?: string | null;
  autoDeleteInMs?: number | null;
  transferActive?: boolean;
  deliveredParts?: string[];
}

export interface PotongSplitPayload {
  url: string;
  segmentSeconds: number;
  quality: PotongQuality;
  title?: string;
  channel?: string;
  thumbnail?: string;
  durationSec?: number;
}

export interface PotongSplitResponse {
  ok: boolean;
  jobId: string;
  job: PotongJob;
}
