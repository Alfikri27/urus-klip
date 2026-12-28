export type SourceTab = "youtube" | "gdrive" | "upload";
export type Ratio = "9:16" | "16:9" | "1:1" | "4:5";
export type Quality = "480p" | "720p" | "1080p";
export type FaceFocus = "auto" | "center" | "blur_bg";
export type SubtitleStyle = "kasual" | "hijau" | "tegas" | "minimal";
export type SubtitleSize = "sm" | "md" | "lg";
export type SubtitlePosition = "bottom" | "middle";
export type TitleFormat = "bottom_white_card" | "top_quote" | "none";
export type TitleSize = "small" | "medium" | "large";
export type AnalysisSource = "gemini" | "local";
export type MusicMode = "auto_niche" | "manual";
export type JobStatus = "analyzing" | "ready" | "rendering" | "done" | "error" | string;
export type FileStatus = "active" | "expired" | string;
export type DownloadState = "pending" | "downloading" | "partial" | "downloaded";
export type RetentionDays = number;
export type RetentionMinutes = number;
export type RetentionUnit = "minutes" | "hours" | "days";

export interface AiSettingsStatus {
  ok?: boolean;
  aiEnabled: boolean;
  hasGeminiKey: boolean;
  aiModel: string;
  aiProvider: "gemini" | string;
}

export interface MusicItem {
  id: string;
  name: string;
  filename: string;
  durationSec: number;
  sizeBytes: number;
  sourceUrl?: string | null;
  createdAt: string;
}

export interface MusicNicheConfig {
  id: string;
  label: string;
  musicId: string | null;
  volume: number;
}

export interface MusicDefaults {
  musicEnabled: boolean;
  musicMode: MusicMode;
  musicId: string | null;
  musicVolume: number;
  niches: MusicNicheConfig[];
}

export interface MusicLibraryResponse {
  ok: boolean;
  items: MusicItem[];
  defaults: MusicDefaults;
}

export interface SubtitleWord { start: number; end: number; word: string }
export interface SubtitleLine { start: number; end: number; text: string; words?: SubtitleWord[] }

export interface Highlight {
  id: string;
  title: string;
  reason?: string;
  niche?: string;
  score?: number;
  startSec: number;
  endSec: number;
  durationSec?: number;
  matchedTopics?: string[];
  excerpt?: string;
  subtitles?: SubtitleLine[];
  manual?: boolean;
}

export interface TranscriptSegment {
  id: number;
  start: number;
  end: number;
  text: string;
}

export interface JobMeta {
  title?: string;
  uploader?: string;
  thumbnail?: string;
  duration?: number;
  width?: number;
  height?: number;
  language?: string;
  transcriptSource?: string;
  analysisSource?: AnalysisSource;
  sizeBytes?: number;
}

export interface RenderedClip {
  id: string;
  fileName: string;
  thumbnailFileName?: string;
  thumbnailUrl?: string;
  title: string;
  titleFormat?: TitleFormat | string;
  titleSize?: TitleSize | string;
  frameEnabled?: boolean;
  frameColor?: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  ratio: string;
  quality: string;
  faceFocus?: string;
  subtitleStyle?: string;
  tracking?: {
    totalSampledFrames?: number;
    facesDetectedFrames?: number;
    multiSpeakerFrames?: number;
    mode?: string;
  };
  streamUrl: string;
  downloadUrl: string;
  fileAvailable?: boolean;
  postTitle?: string;
  postCaption?: string;
}

export interface JobRecord {
  id: string;
  status: JobStatus;
  stage?: string;
  progress?: number;
  fileStatus?: FileStatus;
  filesCleanedAt?: string | null;
  sourceType: string;
  sourceUrl?: string;
  streamingLink?: string | null;
  streamingStatus?: string | null;
  streamingError?: string | null;
  streamingSaved?: boolean;
  focusTopics?: string;
  targetDuration?: number;
  downloadQuality?: string;
  analysisSource?: AnalysisSource;
  createdAt: string;
  updatedAt?: string;
  meta?: JobMeta | null;
  highlights?: Highlight[];
  transcript?: TranscriptSegment[];
  renderedClips?: RenderedClip[];
  logs?: string[];
  error?: string | null;
  zipUrl?: string | null;
  autoDeleteAfterDownload?: boolean;
  downloadDeadlineAt?: string | null;
  downloadState?: DownloadState | null;
  downloadedClips?: string[];
  serverTime?: string;
  highlightsCount?: number;
  renderedCount?: number;
}

