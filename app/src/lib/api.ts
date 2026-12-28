import type {
  AiSettingsStatus,
  CookiesStatus,
  JobRecord,
  JobsPageResponse,
  ManyPageChannel,
  ManyPagePrepared,
  ManyPageStatus,
  MusicDefaults,
  MusicItem,
  MusicLibraryResponse,
  RenderClipPayload,
  RetentionMinutes,
  SourceTab,
  StorageCleanupResult,
  StorageSummary,
} from "./types";
import type { ChatAction } from "./chat";

export const DEFAULT_WORKER_URL = "https://klip-api.sabaksentral.com";

export function getWorkerUrl(): string {
  const env = process.env.NEXT_PUBLIC_WORKER_URL;
  const base = (env && env.trim()) || DEFAULT_WORKER_URL;
  return base.replace(/\/+$/, "");
}

async function parseJson<T>(res: Response): Promise<T> {
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const obj = (data || {}) as { ok?: boolean; error?: string };
  if (!res.ok || obj.ok === false) {
    throw new Error(obj.error || `Permintaan gagal (HTTP ${res.status}).`);
  }
  return data as T;
}

export async function fetchHealth(): Promise<{
  ok: boolean;
  cookiesConfigured?: boolean;
  aiEnabled?: boolean;
  hasGeminiKey?: boolean;
  aiModel?: string;
  aiProvider?: string;
}> {
  const res = await fetch(`${getWorkerUrl()}/health`, { cache: "no-store" });
  return parseJson(res);
}

export async function fetchAiSettings(): Promise<AiSettingsStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/settings`, { cache: "no-store" });
  return parseJson<AiSettingsStatus>(res);
}

export interface SaveAiSettingsPayload {
  geminiApiKey?: string;
  aiModel?: string;
  aiEnabled?: boolean;
  deleteKey?: boolean;
}

export async function saveAiSettings(payload: SaveAiSettingsPayload): Promise<AiSettingsStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson<AiSettingsStatus>(res);
}

export async function deleteAiKey(): Promise<AiSettingsStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/ai-key`, { method: "DELETE" });
  return parseJson<AiSettingsStatus>(res);
}

export async function fetchCookiesStatus(): Promise<CookiesStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/cookies/status`, { cache: "no-store" });
  return parseJson(res);
}

export async function saveCookies(content: string): Promise<CookiesStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/cookies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  return parseJson(res);
}

export async function deleteCookies(): Promise<CookiesStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/cookies`, { method: "DELETE" });
  return parseJson(res);
}

export interface AnalyzeUrlParams {
  sourceType: Exclude<SourceTab, "upload">;
  url: string;
  downloadQuality: string;
  focusTopics: string;
  targetDuration: number;
  maxHighlights: number;
  language: string;
  aiEnabled?: boolean;
}

export async function analyzeUrl(p: AnalyzeUrlParams): Promise<{ jobId: string; job: JobRecord }> {
  const res = await fetch(`${getWorkerUrl()}/api/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(p),
  });
  return parseJson(res);
}

export function analyzeUpload(
  file: File,
  fields: { focusTopics: string; targetDuration: number; maxHighlights: number; language: string; aiEnabled?: boolean },
  onProgress?: (percent: number) => void,
): Promise<{ jobId: string; job: JobRecord }> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    fd.append("focusTopics", fields.focusTopics);
    fd.append("targetDuration", String(fields.targetDuration));
    fd.append("maxHighlights", String(fields.maxHighlights));
    fd.append("language", fields.language);
    if (fields.aiEnabled !== undefined) {
      fd.append("aiEnabled", fields.aiEnabled ? "true" : "false");
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${getWorkerUrl()}/api/analyze`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText) as { ok?: boolean; error?: string; jobId: string; job: JobRecord };
        if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
        else reject(new Error(data.error || `Upload gagal (HTTP ${xhr.status}).`));
      } catch {
        reject(new Error(`Upload gagal (HTTP ${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload gagal: tidak bisa terhubung ke worker."));
    xhr.send(fd);
  });
}

export async function renderClips(
  jobId: string,
  clips: RenderClipPayload[],
  deleteSourceAfter: boolean,
  musicDefaults?: MusicDefaults,
): Promise<{ jobId: string; job: JobRecord }> {
  const res = await fetch(`${getWorkerUrl()}/api/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobId,
      clips,
      deleteSourceAfter,
      ...(musicDefaults
        ? {
            musicEnabled: musicDefaults.musicEnabled,
            musicMode: musicDefaults.musicMode,
            musicId: musicDefaults.musicId,
            musicVolume: musicDefaults.musicVolume,
            niches: musicDefaults.niches,
          }
        : {}),
    }),
  });
  return parseJson(res);
}

