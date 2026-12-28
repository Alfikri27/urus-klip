import { DEFAULT_POTONG_WORKER_URL, normalizePotongWorkerUrl } from "./potong-segments";
import type {
  PotongHealth,
  PotongJob,
  PotongSplitPayload,
  PotongSplitResponse,
  PotongVideoInfoResponse,
} from "./potong-types";

export function getPotongWorkerUrl(): string {
  const env = process.env.NEXT_PUBLIC_POTONG_WORKER_URL;
  return normalizePotongWorkerUrl((env && env.trim()) || DEFAULT_POTONG_WORKER_URL);
}

export class PotongHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "PotongHttpError";
    this.status = status;
  }
}

export function isPotongNotFound(err: unknown): boolean {
  return err instanceof PotongHttpError && err.status === 404;
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; message?: string };
    return data.error || data.message || `Permintaan gagal (HTTP ${res.status})`;
  } catch {
    return `Permintaan gagal (HTTP ${res.status})`;
  }
}

export function resolvePotongAssetUrl(assetPath: string): string {
  if (!assetPath) return "";
  if (/^https?:\/\//i.test(assetPath)) return assetPath;
  const path = assetPath.startsWith("/") ? assetPath : `/${assetPath}`;
  return `${getPotongWorkerUrl()}${path}`;
}

export async function fetchPotongHealth(timeoutMs = 8000): Promise<PotongHealth> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${getPotongWorkerUrl()}/health`, { method: "GET", cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return (await res.json()) as PotongHealth;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPotongVideoInfo(url: string, segmentSeconds: number): Promise<PotongVideoInfoResponse> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/info`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: url.trim(), segmentSeconds }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  return (await res.json()) as PotongVideoInfoResponse;
}

export async function startPotongYouTubeSplit(payload: PotongSplitPayload): Promise<PotongSplitResponse> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/split`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  return (await res.json()) as PotongSplitResponse;
}

export function uploadAndSplitPotongVideo(
  file: File,
  segmentSeconds: number,
  onUploadProgress?: (percent: number) => void,
): Promise<PotongSplitResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${getPotongWorkerUrl()}/api/split-upload`, true);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Segment-Seconds", String(Math.max(5, Math.floor(segmentSeconds))));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onUploadProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as PotongSplitResponse);
        } catch {
          reject(new Error("Respons worker tidak valid saat upload video."));
        }
      } else {
        try {
          const errObj = JSON.parse(xhr.responseText) as { error?: string; message?: string };
          reject(new Error(errObj.error || errObj.message || `Upload gagal (HTTP ${xhr.status})`));
        } catch {
          reject(new Error(`Upload gagal (HTTP ${xhr.status})`));
        }
      }
    };
    xhr.onerror = () => reject(new Error("Gagal menghubungi worker potong saat mengunggah video."));
    xhr.onabort = () => reject(new Error("Unggahan video dibatalkan."));
    xhr.send(file);
  });
}

export async function fetchPotongJobs(): Promise<PotongJob[]> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/jobs`, { method: "GET", cache: "no-store" });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as { jobs?: PotongJob[] };
  return Array.isArray(data.jobs) ? data.jobs : [];
}

export async function fetchPotongJob(jobId: string): Promise<PotongJob> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}`, { method: "GET", cache: "no-store" });
  if (!res.ok) throw new PotongHttpError(await parseErrorMessage(res), res.status);
  const data = (await res.json()) as { job: PotongJob };
  return data.job;
}

export async function deletePotongJob(jobId: string): Promise<void> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
  if (!res.ok) throw new PotongHttpError(await parseErrorMessage(res), res.status);
}

export async function deleteAllPotongJobs(): Promise<void> {
  const res = await fetch(`${getPotongWorkerUrl()}/api/jobs`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
}
