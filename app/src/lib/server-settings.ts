/**
 * Pengaturan default bersama web dan bot Telegram (disimpan di worker).
 * localStorage tetap dipakai sebagai cadangan; nilai server menang bila sudah pernah disimpan.
 */
import type { AppSettings } from "./types";

export const CLIP_SETTINGS_URL = "/api/owner/automation/clip-settings";

/** [kunci di server, kunci di web] */
const PAIRS: [string, keyof AppSettings][] = [
  ["jumlahKlip", "maxHighlights"],
  ["durasiTarget", "targetDuration"],
  ["rasio", "ratio"],
  ["kualitas", "quality"],
  ["fokusWajah", "faceFocus"],
  ["subtitle", "subtitleEnabled"],
  ["gayaSubtitle", "subtitleStyle"],
  ["ukuranSubtitle", "subtitleSize"],
  ["posisiSubtitle", "subtitlePosition"],
  ["formatJudul", "titleFormat"],
  ["ukuranJudul", "titleSize"],
  ["bingkai", "frameEnabled"],
  ["musik", "musicEnabled"],
  ["bahasa", "language"],
  ["warnaLatarJudul", "titleBgColor"],
  ["warnaTeksJudul", "titleTextColor"],
  ["warnaAksenJudul", "titleAccentColor"],
  ["warnaBingkai", "frameColor"],
];

export function toShared(settings: AppSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [server, web] of PAIRS) out[server] = settings[web];
  // Nilai web di luar rentang server dirapikan agar penyimpanan tidak ditolak.
  out.jumlahKlip = Math.min(15, Math.max(1, Math.round(settings.maxHighlights || 6)));
  out.durasiTarget = Math.min(300, Math.max(15, Math.round(settings.targetDuration || 60)));
  if (!["auto", "id", "en"].includes(settings.language)) delete out.bahasa;
  return out;
}

export function fromShared(shared: Record<string, unknown>, base: AppSettings): Partial<AppSettings> {
  const out: Record<string, unknown> = { ...base };
  for (const [server, web] of PAIRS) {
    if (shared[server] !== undefined) out[web] = shared[server];
  }
  if (typeof shared.kualitas === "string") out.downloadQuality = shared.kualitas;
  out.showTitle = out.titleFormat !== "none";
  return out as Partial<AppSettings>;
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

export async function saveSharedSettings(settings: AppSettings, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(CLIP_SETTINGS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, settings: toShared(settings) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