export async function listJobs(): Promise<JobRecord[]> {
  const res = await fetch(`${getWorkerUrl()}/api/jobs`, { cache: "no-store" });
  const data = await parseJson<{ ok: boolean; jobs: JobRecord[] }>(res);
  return data.jobs || [];
}

export async function listJobsPage(page = 1, limit = 20): Promise<JobsPageResponse> {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 20));
  const res = await fetch(`${getWorkerUrl()}/api/jobs?limit=${safeLimit}&page=${safePage}`, { cache: "no-store" });
  const data = await parseJson<Partial<JobsPageResponse> & { ok: boolean; jobs?: JobRecord[] }>(res);
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  const total = typeof data.total === "number" ? data.total : jobs.length;
  const failedCount =
    typeof data.failedCount === "number"
      ? data.failedCount
      : jobs.filter((j) => j.status === "error").length;
  const hasMore = typeof data.hasMore === "boolean" ? data.hasMore : safePage * safeLimit < total;
  return {
    ok: true,
    jobs,
    total,
    page: typeof data.page === "number" ? data.page : safePage,
    limit: typeof data.limit === "number" ? data.limit : safeLimit,
    offset: typeof data.offset === "number" ? data.offset : (safePage - 1) * safeLimit,
    hasMore,
    failedCount,
  };
}

export async function fetchStorageSummary(): Promise<StorageSummary> {
  const res = await fetch(`${getWorkerUrl()}/api/storage`, { cache: "no-store" });
  return parseJson<StorageSummary>(res);
}

export async function updateStorageRetention(retentionMinutes: RetentionMinutes): Promise<StorageSummary> {
  const res = await fetch(`${getWorkerUrl()}/api/storage/retention`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retentionMinutes }),
  });
  return parseJson<StorageSummary>(res);
}

