import {
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_SETTINGS,
  clampMusicVolume,
  clampRange,
  formatTime,
  normalizeMusicMode,
  normalizeTitleFormat,
  normalizeTitleSize,
  parseTime,
  resolveDefaultAccentColor,
  type ResolvedClipMusic,
} from "./format";
import type {
  AppSettings,
  ClipSettings,
  Highlight,
  MusicDefaults,
  RenderClipPayload,
  SubtitleLine,
} from "./types";

export interface ClipDraft {
  selected: boolean;
  expanded: boolean;
  /** True ONLY when the user explicitly customized visual/non-music settings for this clip. */
  customized?: boolean;
  /** True ONLY when the user explicitly customized music settings for this clip. */
  musicCustomized?: boolean;
  titleEdited?: boolean;
  title: string;
  startText: string;
  endText: string;
  subtitles: SubtitleLine[];
  settings: ClipSettings;
}

function cleanColor(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const t = raw.trim();
    if (t) return t;
  }
  return fallback;
}

export function normalizeClipSettings(raw: Partial<ClipSettings> | ClipSettings): ClipSettings {
  const src = raw || {};
  const titleFormat = normalizeTitleFormat(src.titleFormat, src.showTitle !== false);
  const showTitle = titleFormat !== "none";
  return {
    ratio: src.ratio || DEFAULT_SETTINGS.ratio,
    quality: src.quality || DEFAULT_SETTINGS.quality,
    faceFocus: src.faceFocus || DEFAULT_SETTINGS.faceFocus,
    subtitleEnabled: src.subtitleEnabled ?? DEFAULT_SETTINGS.subtitleEnabled,
    subtitleStyle: src.subtitleStyle || DEFAULT_SETTINGS.subtitleStyle,
    subtitleSize: src.subtitleSize || DEFAULT_SETTINGS.subtitleSize,
    subtitlePosition: src.subtitlePosition || DEFAULT_SETTINGS.subtitlePosition,
    showTitle,
    titleFormat,
    titleSize: normalizeTitleSize(src.titleSize),
    titleBgColor: cleanColor(src.titleBgColor, "#FFFFFF"),
    titleTextColor: cleanColor(src.titleTextColor, "#111111"),
    titleAccentColor: cleanColor(src.titleAccentColor, resolveDefaultAccentColor(titleFormat)),
    customTitle: typeof src.customTitle === "string" ? src.customTitle : "",
    frameEnabled: src.frameEnabled ?? true,
    frameColor: cleanColor(src.frameColor, "#047857"),
    musicEnabled: Boolean(src.musicEnabled),
    musicMode: normalizeMusicMode(src.musicMode, DEFAULT_MUSIC_MODE),
    musicId: typeof src.musicId === "string" && src.musicId.trim() ? src.musicId.trim() : null,
    musicVolume: clampMusicVolume(src.musicVolume, DEFAULT_MUSIC_VOLUME),
  };
}

export function pickClipSettings(s: AppSettings): ClipSettings {
  return normalizeClipSettings(s);
}

export function hasVisualSettingsChanged(prev: ClipSettings, next: ClipSettings): boolean {
  const a = normalizeClipSettings(prev);
  const b = normalizeClipSettings(next);
  return (
    a.ratio !== b.ratio ||
    a.quality !== b.quality ||
    a.faceFocus !== b.faceFocus ||
    a.subtitleEnabled !== b.subtitleEnabled ||
    a.subtitleStyle !== b.subtitleStyle ||
    a.subtitleSize !== b.subtitleSize ||
    a.subtitlePosition !== b.subtitlePosition ||
    a.showTitle !== b.showTitle ||
    a.titleFormat !== b.titleFormat ||
    a.titleSize !== b.titleSize ||
    a.titleBgColor !== b.titleBgColor ||
    a.titleTextColor !== b.titleTextColor ||
    a.titleAccentColor !== b.titleAccentColor ||
    (a.customTitle || "") !== (b.customTitle || "") ||
    a.frameEnabled !== b.frameEnabled ||
    a.frameColor !== b.frameColor
  );
}

