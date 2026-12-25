/**
 * Shared background music defaults, niche migration, validation, and resolution helpers
 * for Urus Klip worker (worker/server.mjs).
 */

export const MUSIC_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const NICHE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const DEFAULT_MUSIC_VOLUME = 18;
export const DEFAULT_MUSIC_MODE = "auto_niche";
export const VALID_MUSIC_MODES = new Set(["auto_niche", "manual"]);

export const BUILT_IN_MUSIC_NICHES = Object.freeze([
  Object.freeze({ id: "umum", label: "Umum / Default", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "horor", label: "Horor / Misteri", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "edukasi", label: "Edukasi", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "cinta", label: "Cinta / Romansa", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "bisnis", label: "Bisnis / Cuan", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "kesehatan", label: "Kesehatan", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "motivasi", label: "Motivasi", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "komedi", label: "Komedi / Santai", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "berita", label: "Berita / Kasus", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
  Object.freeze({ id: "drama", label: "Drama / Cerita", musicId: null, volume: DEFAULT_MUSIC_VOLUME }),
]);

export const BUILT_IN_NICHE_IDS = new Set(BUILT_IN_MUSIC_NICHES.map((n) => n.id));
const BUILT_IN_LABELS = new Map(BUILT_IN_MUSIC_NICHES.map((n) => [n.id, n.label]));

export function parseOptionalBool(val) {
  if (val === undefined || val === null || val === "") return undefined;
  if (typeof val === "boolean") return val;
  const s = String(val).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return undefined;
}

export function clampMusicVolume(val, fallback = DEFAULT_MUSIC_VOLUME) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function validateMusicId(id) {
  if (typeof id !== "string" || !MUSIC_ID_RE.test(id)) return null;
  return id;
}

export function slugifyNicheId(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 32);
  if (!cleaned || !NICHE_ID_RE.test(cleaned)) return null;
  return cleaned;
}

export function normalizeMusicMode(raw, fallback = DEFAULT_MUSIC_MODE) {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return VALID_MUSIC_MODES.has(s) ? s : fallback;
}

export function cloneBuiltInNiches() {
  return BUILT_IN_MUSIC_NICHES.map((n) => ({
    id: n.id,
    label: n.label,
    musicId: null,
    volume: DEFAULT_MUSIC_VOLUME,
  }));
}

export function normalizeMusicNiches(rawNiches, options = {}) {
  const { validMusicIds = null, strictMusicIds = false } = options || {};
  if (!Array.isArray(rawNiches)) {
    return cloneBuiltInNiches();
  }

  const out = [];
  const seen = new Set();

  for (const item of rawNiches) {
    if (!item || typeof item !== "object") continue;
    const id = slugifyNicheId(item.id || item.label);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawLabel = String(item.label || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    const label = rawLabel || BUILT_IN_LABELS.get(id) || id;

    let musicId = null;
    if (item.musicId !== null && item.musicId !== undefined && item.musicId !== "") {
      const valid = validateMusicId(String(item.musicId));
      if (!valid) {
        if (strictMusicIds) throw new Error(`ID musik pada niche "${label}" tidak valid.`);
      } else if (validMusicIds && !validMusicIds.has(valid)) {
        if (strictMusicIds) throw new Error(`Musik untuk niche "${label}" tidak ditemukan.`);
      } else {
        musicId = valid;
      }
    }

    out.push({
      id,
      label,
      musicId,
      volume: clampMusicVolume(item.volume, DEFAULT_MUSIC_VOLUME),
    });
  }

  // Ensure built-in "umum" niche is ALWAYS present (never removable)
  if (!seen.has("umum")) {
    out.unshift({
      id: "umum",
      label: "Umum / Default",
      musicId: null,
      volume: DEFAULT_MUSIC_VOLUME,
    });
  }

  return out;
}

/**
 * Migrate legacy or partial music-defaults.json into the full auto_niche schema
 * without erasing any previously stored musicId / musicEnabled / musicVolume.
 */
export function migrateMusicDefaults(raw, options = {}) {
  const base = {
    musicEnabled: false,
    musicMode: DEFAULT_MUSIC_MODE,
    musicId: null,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    niches: cloneBuiltInNiches(),
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }

  const rawId =
    raw.musicId === null || raw.musicId === undefined || raw.musicId === ""
      ? null
      : validateMusicId(String(raw.musicId));

  return {
    musicEnabled: Boolean(raw.musicEnabled),
    musicMode: normalizeMusicMode(raw.musicMode, DEFAULT_MUSIC_MODE),
    musicId: rawId,
    musicVolume: clampMusicVolume(raw.musicVolume, DEFAULT_MUSIC_VOLUME),
    niches: normalizeMusicNiches(raw.niches, options),
  };
}

/**
 * Resolve effective background music ID and volume for a single clip.
 * Priority:
 * 1. If musicEnabled is false -> disabled.
 * 2. Per-clip manual override (`clip.musicOverride === true`, or `clip.musicOverride === undefined && clip.musicId !== undefined`) -> clip.musicId + clip.musicVolume.
 * 3. `musicMode === "manual"` -> base musicId + base musicVolume.
 * 4. `musicMode === "auto_niche"` -> detected niche's musicId+volume -> fallback niche `umum` -> fallback base `musicId`+`musicVolume`.
 */
export function resolveMusicSelectionForClip({ clip = {}, requestMusic = {}, defaults = null, musicItems = [] }) {
  const def = migrateMusicDefaults(defaults);
  const itemsById = new Map();
  for (const item of Array.isArray(musicItems) ? musicItems : []) {
    if (item && typeof item.id === "string") {
      itemsById.set(item.id, item);
    }
  }
  const hasTrack = (id) => Boolean(id && itemsById.has(id));

  const rawEnabled =
    clip && clip.musicEnabled !== undefined
      ? clip.musicEnabled
      : requestMusic && requestMusic.musicEnabled !== undefined
        ? requestMusic.musicEnabled
        : def.musicEnabled;
  const parsedEnabled = parseOptionalBool(rawEnabled);
  const effectiveEnabled = parsedEnabled !== undefined ? parsedEnabled : Boolean(rawEnabled);

  const effectiveMode = normalizeMusicMode(
    clip && clip.musicMode !== undefined
      ? clip.musicMode
      : requestMusic && requestMusic.musicMode !== undefined
        ? requestMusic.musicMode
        : def.musicMode,
    DEFAULT_MUSIC_MODE
  );

  const effectiveNiches =
    requestMusic && requestMusic.niches !== undefined
      ? normalizeMusicNiches(requestMusic.niches)
      : def.niches;

  const rawBaseId =
    requestMusic && requestMusic.musicId !== undefined ? requestMusic.musicId : def.musicId;
  const baseMusicId =
    rawBaseId === null || rawBaseId === undefined || rawBaseId === ""
      ? null
      : validateMusicId(String(rawBaseId));
  const baseMusicVolume = clampMusicVolume(
    requestMusic && requestMusic.musicVolume !== undefined
      ? requestMusic.musicVolume
      : def.musicVolume,
    DEFAULT_MUSIC_VOLUME
  );

  const clipNiche = slugifyNicheId(clip && clip.niche) || "umum";

  if (!effectiveEnabled) {
    return {
      musicEnabled: false,
      musicMode: effectiveMode,
      musicId: null,
      musicVolume: baseMusicVolume,
      niche: clipNiche,
      source: "none",
    };
  }

  // Per-clip manual override
  const isManualOverride =
    clip &&
    (clip.musicOverride === true ||
      (clip.musicOverride === undefined && clip.musicId !== undefined));

  if (isManualOverride) {
    const rawOverrideId = clip.musicId;
    const overrideId =
      rawOverrideId === null || rawOverrideId === undefined || rawOverrideId === ""
        ? null
        : validateMusicId(String(rawOverrideId));
    const overrideVol = clampMusicVolume(
      clip.musicVolume !== undefined ? clip.musicVolume : baseMusicVolume,
      baseMusicVolume
    );
    if (hasTrack(overrideId)) {
      return {
        musicEnabled: true,
        musicMode: effectiveMode,
        musicId: overrideId,
        musicVolume: overrideVol,
        niche: clipNiche,
        source: "manual_override",
      };
    }
    return {
      musicEnabled: false,
      musicMode: effectiveMode,
      musicId: null,
      musicVolume: overrideVol,
      niche: clipNiche,
      source: "none",
    };
  }

  // Manual global mode
  if (effectiveMode === "manual") {
    const vol = clampMusicVolume(
      clip && clip.musicVolume !== undefined ? clip.musicVolume : baseMusicVolume,
      baseMusicVolume
    );
    if (hasTrack(baseMusicId)) {
      return {
        musicEnabled: true,
        musicMode: "manual",
        musicId: baseMusicId,
        musicVolume: vol,
        niche: clipNiche,
        source: "manual",
      };
    }
    return {
      musicEnabled: false,
      musicMode: "manual",
      musicId: null,
      musicVolume: vol,
      niche: clipNiche,
      source: "none",
    };
  }

  // Auto per Niche mode
  const nicheEntry = effectiveNiches.find((n) => n.id === clipNiche);
  if (nicheEntry && hasTrack(nicheEntry.musicId)) {
    return {
      musicEnabled: true,
      musicMode: "auto_niche",
      musicId: nicheEntry.musicId,
      musicVolume: clampMusicVolume(nicheEntry.volume, baseMusicVolume),
      niche: clipNiche,
      source: "niche",
    };
  }

  // Fallback 1: niche "umum"
  const umumEntry = effectiveNiches.find((n) => n.id === "umum");
  if (umumEntry && hasTrack(umumEntry.musicId)) {
    return {
      musicEnabled: true,
      musicMode: "auto_niche",
      musicId: umumEntry.musicId,
      musicVolume: clampMusicVolume(umumEntry.volume, baseMusicVolume),
      niche: clipNiche,
      source: "umum_fallback",
    };
  }

  // Fallback 2: global fallback/default musicId
  if (hasTrack(baseMusicId)) {
    return {
      musicEnabled: true,
      musicMode: "auto_niche",
      musicId: baseMusicId,
      musicVolume: baseMusicVolume,
      niche: clipNiche,
      source: "default_fallback",
    };
  }

  return {
    musicEnabled: false,
    musicMode: "auto_niche",
    musicId: null,
    musicVolume: baseMusicVolume,
    niche: clipNiche,
    source: "none",
  };
}