export async function runStorageCleanup(): Promise<StorageCleanupResult & { summary?: StorageSummary }> {
  const res = await fetch(`${getWorkerUrl()}/api/storage/cleanup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return parseJson<StorageCleanupResult & { summary?: StorageSummary }>(res);
}

export async function getJob(jobId: string): Promise<JobRecord> {
  const res = await fetch(`${getWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
  const data = await parseJson<{ ok: boolean; job: JobRecord }>(res);
  return data.job;
}

/** Beri tahu worker bahwa pengguna mengklik unduh (membatalkan timer hapus otomatis). */
export async function sendDownloadIntent(
  jobId: string
): Promise<{ gone: boolean; state?: JobRecord["downloadState"]; deadlineAt?: string | null; serverTime?: string }> {
  try {
    const res = await fetch(`${getWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}/download-intent`, { method: "POST" });
    if (res.status === 404 || res.status === 410) return { gone: true };
    const data = (await res.json()) as {
      ok?: boolean;
      downloadState?: JobRecord["downloadState"];
      downloadDeadlineAt?: string | null;
      serverTime?: string;
    };
    return { gone: false, state: data.downloadState, deadlineAt: data.downloadDeadlineAt, serverTime: data.serverTime };
  } catch {
    return { gone: false };
  }
}

export async function deleteJob(jobId: string): Promise<void> {
  const res = await fetch(`${getWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
  await parseJson(res);
}

export interface BulkDeleteJobsPayload {
  ids?: string[];
  status?: "error" | "all";
}

export interface BulkDeleteJobsResult {
  ok: boolean;
  deletedIds: string[];
  skippedActiveIds: string[];
  remainingCount: number;
}

export async function bulkDeleteJobs(payload: BulkDeleteJobsPayload): Promise<BulkDeleteJobsResult> {
  const res = await fetch(`${getWorkerUrl()}/api/jobs/bulk-delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson<BulkDeleteJobsResult>(res);
}

export function zipUrlFor(jobId: string): string {
  return `${getWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}/zip`;
}

export async function fetchMusicLibrary(): Promise<MusicLibraryResponse> {
  const res = await fetch(`${getWorkerUrl()}/api/music`, { cache: "no-store" });
  return parseJson<MusicLibraryResponse>(res);
}

export function musicAudioUrl(id: string): string {
  return `${getWorkerUrl()}/api/music/${encodeURIComponent(id)}/audio`;
}

export async function uploadMusicFile(
  file: File,
  name?: string,
): Promise<{ ok: boolean; item: MusicItem; items: MusicItem[]; defaults: MusicDefaults }> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  if (name && name.trim()) fd.append("name", name.trim());
  const res = await fetch(`${getWorkerUrl()}/api/music/upload`, {
    method: "POST",
    body: fd,
  });
  return parseJson(res);
}

export async function importMusicUrl(
  url: string,
  name?: string,
): Promise<{ ok: boolean; item: MusicItem; items: MusicItem[]; defaults: MusicDefaults }> {
  const res = await fetch(`${getWorkerUrl()}/api/music/import-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, ...(name && name.trim() ? { name: name.trim() } : {}) }),
  });
  return parseJson(res);
}

export async function saveMusicDefaults(
  payload: MusicDefaults,
): Promise<{ ok: boolean; defaults: MusicDefaults }> {
  const res = await fetch(`${getWorkerUrl()}/api/music/defaults`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function deleteMusicItem(
  id: string,
): Promise<{ ok: boolean; deleted: string; items: MusicItem[]; defaults: MusicDefaults }> {
  const res = await fetch(`${getWorkerUrl()}/api/music/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  return parseJson(res);
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${getWorkerUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJson<T>(res);
}

export async function fetchClipCaption(p: {
  jobId: string;
  clipId: string;
  source?: "potong";
  filename?: string;
}): Promise<{ caption: string; streamingLink: string | null; required: boolean }> {
  return postJson("/api/clip-caption", p);
}

export async function ensureStreamingLink(p: { jobId: string; source?: "potong" }): Promise<{
  streamingLink: string | null;
  required: boolean;
  streamingStatus?: string;
}> {
  return postJson("/api/streaming/ensure", p);
}

export async function fetchGeminiUsage(): Promise<import("./gemini-cost").GeminiUsage> {
  const res = await fetch(`${getWorkerUrl()}/api/gemini-usage`, { cache: "no-store" });
  return parseJson(res);
}

export async function saveGeminiBilling(status: import("./gemini-cost").GeminiBillingStatus): Promise<import("./gemini-cost").GeminiUsage> {
  return ownerCall("gemini-billing", "POST", { status, confirmed: true });
}

async function ownerCall<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/owner/${path}`, {
    method,
    credentials: "include",
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== "session") {
    if (typeof window !== "undefined") window.location.reload();
  }
  if (!res.ok || !data || data.ok === false) {
    throw new Error(data?.error || `Permintaan gagal (HTTP ${res.status}).`);
  }
  return data as T;
}

export function fetchOwnerSession(): Promise<{ loggedIn: boolean; configured: boolean }> {
  return ownerCall("session");
}

export async function logoutOwner(): Promise<void> {
  await ownerCall("session", "DELETE");
}

export function fetchAutomationStatus(): Promise<{
  rules: Array<{
    id: string;
    name: string;
    source: string;
    channelId: string;
    channelName: string;
    times: string[];
    clipsPerVideo: number;
    focusTopics: string;
    targetDuration?: number;
    enabled: boolean;
  }>;
}> {
  return ownerCall("automation/status");
}

export function fetchAutomationChannels(): Promise<{ channels: ManyPageChannel[] }> {
  return ownerCall("automation/channels");
}

export function saveAutomationRule(body: Record<string, unknown>): Promise<unknown> {
  return ownerCall("automation/rules", "POST", { ...body, confirmed: true });
}

export function setAutomationEnabled(id: string, enabled: boolean): Promise<unknown> {
  return ownerCall(`automation/rules/${id}/enabled`, "POST", { enabled, confirmed: true });
}

export function sendChat(
  message: string,
  history: { role: "user" | "assistant"; text: string }[],
  state: unknown,
): Promise<{ reply: string; actions: ChatAction[] }> {
  return postJson("/api/chat", { message, history: history.slice(-8), state });
}

export async function fetchManyPageStatus(): Promise<ManyPageStatus> {
  const res = await fetch(`${getWorkerUrl()}/api/manypage/status`, { cache: "no-store" });
  return parseJson<ManyPageStatus>(res);
}

export async function fetchManyPageChannels(): Promise<{ channels: ManyPageChannel[] }> {
  const res = await fetch(`${getWorkerUrl()}/api/manypage/channels`, { cache: "no-store" });
  return parseJson(res);
}

export function prepareManyPage(p: {
  jobId: string;
  clipId: string;
  caption: string;
  channelIds: string[];
  postTime?: string;
  source?: "potong";
  filename?: string;
  title?: string;
}): Promise<ManyPagePrepared> {
  return postJson("/api/manypage/prepare", p);
}

/** Panggil hanya dari onConfirm ConfirmModal. */
export function createManyPageDraft(p: { jobId: string; clipId: string; caption: string; source?: "potong"; filename?: string; title?: string }): Promise<{ draftId: string }> {
  return postJson("/api/manypage/draft", { ...p, confirmed: true });
}

/** Panggil hanya dari onConfirm ConfirmModal. */
export function scheduleManyPage(p: { draftId: string; channelIds: string[]; postTime: string }): Promise<{ scheduled: boolean; jobId: string; clipId: string; fileRemoved: boolean; jobExpired: boolean }> {
  return postJson("/api/manypage/schedule", { ...p, timezone: "Asia/Jakarta", confirmed: true });
}