export function hasMusicSettingsChanged(prev: ClipSettings, next: ClipSettings): boolean {
  const a = normalizeClipSettings(prev);
  const b = normalizeClipSettings(next);
  return (
    a.musicEnabled !== b.musicEnabled ||
    a.musicMode !== b.musicMode ||
    a.musicId !== b.musicId ||
    a.musicVolume !== b.musicVolume
  );
}

function combineVisualAndMusic(visual: ClipSettings, music: ClipSettings): ClipSettings {
  const v = normalizeClipSettings(visual);
  const m = normalizeClipSettings(music);
  return {
    ...v,
    musicEnabled: m.musicEnabled,
    musicMode: m.musicMode,
    musicId: m.musicId,
    musicVolume: m.musicVolume,
  };
}

/**
 * Merge global renderStyle into a single clip draft while keeping visual overrides
 * (`customized`) and music overrides (`musicCustomized`) strictly independent.
 */
export function mergeGlobalRenderStyleIntoDraft(draft: ClipDraft, globalStyle: ClipSettings): ClipDraft {
  const visualSource = draft.customized ? draft.settings : globalStyle;
  const musicSource = draft.musicCustomized ? draft.settings : globalStyle;
  return {
    ...draft,
    settings: combineVisualAndMusic(visualSource, musicSource),
  };
}

export function syncGlobalRenderStyleToDrafts(
  drafts: Record<string, ClipDraft>,
  globalStyle: ClipSettings,
): Record<string, ClipDraft> {
  const next: Record<string, ClipDraft> = {};
  for (const [id, dr] of Object.entries(drafts)) {
    next[id] = mergeGlobalRenderStyleIntoDraft(dr, globalStyle);
  }
  return next;
}

export function applyGlobalRenderStyleToAllDrafts(
  drafts: Record<string, ClipDraft>,
  globalStyle: ClipSettings,
): Record<string, ClipDraft> {
  const normalized = normalizeClipSettings(globalStyle);
  const next: Record<string, ClipDraft> = {};
  for (const [id, dr] of Object.entries(drafts)) {
    next[id] = {
      ...dr,
      customized: false,
      musicCustomized: false,
      settings: { ...normalized },
    };
  }
  return next;
}

export function syncHighlightsWithDrafts(
  prevDrafts: Record<string, ClipDraft>,
  highlights: Highlight[],
  globalStyle: ClipSettings,
): Record<string, ClipDraft> {
  const normalizedGlobal = normalizeClipSettings(globalStyle);
  const next: Record<string, ClipDraft> = {};
  for (const h of highlights) {
    const existing = prevDrafts[h.id];
    if (existing) {
      next[h.id] = mergeGlobalRenderStyleIntoDraft(existing, normalizedGlobal);
    } else {
      next[h.id] = {
        selected: true,
        expanded: false,
        customized: false,
        musicCustomized: false,
        titleEdited: false,
        title: h.title || "",
        startText: formatTime(h.startSec),
        endText: formatTime(h.endSec),
        subtitles: (h.subtitles || []).map((s) => ({ ...s })),
        settings: { ...normalizedGlobal },
      };
    }
  }
  return next;
}

/**
 * Compute the settings displayed in the per-clip Edit Klip panel.
 * Visual fields mirror globalStyle unless `draft.customized` is true;
 * music fields mirror resolved auto/global music unless `draft.musicCustomized` is true.
 */
export function resolveDisplayedClipSettings(
  draft: ClipDraft,
  globalStyle: ClipSettings,
  musicDefaults: MusicDefaults,
  resolvedMusic: ResolvedClipMusic,
): ClipSettings {
  const visual = normalizeClipSettings(draft.customized ? draft.settings : globalStyle);
  if (draft.musicCustomized) {
    return combineVisualAndMusic(visual, draft.settings);
  }
  return {
    ...visual,
    musicEnabled: Boolean(musicDefaults.musicEnabled),
    musicMode: normalizeMusicMode(musicDefaults.musicMode, DEFAULT_MUSIC_MODE),
    musicId: resolvedMusic.musicId ?? draft.settings.musicId ?? null,
    musicVolume: resolvedMusic.musicId
      ? clampMusicVolume(resolvedMusic.musicVolume, DEFAULT_MUSIC_VOLUME)
      : clampMusicVolume(draft.settings.musicVolume, DEFAULT_MUSIC_VOLUME),
  };
}

