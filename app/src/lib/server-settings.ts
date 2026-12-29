/**
 * Pengaturan default bersama web dan bot Telegram (disimpan di worker).
 * localStorage tetap dipakai sebagai cadangan; nilai server menang bila sudah pernah disimpan.
 * Perubahan di form web dikirim otomatis (hanya kunci yang berubah), jadi yang terakhir diubah yang berlaku.
 */
import { rangeOf } from "./clip-options";
import type { AppSettings } from "./types";

export const CLIP_SETTINGS_URL = "/api/owner/automation/clip-settings";

/** [kunci di server, kunci di web] */
const PAIRS: [string, keyof AppSettings][] = [
  ["jumlahKlip", "maxHighlights"],
  ["durasiTarget", "targetDuration"],
  ["kualitasUnduh", "downloadQuality"],
  ["rasio", "ratio"],
  ["kualitas", "quality"],
  ["fokusWajah", "faceFocus"],
  ["subtitle", "subtitleEnabled"],
  ["gayaSubtitle", "subtitleStyle"],
  ["ukuranSubtitle", "subtitleSize"],
  ["posisiSubtitle", "subtitlePosition"],
  ["formatJudul", "titleFormat"],
  ["teksJudul", "customTitle"],
  ["ukuranJudul", "titleSize"],
  ["bingkai", "frameEnabled"],
  ["musik", "musicEnabled"],
  ["modeMusik", "musicMode"],
  ["lagu", "musicId"],
  ["volumeMusik", "musicVolume"],
  ["bahasa", "language"],
  ["warnaLatarJudul", "titleBgColor"],
  ["warnaTeksJudul", "titleTextColor"],
  ["warnaAksenJudul", "titleAccentColor"],
  ["warnaBingkai", "frameColor"],
];

const clamp = (key: string, value: number, fallback: number) => {
  const { min, max } = rangeOf(key);
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : fallback)));
};

export function toShared(settings: AppSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [server, web] of PAIRS) out[server] = settings[web];
  // Nilai web di luar rentang server dirapikan agar penyimpanan tidak ditolak.
  out.jumlahKlip = clamp("jumlahKlip", settings.maxHighlights || 6, 6);
  out.durasiTarget = clamp("durasiTarget", settings.targetDuration || 60, 60);
  out.volumeMusik = clamp("volumeMusik", settings.musicVolume, 18);
  out.lagu = settings.musicId || "";
  out.teksJudul = settings.customTitle || "";
  if (!["auto", "id", "en"].includes(settings.language)) delete out.bahasa;
  return out;
}

export function fromShared(shared: Record<string, unknown>, base: AppSettings): Partial<AppSettings> {
  const out: Record<string, unknown> = { ...base };
  for (const [server, web] of PAIRS) {
    if (shared[server] !== undefined) out[web] = shared[server];
  }
  if (out.musicId === "") out.musicId = null;
  out.showTitle = out.titleFormat !== "none";
  return out as Partial<AppSettings>;
}

/** Kunci yang nilainya berbeda dari sebelumnya. */
export function changedKeys(prev: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => prev[key] !== value));
}

/** null = belum pernah disimpan di server atau server tidak terjangkau (pakai pengaturan lokal). */
export async function fetchSharedSettings(fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchImpl(CLIP_SETTINGS_URL, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.updatedAt && data.settings ? data.settings : null;
  } catch {
    return null;
  }
}

export async function saveSharedPatch(patch: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!Object.keys(patch).length) return true;
  try {
    const res = await fetchImpl(CLIP_SETTINGS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, settings: patch }),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export const saveSharedSettings = (settings: AppSettings, fetchImpl: typeof fetch = fetch): Promise<boolean> =>
  saveSharedPatch(toShared(settings), fetchImpl);