export interface ClipSettings {
  ratio: Ratio;
  quality: Quality;
  faceFocus: FaceFocus;
  subtitleEnabled: boolean;
  subtitleStyle: SubtitleStyle;
  subtitleSize: SubtitleSize;
  subtitlePosition: SubtitlePosition;
  showTitle: boolean;
  titleFormat: TitleFormat;
  titleSize: TitleSize;
  titleBgColor: string;
  titleTextColor: string;
  titleAccentColor: string;
  customTitle?: string;
  frameEnabled: boolean;
  frameColor: string;
  musicEnabled: boolean;
  musicMode: MusicMode;
  musicId: string | null;
  musicVolume: number;
}

export interface AppSettings extends ClipSettings {
  targetDuration: number;
  maxHighlights: number;
  downloadQuality: Quality;
  language: string;
  musicNiches?: MusicNicheConfig[];
}

export interface RenderClipPayload {
  id: string;
  niche?: string;
  startSec: number;
  endSec: number;
  title: string;
  customTitle?: string;
  isCustomTitle?: boolean;
  showTitle: boolean;
  showTitleOverlay?: boolean;
  titleFormat: TitleFormat;
  titleSize?: TitleSize;
  titleBgColor?: string;
  titleTextColor?: string;
  titleAccentColor?: string;
  frameEnabled: boolean;
  frameColor?: string;
  subtitleEnabled: boolean;
  subtitleStyle: SubtitleStyle;
  subtitleSize: SubtitleSize;
  subtitlePosition: SubtitlePosition;
  customSubtitles?: SubtitleLine[];
  ratio: Ratio;
  quality: Quality;
  faceFocus: FaceFocus;
  musicEnabled?: boolean;
  musicMode?: MusicMode;
  musicOverride?: boolean;
  musicId?: string | null;
  musicVolume?: number;
}

export interface CookiesStatus {
  ok: boolean;
  configured: boolean;
  count: number;
  updatedAt: string | null;
  sharedWith?: string;
}

export interface ConfirmDialogConfig {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  onConfirm: () => Promise<void> | void;
}

export interface StorageCleanupResult {
  ok?: boolean;
  skipped?: boolean;
  reason?: string;
  deletedFiles: number;
  freedBytes: number;
  freedMB: number;
  cleanedJobs: number;
  retentionDaysUsed?: number;
  retentionMinutesUsed?: number;
  manual?: boolean;
  note?: string;
  ranAt?: string;
}

export interface StorageSummary {
  ok: boolean;
  activeFileCount: number;
  activeBytes: number;
  activeMB: number;
  historyCount: number;
  retentionMinutes: RetentionMinutes;
  retentionDays: RetentionDays;
  retentionEnabled: boolean;
  lastActiveRetentionMinutes?: number;
  lastActiveRetentionDays?: number;
  lastCleanupAt: string | null;
  lastCleanupResult: StorageCleanupResult | null;
  nextCleanupAt?: string | null;
  cleanedJobsCount: number;
}

export interface JobsPageResponse {
  ok: boolean;
  jobs: JobRecord[];
  total: number;
  page: number;
  limit: number;
  offset?: number;
  hasMore: boolean;
  failedCount: number;
}

export interface ManyPageChannel {
  id: string;
  name: string;
  platformType: string;
  isConnected: boolean;
}

export interface ManyPageStatus {
  ok: boolean;
  connected: boolean;
  dryRun: boolean;
  channelCount: number | null;
  error?: string;
}

export interface ManyPagePrepared {
  ok: boolean;
  valid: boolean;
  filesHeld: boolean;
  summary: {
    jobId: string;
    clipId: string;
    title: string;
    caption: string;
    videoUrl: string;
    channels: ManyPageChannel[];
    postTime: string | null;
    timezone: string;
  };
}