/**
 * Apply an edit from per-clip Edit Klip without conflating visual and music overrides:
 * - Editing only music sets `musicCustomized: true` and leaves `customized` untouched.
 * - Editing only visual sets `customized: true` and leaves `musicCustomized` and stored music untouched.
 */
export function applyClipEditChange(
  draft: ClipDraft,
  displayedBefore: ClipSettings,
  nextEdited: ClipSettings,
): ClipDraft {
  const visualChanged = hasVisualSettingsChanged(displayedBefore, nextEdited);
  const musicChanged = hasMusicSettingsChanged(displayedBefore, nextEdited);
  if (!visualChanged && !musicChanged) return draft;

  const nextVisual = visualChanged ? nextEdited : draft.settings;
  const nextMusic = musicChanged ? nextEdited : draft.settings;
  return {
    ...draft,
    customized: visualChanged ? true : Boolean(draft.customized),
    musicCustomized: musicChanged ? true : Boolean(draft.musicCustomized),
    settings: combineVisualAndMusic(nextVisual, nextMusic),
  };
}

export function buildRenderClipPayload(params: {
  highlight: Highlight;
  draft: ClipDraft;
  globalStyle: ClipSettings;
  musicDefaults: MusicDefaults;
  maxDurationSec?: number;
}): RenderClipPayload {
  const { highlight: h, draft: d, globalStyle, musicDefaults, maxDurationSec } = params;
  const effective = mergeGlobalRenderStyleIntoDraft(d, globalStyle).settings;
  const s = parseTime(d.startText);
  const e = parseTime(d.endText);
  const range = clampRange(s ?? h.startSec, e ?? h.endSec, maxDurationSec);

  const titleFormat = effective.titleFormat;
  const showTitle = titleFormat !== "none";
  const effectiveCustomTitle = (effective.customTitle || "").trim();
  const isMusicOverride = Boolean(d.musicCustomized);

  return {
    id: h.id,
    niche: h.niche || "umum",
    startSec: range.startSec,
    endSec: range.endSec,
    title: d.title.trim() || h.title,
    customTitle: effectiveCustomTitle || undefined,
    isCustomTitle: Boolean(d.titleEdited || effectiveCustomTitle),
    customSubtitles: d.subtitles,
    ratio: effective.ratio,
    quality: effective.quality,
    faceFocus: effective.faceFocus,
    subtitleEnabled: effective.subtitleEnabled,
    subtitleStyle: effective.subtitleStyle,
    subtitleSize: effective.subtitleSize,
    subtitlePosition: effective.subtitlePosition,
    titleFormat,
    titleSize: effective.titleSize,
    showTitle,
    showTitleOverlay: showTitle,
    titleBgColor: effective.titleBgColor,
    titleTextColor: effective.titleTextColor,
    titleAccentColor: effective.titleAccentColor,
    frameEnabled: effective.frameEnabled,
    frameColor: effective.frameColor,
    musicOverride: isMusicOverride,
    musicMode: normalizeMusicMode(musicDefaults.musicMode, DEFAULT_MUSIC_MODE),
    ...(isMusicOverride
      ? {
          musicEnabled: Boolean(effective.musicEnabled),
          musicId: effective.musicId || null,
          musicVolume: clampMusicVolume(effective.musicVolume, DEFAULT_MUSIC_VOLUME),
        }
      : {
          musicEnabled: Boolean(musicDefaults.musicEnabled),
          musicId: undefined,
          musicVolume: undefined,
        }),
  };
}
