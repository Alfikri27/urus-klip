"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Frame,
  Link2,
  Loader2,
  Music2,
  Pipette,
  Play,
  Plus,
  RotateCcw,
  Save,
  Square,
  Tag,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { musicAudioUrl } from "@/lib/api";
import {
  BUILT_IN_NICHE_IDS,
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  clampMusicVolume,
  cloneBuiltInNiches,
  formatTime,
  getNicheLabel,
  normalizeMusicMode,
  normalizeTitleSize,
  parseTitleEmphasis,
  slugifyNicheId,
  switchTitleFormat,
  type ResolvedClipMusic,
} from "@/lib/format";
import type {
  ClipSettings,
  FaceFocus,
  MusicDefaults,
  MusicItem,
  MusicMode,
  MusicNicheConfig,
  Quality,
  Ratio,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
  TitleFormat,
  TitleSize,
} from "@/lib/types";

const labelCls =
  "mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]";
const inputCls =
  "w-full rounded-xl border border-[#EADAC9] bg-white px-3 py-2 text-sm text-[#3E2723] outline-none transition focus:border-[#A66E43] focus:ring-2 focus:ring-[#C69763]/30 dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4]";

type RenderTab = "judul" | "bingkai" | "subtitle" | "musik" | "video";

const RENDER_TABS: { id: RenderTab; label: string }[] = [
  { id: "judul", label: "Judul" },
  { id: "bingkai", label: "Bingkai" },
  { id: "subtitle", label: "Subtitle" },
  { id: "musik", label: "Musik" },
  { id: "video", label: "Video" },
];

export const RATIO_OPTS: { value: Ratio; label: string }[] = [
  { value: "9:16", label: "9:16" },
  { value: "16:9", label: "16:9" },
  { value: "1:1", label: "1:1" },
  { value: "4:5", label: "4:5" },
];

export const QUALITY_OPTS: { value: Quality; label: string }[] = [
  { value: "480p", label: "480p" },
  { value: "720p", label: "720p" },
  { value: "1080p", label: "1080p" },
];

export const FOCUS_OPTS: { value: FaceFocus; label: string }[] = [
  { value: "auto", label: "Fokus Wajah" },
  { value: "center", label: "Tengah" },
  { value: "blur_bg", label: "Latar Blur" },
];

export const STYLE_OPTS: { value: SubtitleStyle; label: string }[] = [
  { value: "hijau", label: "Hijau Sorot" },
  { value: "kasual", label: "Kuning Sorot" },
  { value: "tegas", label: "Putih Bold" },
  { value: "minimal", label: "Kotak Gelap" },
];

const SUBTITLE_STYLE_META: Record<SubtitleStyle, { swatchBg: string; swatchText: string; sample: string }> = {
  hijau: { swatchBg: "bg-[#1c1917]", swatchText: "text-[#22FF55]", sample: "Aa" },
  kasual: { swatchBg: "bg-[#1c1917]", swatchText: "text-[#FFD600]", sample: "Aa" },
  tegas: { swatchBg: "bg-[#1c1917]", swatchText: "text-white", sample: "Aa" },
  minimal: { swatchBg: "bg-black/80", swatchText: "text-white", sample: "Aa" },
};

export const SIZE_OPTS: { value: SubtitleSize; label: string }[] = [
  { value: "sm", label: "Kecil" },
  { value: "md", label: "Sedang" },
  { value: "lg", label: "Besar" },
];

export const TITLE_SIZE_OPTS: { value: TitleSize; label: string }[] = [
  { value: "small", label: "Kecil" },
  { value: "medium", label: "Sedang" },
  { value: "large", label: "Besar" },
];

export const POS_OPTS: { value: SubtitlePosition; label: string }[] = [
  { value: "bottom", label: "Bawah" },
  { value: "middle", label: "Tengah" },
];

const TITLE_FORMAT_OPTS: { value: TitleFormat; label: string }[] = [
  { value: "bottom_white_card", label: "Kotak Bawah" },
  { value: "top_quote", label: "Quote Atas" },
  { value: "none", label: "Tanpa Judul" },
];

const MUSIC_MODE_OPTS: { value: MusicMode; label: string }[] = [
  { value: "auto_niche", label: "Auto per Niche" },
  { value: "manual", label: "1 Lagu Manual" },
];

const BG_COLOR_PRESETS = [
  { label: "Putih", hex: "#FFFFFF" },
  { label: "Krem", hex: "#FFF6E0" },
  { label: "Kuning Muda", hex: "#FEF08A" },
  { label: "Gelap", hex: "#111827" },
];

const TEXT_COLOR_PRESETS = [
  { label: "Hitam", hex: "#111111" },
  { label: "Putih", hex: "#FFFFFF" },
  { label: "Cokelat Tua", hex: "#3E2723" },
  { label: "Navy", hex: "#1E293B" },
];

const ACCENT_COLOR_PRESETS = [
  { label: "Merah", hex: "#C81E1E" },
  { label: "Kuning", hex: "#FFD600" },
  { label: "Hijau", hex: "#15803D" },
  { label: "Biru", hex: "#1D4ED8" },
  { label: "Oranye", hex: "#EA580C" },
];

const FRAME_COLOR_PRESETS = [
  { label: "Hijau Emerald", hex: "#047857" },
  { label: "Merah Marun", hex: "#991B1B" },
  { label: "Biru Navy", hex: "#1E3A8A" },
  { label: "Ungu Royal", hex: "#5B21B6" },
  { label: "Cokelat Emas", hex: "#6B4226" },
  { label: "Hitam Elegan", hex: "#111111" },
];

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || "").replace(/[^0-9a-fA-F]/g, "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (full.length !== 6) return `rgba(4, 120, 87, ${alpha})`;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function splitQuotePreviewLines(text: string, maxChars = 20): string[] {
  const cleaned = text.replace(/\*/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const words = cleaned.split(" ");
  const normalized =
    cleaned === cleaned.toUpperCase()
      ? words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
      : words;
  const lines: string[] = [];
  let cur: string[] = [];
  for (const w of normalized) {
    const cand = [...cur, w].join(" ");
    if (cur.length > 0 && cand.length > maxChars) {
      lines.push(cur.join(" "));
      cur = [w];
    } else {
      cur.push(w);
    }
  }
  if (cur.length > 0) lines.push(cur.join(" "));
  return lines.slice(0, 3);
}

export function ChipGroup<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              active
                ? "border-[#6D4C41] bg-[#6D4C41] text-white shadow-sm"
                : "border-[#EADAC9] bg-[#FBF8F4] text-[#3E2723] hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#FBF8F4]"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  getTestId,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  getTestId?: (v: T) => string;
}) {
  const colsCls =
    options.length === 2
      ? "grid-cols-2"
      : options.length === 4
        ? "grid-cols-4"
        : "grid-cols-3";
  return (
    <div
      className={`grid gap-1 rounded-xl border border-[#EADAC9] bg-[#F5ECE3]/75 p-1 dark:border-[#533B32] dark:bg-[#180F0C] ${colsCls}`}
      role="radiogroup"
      aria-label={ariaLabel}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-testid={getTestId ? getTestId(o.value) : undefined}
            onClick={() => onChange(o.value)}
            className={`min-w-0 rounded-lg px-1.5 py-1.5 text-center text-[11px] font-semibold leading-tight transition sm:px-2 sm:text-xs ${
              active
                ? "bg-[#6D4C41] text-white shadow-sm dark:bg-[#A66E43] dark:text-white"
                : "text-[#3E2723] hover:bg-white/70 dark:text-[#EADAC9] dark:hover:bg-[#241713]"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  label,
  hint,
  testId,
  accent = "cocoa",
  icon,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint: string;
  testId?: string;
  accent?: "emerald" | "cocoa";
  icon?: React.ReactNode;
}) {
  const checkedTrackCls =
    accent === "emerald"
      ? "peer-checked:bg-[#047857] dark:peer-checked:bg-emerald-600"
      : "peer-checked:bg-[#6D4C41] dark:peer-checked:bg-[#A66E43]";
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3">
      <span className="min-w-0 flex-1">
        <span className="flex items-start gap-1.5 text-xs font-bold leading-snug text-[#3E2723] sm:items-center sm:text-sm dark:text-[#FBF8F4]">
          {icon}
          <span className="break-words">{label}</span>
        </span>
        <span className="mt-0.5 block text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">{hint}</span>
      </span>
      <span className="relative inline-flex shrink-0 items-center">
        <input
          type="checkbox"
          data-testid={testId}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span
          className={`h-6 w-11 rounded-full bg-[#D7B48C]/65 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[#A66E43] peer-focus-visible:ring-offset-2 dark:bg-[#3E2723] dark:peer-focus-visible:ring-offset-[#241713] ${checkedTrackCls}`}
        />
        <span className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

function ColorSwatchCircle({
  hex,
  label,
  ariaLabel,
  active,
  size = "sm",
  onSelect,
}: {
  hex: string;
  label: string;
  ariaLabel: string;
  active: boolean;
  size?: "sm" | "md";
  onSelect: () => void;
}) {
  const sizeCls = size === "md" ? "h-8 w-8" : "h-7 w-7 sm:h-8 sm:w-8";
  return (
    <button
      type="button"
      title={label}
      aria-label={ariaLabel}
      aria-pressed={active}
      onClick={onSelect}
      className={`${sizeCls} shrink-0 rounded-full border border-black/20 shadow-sm transition hover:scale-105 focus:outline-none dark:border-white/25 ${
        active
          ? "ring-2 ring-[#6D4C41] ring-offset-2 ring-offset-white dark:ring-[#D7B48C] dark:ring-offset-[#241713]"
          : ""
      }`}
      style={{ backgroundColor: hex }}
    />
  );
}

function ColorPickerCircle({
  value,
  ariaLabel,
  active,
  size = "sm",
  onChange,
}: {
  value: string;
  ariaLabel: string;
  active: boolean;
  size?: "sm" | "md";
  onChange: (hex: string) => void;
}) {
  const sizeCls = size === "md" ? "h-8 w-8" : "h-7 w-7 sm:h-8 sm:w-8";
  return (
    <label
      title="Pilih warna kustom"
      className={`relative inline-flex ${sizeCls} shrink-0 cursor-pointer items-center justify-center rounded-full p-[2px] shadow-sm transition hover:scale-105 ${
        active
          ? "ring-2 ring-[#6D4C41] ring-offset-2 ring-offset-white dark:ring-[#D7B48C] dark:ring-offset-[#241713]"
          : ""
      }`}
      style={{
        background:
          "conic-gradient(from 0deg, #ef4444, #f59e0b, #22c55e, #3b82f6, #a855f7, #ef4444)",
      }}
    >
      <span className="flex h-full w-full items-center justify-center rounded-full bg-white text-[#3E2723] dark:bg-[#241713] dark:text-[#FBF8F4]">
        <Pipette className="h-3.5 w-3.5" />
      </span>
      <input
        type="color"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  );
}

export function LiveMiniPreview({
  settings,
  sampleTitle,
  compact = false,
}: {
  settings: ClipSettings;
  sampleTitle?: string;
  compact?: boolean;
}) {
  const effectiveTitle =
    (settings.customTitle || "").trim() ||
    (sampleTitle || "").trim() ||
    "PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*";
  const titleSize = normalizeTitleSize(settings.titleSize);
  const quoteMaxChars = titleSize === "small" ? 24 : titleSize === "large" ? 16 : 20;
  const tokens = useMemo(() => parseTitleEmphasis(effectiveTitle), [effectiveTitle]);
  const quoteLines = useMemo(
    () => splitQuotePreviewLines(effectiveTitle, quoteMaxChars),
    [effectiveTitle, quoteMaxChars],
  );

  const bg = settings.titleBgColor || "#FFFFFF";
  const textCol = settings.titleTextColor || "#111111";
  const accentCol = settings.titleAccentColor || (settings.titleFormat === "top_quote" ? "#FFD600" : "#C81E1E");
  const frameCol = settings.frameColor || "#047857";
  const activeSubColor =
    settings.subtitleStyle === "hijau"
      ? "#22FF55"
      : settings.subtitleStyle === "kasual"
        ? "#FFD600"
        : "#FFFFFF";

  const bottomCardSubClass =
    titleSize === "large"
      ? "bottom-[30%]"
      : titleSize === "small"
        ? "bottom-[23%]"
        : "bottom-[26%]";

  const subBottomClass =
    settings.subtitlePosition === "middle"
      ? settings.titleFormat === "top_quote"
        ? titleSize === "large"
          ? "top-[60%]"
          : "top-[56%]"
        : "top-[48%]"
      : settings.titleFormat === "bottom_white_card"
        ? bottomCardSubClass
        : "bottom-[16%]";

  const quoteBadgeSizeCls =
    titleSize === "small"
      ? "h-4 w-4 rounded lg:h-5 lg:w-5"
      : titleSize === "large"
        ? "h-7 w-7 rounded-md lg:h-8 lg:w-8"
        : "h-6 w-6 rounded-md lg:h-7 lg:w-7";
  const quoteBadgeSvgCls =
    titleSize === "small"
      ? "h-2.5 w-2.5 lg:h-3 lg:w-3"
      : titleSize === "large"
        ? "h-4 w-4 lg:h-5 lg:w-5"
        : "h-3.5 w-3.5 lg:h-4 lg:w-4";
  const quoteStripCls =
    titleSize === "small"
      ? "px-1.5 py-0.5 text-[7.5px] lg:text-[8.5px]"
      : titleSize === "large"
        ? "px-1.5 py-0.5 text-[10.5px] lg:px-2 lg:py-1 lg:text-[12px]"
        : "px-1.5 py-0.5 text-[9px] lg:text-[10px]";
  const bottomCardPadCls =
    titleSize === "small"
      ? "px-1.5 py-1 lg:py-1.5"
      : titleSize === "large"
        ? "px-2 py-2 lg:px-2.5 lg:py-2.5"
        : "px-1.5 py-1.5 lg:px-2 lg:py-2";
  const bottomCardTextCls =
    titleSize === "small"
      ? "text-[7.5px] leading-[1.15] lg:text-[8.5px]"
      : titleSize === "large"
        ? "text-[11px] leading-[1.08] lg:text-[13px]"
        : "text-[9.5px] leading-[1.12] lg:text-[11px]";

  const frameWidthCls = compact
    ? "w-[148px] lg:w-full lg:max-w-[168px]"
    : "w-[160px] lg:w-full lg:max-w-[196px]";

  return (
    <div className="flex flex-col items-center">
      <span className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#6D4C41] lg:text-[11px] dark:text-[#D7B48C]">
        Live Mini-Preview 9:16
      </span>
      <div
        data-testid="live-mini-preview"
        className={`relative aspect-[9/16] ${frameWidthCls} overflow-hidden rounded-2xl border-2 border-[#3E2723]/25 bg-gradient-to-b from-[#2b2623] via-[#1c1917] to-[#11100f] shadow-md dark:border-[#D7B48C]/25`}
      >
        {/* Simulasi siluet pembicara di latar */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center opacity-30">
          <div className="h-10 w-10 rounded-full bg-white/25 lg:h-12 lg:w-12" />
          <div className="mt-1.5 h-14 w-20 rounded-t-full bg-white/20 lg:mt-2 lg:h-16 lg:w-24" />
        </div>

        {/* Layer Bingkai Warna (100% TANPA TEKS, di belakang kotak judul & subtitle) */}
        {settings.frameEnabled && (
          <>
            <div
              data-testid="preview-color-frame"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[46%]"
              style={{
                background: `linear-gradient(to top, ${hexToRgba(frameCol, 0.88)} 0%, ${hexToRgba(frameCol, 0.45)} 45%, ${hexToRgba(frameCol, 0)} 100%)`,
              }}
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                boxShadow: `inset 0 8px 14px -4px ${hexToRgba(frameCol, 0.28)}, inset 8px 0 12px -4px ${hexToRgba(frameCol, 0.28)}, inset -8px 0 12px -4px ${hexToRgba(frameCol, 0.28)}`,
              }}
            />
          </>
        )}

        {/* Format Quote Atas */}
        {settings.titleFormat === "top_quote" && (
          <div
            data-testid="preview-top-quote"
            data-title-size={titleSize}
            className="pointer-events-none absolute left-[6%] right-[8%] top-[9%] z-10 flex flex-col items-start gap-1"
          >
            <div
              data-testid="preview-quote-badge"
              className={`flex items-center justify-center shadow-sm transition-all ${quoteBadgeSizeCls}`}
              style={{ backgroundColor: accentCol }}
            >
              <svg viewBox="0 0 24 24" className={`${quoteBadgeSvgCls} fill-[#111111]`} aria-hidden="true">
                <path d="M9.5 7.5c-2.2 1.1-3.3 2.9-3.3 5.2 0 .3 0 .6.1.9.4-.2.9-.3 1.4-.3 1.7 0 3 1.3 3 3s-1.3 3-3 3c-2.3 0-4-1.8-4-4.7 0-3.8 2.2-6.8 5.8-8.6v1.5zm9.5 0c-2.2 1.1-3.3 2.9-3.3 5.2 0 .3 0 .6.1.9.4-.2.9-.3 1.4-.3 1.7 0 3 1.3 3 3s-1.3 3-3 3c-2.3 0-4-1.8-4-4.7 0-3.8 2.2-6.8 5.8-8.6v1.5z" />
              </svg>
            </div>
            <div className="flex max-w-full flex-col items-start gap-1">
              {quoteLines.map((line, idx) => (
                <span
                  key={idx}
                  data-testid="preview-quote-strip"
                  className={`inline-block max-w-full break-words rounded text-left font-extrabold leading-tight shadow-sm transition-all ${quoteStripCls}`}
                  style={{ backgroundColor: bg, color: textCol }}
                >
                  {line}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Subtitle Modern Bold (selalu di atas kotak putih bawah) */}
        {settings.subtitleEnabled && (
          <div className={`pointer-events-none absolute inset-x-1.5 z-20 text-center ${subBottomClass}`}>
            <span
              className={`inline-block rounded px-1.5 py-0.5 font-black uppercase tracking-tight text-white ${
                settings.subtitleSize === "lg"
                  ? "text-[10.5px] lg:text-[12px]"
                  : settings.subtitleSize === "sm"
                    ? "text-[8px] lg:text-[9px]"
                    : "text-[9px] lg:text-[10.5px]"
              } ${settings.subtitleStyle === "minimal" ? "bg-black/70" : ""}`}
              style={
                settings.subtitleStyle === "minimal"
                  ? undefined
                  : {
                      textShadow:
                        "-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 2px 4px rgba(0,0,0,0.85)",
                    }
              }
            >
              INI POIN <span style={{ color: activeSubColor }}>TERPENTING</span>
            </span>
          </div>
        )}

        {/* Format Kotak Putih Bawah */}
        {settings.titleFormat === "bottom_white_card" && (
          <div
            data-testid="preview-bottom-card"
            data-title-size={titleSize}
            className={`pointer-events-none absolute inset-x-[4%] bottom-[4%] z-10 rounded-lg text-center shadow-lg transition-all ${bottomCardPadCls}`}
            style={{ backgroundColor: bg }}
          >
            <p className={`break-words font-black uppercase tracking-tight transition-all ${bottomCardTextCls}`}>
              {tokens.map((t, idx) => (
                <span key={idx} style={{ color: t.accent ? accentCol : textCol }}>
                  {idx > 0 ? " " : ""}
                  {t.word.toUpperCase()}
                </span>
              ))}
            </p>
          </div>
        )}
      </div>
      <p className="mt-1.5 text-center text-[10px] text-[#6D4C41] lg:text-[11px] dark:text-[#D7B48C]">
        {settings.frameEnabled ? "Bingkai aktif · tanpa teks" : "Tanpa bingkai warna"}
      </p>
    </div>
  );
}

export function ClipRenderSettings({
  value,
  onChange,
  sampleTitle,
  showCustomTitle = true,
  compact = false,
  musicItems = [],
  musicNiches,
  onMusicNichesChange,
  onDeleteNiche,
  musicLoading = false,
  musicBusy = false,
  musicNotice = null,
  onImportMusicUrl,
  onUploadMusicFile,
  onDeleteMusic,
  onApplyMusicDefaults,
  clipNiche,
  clipMusicOverride = false,
  resolvedClipMusic,
  onResetClipMusicOverride,
}: {
  value: ClipSettings;
  onChange: (v: ClipSettings) => void;
  sampleTitle?: string;
  showCustomTitle?: boolean;
  compact?: boolean;
  musicItems?: MusicItem[];
  musicNiches?: MusicNicheConfig[];
  onMusicNichesChange?: (niches: MusicNicheConfig[]) => void;
  onDeleteNiche?: (niche: MusicNicheConfig) => void;
  musicLoading?: boolean;
  musicBusy?: boolean;
  musicNotice?: { tone: "ok" | "err"; text: string } | null;
  onImportMusicUrl?: (url: string) => Promise<MusicItem | null>;
  onUploadMusicFile?: (file: File) => Promise<MusicItem | null>;
  onDeleteMusic?: (item: MusicItem) => void;
  onApplyMusicDefaults?: (defaults: MusicDefaults) => void;
  clipNiche?: string;
  clipMusicOverride?: boolean;
  resolvedClipMusic?: ResolvedClipMusic;
  onResetClipMusicOverride?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<RenderTab>("judul");
  const [musicUrlInput, setMusicUrlInput] = useState("");
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [localMusicErr, setLocalMusicErr] = useState<string | null>(null);
  const [selectedNicheId, setSelectedNicheId] = useState<string>("umum");
  const [addingNiche, setAddingNiche] = useState(false);
  const [newNicheLabel, setNewNicheLabel] = useState("");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const musicFileInputRef = useRef<HTMLInputElement | null>(null);

  const isClipMode = clipNiche !== undefined;
  const nichesList = useMemo(
    () => (musicNiches && musicNiches.length > 0 ? musicNiches : cloneBuiltInNiches()),
    [musicNiches],
  );
  const musicMode = normalizeMusicMode(value.musicMode, DEFAULT_MUSIC_MODE);
  const activeNiche = useMemo(
    () => nichesList.find((n) => n.id === selectedNicheId) || nichesList[0],
    [nichesList, selectedNicheId],
  );

  useEffect(() => {
    if (!nichesList.some((n) => n.id === selectedNicheId)) {
      setSelectedNicheId(nichesList[0]?.id || "umum");
    }
  }, [nichesList, selectedNicheId]);

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    setPlayingId(null);
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (playingId && !musicItems.some((m) => m.id === playingId)) {
      stopPreview();
    }
  }, [musicItems, playingId]);

  const updateSelectedNiche = (patch: Partial<MusicNicheConfig>) => {
    if (!onMusicNichesChange || !activeNiche) return;
    const next = nichesList.map((n) => (n.id === activeNiche.id ? { ...n, ...patch } : n));
    onMusicNichesChange(next);
  };

  const handleAddCustomNiche = () => {
    if (!onMusicNichesChange) return;
    const label = newNicheLabel.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!label) {
      setLocalMusicErr("Masukkan nama niche terlebih dahulu.");
      return;
    }
    const id = slugifyNicheId(label);
    if (!id) {
      setLocalMusicErr("Nama niche harus mengandung huruf atau angka.");
      return;
    }
    if (nichesList.some((n) => n.id === id)) {
      setLocalMusicErr(`Niche "${label}" sudah ada.`);
      return;
    }
    setLocalMusicErr(null);
    const created: MusicNicheConfig = {
      id,
      label,
      musicId: null,
      volume: DEFAULT_MUSIC_VOLUME,
    };
    onMusicNichesChange([...nichesList, created]);
    setSelectedNicheId(created.id);
    setNewNicheLabel("");
    setAddingNiche(false);
  };

  const togglePlayPreview = (item: MusicItem, previewVol?: number) => {
    setLocalMusicErr(null);
    if (playingId === item.id) {
      stopPreview();
      return;
    }
    stopPreview();
    try {
      const audio = new Audio(musicAudioUrl(item.id));
      const volPct = clampMusicVolume(previewVol ?? value.musicVolume, DEFAULT_MUSIC_VOLUME);
      audio.volume = Math.max(0.05, volPct / 100);
      audio.onended = () => setPlayingId(null);
      audio.onerror = () => {
        setPlayingId(null);
        setLocalMusicErr("Gagal memutar preview audio.");
      };
      audioRef.current = audio;
      setPlayingId(item.id);
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          setPlayingId(null);
          setLocalMusicErr("Preview audio diblokir browser.");
        });
      }
    } catch {
      setPlayingId(null);
      setLocalMusicErr("Gagal memutar preview audio.");
    }
  };

  const assignNewlyAddedTrack = (added: MusicItem) => {
    if (!isClipMode && musicMode === "auto_niche" && onMusicNichesChange && activeNiche) {
      updateSelectedNiche({ musicId: added.id });
    } else {
      onChange({ ...value, musicId: added.id });
    }
  };

  const handleImportClick = async () => {
    if (!onImportMusicUrl) return;
    const trimmed = musicUrlInput.trim();
    if (!trimmed) {
      setLocalMusicErr("Tempel link TikTok atau YouTube terlebih dahulu.");
      return;
    }
    setLocalMusicErr(null);
    const added = await onImportMusicUrl(trimmed);
    if (added) {
      setMusicUrlInput("");
      assignNewlyAddedTrack(added);
    }
  };

  const handleMusicFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = "";
    if (!picked || !onUploadMusicFile) return;
    setLocalMusicErr(null);
    const added = await onUploadMusicFile(picked);
    if (added) {
      assignNewlyAddedTrack(added);
    }
  };

  const bg = value.titleBgColor || "#FFFFFF";
  const textCol = value.titleTextColor || "#111111";
  const accentCol = value.titleAccentColor || (value.titleFormat === "top_quote" ? "#FFD600" : "#C81E1E");
  const frameCol = value.frameColor || "#047857";
  const titleSize = normalizeTitleSize(value.titleSize);
  const musicVol = clampMusicVolume(value.musicVolume, DEFAULT_MUSIC_VOLUME);

  const isBgCustom = !BG_COLOR_PRESETS.some((p) => p.hex.toLowerCase() === bg.toLowerCase());
  const isTextCustom = !TEXT_COLOR_PRESETS.some((p) => p.hex.toLowerCase() === textCol.toLowerCase());
  const isAccentCustom = !ACCENT_COLOR_PRESETS.some((p) => p.hex.toLowerCase() === accentCol.toLowerCase());
  const activeFramePreset = FRAME_COLOR_PRESETS.find((p) => p.hex.toLowerCase() === frameCol.toLowerCase());
  const isFrameCustom = !activeFramePreset;

  return (
    <div
      className={`grid items-start gap-3.5 ${
        compact ? "lg:grid-cols-[minmax(0,1fr)_184px]" : "lg:grid-cols-[minmax(0,1fr)_212px]"
      }`}
    >
      {/* Live Mini-Preview 9:16: di paling atas pada HP (< lg), sticky di kolom kanan pada desktop (lg+) */}
      <div
        data-testid="live-mini-preview-panel"
        className="order-first flex flex-col items-center justify-start rounded-2xl border border-[#EADAC9] bg-white/90 p-2.5 lg:order-last lg:sticky lg:top-4 lg:p-3 dark:border-[#533B32] dark:bg-[#241713]"
      >
        <LiveMiniPreview settings={value} sampleTitle={sampleTitle} compact={compact} />
      </div>

      {/* Kolom Kontrol: 5 Tab Segmen + Panel Isi Tab Aktif */}
      <div className="min-w-0 space-y-3">
        {/* 5 Tab Segmen Ringkas */}
        <div
          data-testid="render-settings-tabs"
          role="tablist"
          aria-label="Kategori pengaturan render"
          className="grid grid-cols-5 gap-0.5 rounded-xl border border-[#EADAC9] bg-[#F5ECE3] p-0.5 sm:gap-1 sm:p-1 dark:border-[#533B32] dark:bg-[#180F0C]"
        >
          {RENDER_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`render-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`min-w-0 truncate rounded-lg px-0.5 py-2 text-center text-[11px] font-semibold transition sm:px-1.5 sm:text-xs ${
                  active
                    ? "bg-white text-[#3E2723] shadow-sm dark:bg-[#3E2723] dark:text-[#FBF8F4]"
                    : "text-[#6D4C41] hover:text-[#3E2723] dark:text-[#D7B48C] dark:hover:text-[#FBF8F4]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: JUDUL */}
        {activeTab === "judul" && (
          <div role="tabpanel" aria-label="Pengaturan judul" className="min-w-0 space-y-3">
            {/* Format Judul */}
            <div>
              <span className={labelCls}>Format Judul</span>
              <SegmentedControl
                options={TITLE_FORMAT_OPTS}
                value={value.titleFormat}
                onChange={(nextFormat) => onChange(switchTitleFormat(value, nextFormat))}
                ariaLabel="Format judul"
                getTestId={(v) => `title-format-${v}`}
              />
            </div>

            {value.titleFormat === "none" ? (
              <p className="rounded-xl border border-dashed border-[#EADAC9] bg-white/70 px-3 py-2.5 text-xs text-[#6D4C41] dark:border-[#533B32] dark:bg-[#241713]/70 dark:text-[#D7B48C]">
                Video dirender bersih tanpa kotak atau teks judul.
              </p>
            ) : (
              <>
                {/* Teks Judul Sendiri */}
                {showCustomTitle && (
                  <div>
                    <label className={labelCls}>Teks Judul Sendiri</label>
                    <input
                      type="text"
                      data-testid="custom-title-input"
                      value={value.customTitle || ""}
                      onChange={(e) => onChange({ ...value, customTitle: e.target.value })}
                      placeholder="Kosongkan untuk judul hook otomatis..."
                      className={inputCls}
                    />
                    <p className="mt-1 break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                      Pakai <b>*kata*</b> untuk aksen, mis.{" "}
                      <span className="font-mono">PEMBERSIHAN *RIBUAN POLISI*</span>
                    </p>
                  </div>
                )}

                {/* Ukuran Judul */}
                <div data-testid="title-size-control">
                  <span className={labelCls}>Ukuran Judul</span>
                  <SegmentedControl
                    options={TITLE_SIZE_OPTS}
                    value={titleSize}
                    onChange={(nextSize) => onChange({ ...value, titleSize: nextSize })}
                    ariaLabel="Ukuran judul"
                  />
                </div>

                {/* Warna Judul */}
                <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                  <span className={labelCls}>Warna Judul</span>
                  <div className="space-y-2.5">
                    {/* Latar */}
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">Latar</span>
                        <span
                          data-testid="title-bg-hex"
                          className="font-mono text-[10px] text-[#6D4C41]/80 dark:text-[#D7B48C]/80"
                        >
                          {bg.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {BG_COLOR_PRESETS.map((p) => (
                          <ColorSwatchCircle
                            key={p.hex}
                            hex={p.hex}
                            label={p.label}
                            ariaLabel={`Latar ${p.label}`}
                            active={bg.toLowerCase() === p.hex.toLowerCase()}
                            onSelect={() => onChange({ ...value, titleBgColor: p.hex })}
                          />
                        ))}
                        <ColorPickerCircle
                          value={bg}
                          ariaLabel="Pilih warna latar kotak"
                          active={isBgCustom}
                          onChange={(hex) => onChange({ ...value, titleBgColor: hex })}
                        />
                      </div>
                    </div>

                    {/* Teks */}
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-[#EADAC9]/60 pt-2.5 dark:border-[#533B32]/60">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">Teks</span>
                        <span className="font-mono text-[10px] text-[#6D4C41]/80 dark:text-[#D7B48C]/80">
                          {textCol.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {TEXT_COLOR_PRESETS.map((p) => (
                          <ColorSwatchCircle
                            key={p.hex}
                            hex={p.hex}
                            label={p.label}
                            ariaLabel={`Teks ${p.label}`}
                            active={textCol.toLowerCase() === p.hex.toLowerCase()}
                            onSelect={() => onChange({ ...value, titleTextColor: p.hex })}
                          />
                        ))}
                        <ColorPickerCircle
                          value={textCol}
                          ariaLabel="Pilih warna teks utama"
                          active={isTextCustom}
                          onChange={(hex) => onChange({ ...value, titleTextColor: hex })}
                        />
                      </div>
                    </div>

                    {/* Aksen / Badge Kutip */}
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-[#EADAC9]/60 pt-2.5 dark:border-[#533B32]/60">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                          {value.titleFormat === "top_quote" ? "Badge Kutip" : "Aksen"}
                        </span>
                        <span
                          data-testid="title-accent-hex"
                          className="font-mono text-[10px] text-[#6D4C41]/80 dark:text-[#D7B48C]/80"
                        >
                          {accentCol.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ACCENT_COLOR_PRESETS.map((p) => (
                          <ColorSwatchCircle
                            key={p.hex}
                            hex={p.hex}
                            label={p.label}
                            ariaLabel={`${value.titleFormat === "top_quote" ? "Badge kutip" : "Aksen"} ${p.label}`}
                            active={accentCol.toLowerCase() === p.hex.toLowerCase()}
                            onSelect={() => onChange({ ...value, titleAccentColor: p.hex })}
                          />
                        ))}
                        <ColorPickerCircle
                          value={accentCol}
                          ariaLabel="Pilih warna aksen"
                          active={isAccentCustom}
                          onChange={(hex) => onChange({ ...value, titleAccentColor: hex })}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: BINGKAI */}
        {activeTab === "bingkai" && (
          <div role="tabpanel" aria-label="Pengaturan bingkai" className="min-w-0 space-y-3">
            <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
              <ToggleSwitch
                checked={value.frameEnabled}
                onChange={(frameEnabled) => onChange({ ...value, frameEnabled })}
                label="Bingkai Warna (Thumbnail & Video)"
                hint="Gradasi lembut tanpa teks"
                testId="frame-enabled-toggle"
                accent="emerald"
                icon={<Frame className="h-4 w-4 shrink-0 text-[#047857] dark:text-emerald-400" />}
              />

              {value.frameEnabled && (
                <div className="mt-3 border-t border-[#EADAC9]/70 pt-3 dark:border-[#533B32]/70">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span
                      data-testid="frame-active-color-label"
                      className="min-w-0 truncate text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]"
                    >
                      Warna · {activeFramePreset ? activeFramePreset.label : "Kustom"}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-[#6D4C41]/80 dark:text-[#D7B48C]/80">
                      {frameCol.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {FRAME_COLOR_PRESETS.map((p) => (
                      <ColorSwatchCircle
                        key={p.hex}
                        hex={p.hex}
                        label={p.label}
                        ariaLabel={`Warna bingkai ${p.label}`}
                        active={frameCol.toLowerCase() === p.hex.toLowerCase()}
                        size="md"
                        onSelect={() => onChange({ ...value, frameColor: p.hex })}
                      />
                    ))}
                    <ColorPickerCircle
                      value={frameCol}
                      ariaLabel="Pilih warna bingkai bebas"
                      active={isFrameCustom}
                      size="md"
                      onChange={(hex) => onChange({ ...value, frameColor: hex })}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: SUBTITLE */}
        {activeTab === "subtitle" && (
          <div role="tabpanel" aria-label="Pengaturan subtitle" className="min-w-0 space-y-3">
            <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
              <ToggleSwitch
                checked={value.subtitleEnabled}
                onChange={(subtitleEnabled) => onChange({ ...value, subtitleEnabled })}
                label="Tampilkan Subtitle"
                hint="Montserrat Bold"
                testId="subtitle-enabled-toggle"
              />
            </div>

            {value.subtitleEnabled && (
              <>
                <div>
                  <span className={labelCls}>Gaya Subtitle</span>
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Gaya subtitle">
                    {STYLE_OPTS.map((opt) => {
                      const active = value.subtitleStyle === opt.value;
                      const meta = SUBTITLE_STYLE_META[opt.value];
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => onChange({ ...value, subtitleStyle: opt.value })}
                          className={`flex min-w-0 items-center gap-1.5 rounded-xl border px-2 py-2 text-left transition sm:gap-2 sm:px-2.5 ${
                            active
                              ? "border-[#6D4C41] bg-[#F5ECE3] ring-2 ring-[#C69763]/40 dark:border-[#D7B48C] dark:bg-[#3E2723]"
                              : "border-[#EADAC9] bg-white/90 hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#241713]"
                          }`}
                        >
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-black tracking-tight sm:w-7 ${meta.swatchBg} ${meta.swatchText}`}
                          >
                            {meta.sample}
                          </span>
                          <span className="min-w-0 text-[11px] font-semibold leading-tight text-[#3E2723] sm:text-xs dark:text-[#FBF8F4]">
                            {opt.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="min-w-0">
                    <span className={labelCls}>Ukuran</span>
                    <SegmentedControl
                      options={SIZE_OPTS}
                      value={value.subtitleSize}
                      onChange={(subtitleSize) => onChange({ ...value, subtitleSize })}
                      ariaLabel="Ukuran subtitle"
                    />
                  </div>
                  <div className="min-w-0">
                    <span className={labelCls}>Posisi</span>
                    <SegmentedControl
                      options={POS_OPTS}
                      value={value.subtitlePosition}
                      onChange={(subtitlePosition) => onChange({ ...value, subtitlePosition })}
                      ariaLabel="Posisi subtitle"
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 4: MUSIK */}
        {activeTab === "musik" && (
          <div role="tabpanel" aria-label="Pengaturan musik latar" className="min-w-0 space-y-3">
            {/* Banner status Auto Niche khusus mode edit per klip */}
            {isClipMode && (
              <div
                data-testid="clip-music-override-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EADAC9] bg-[#F5ECE3]/75 px-3 py-2 text-xs dark:border-[#533B32] dark:bg-[#180F0C]"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1 font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                    <Tag className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
                    <span>Niche: {getNicheLabel(clipNiche, nichesList)}</span>
                    <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#D7B48C]">
                      {clipMusicOverride ? "Override Manual" : musicMode === "auto_niche" ? "Auto Niche" : "Manual Global"}
                    </span>
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                    {resolvedClipMusic?.musicEnabled && resolvedClipMusic.musicName
                      ? `Terpasang: ${resolvedClipMusic.musicName} (${resolvedClipMusic.musicVolume}%)`
                      : "Belum ada musik aktif untuk klip ini"}
                  </p>
                </div>
                {clipMusicOverride && onResetClipMusicOverride && (
                  <button
                    type="button"
                    data-testid="clip-music-reset-override"
                    onClick={onResetClipMusicOverride}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-[11px] font-semibold text-[#6D4C41] transition hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#D7B48C]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Ikuti Auto</span>
                  </button>
                )}
              </div>
            )}

            {/* Switch Aktifkan Musik Latar */}
            <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
              <ToggleSwitch
                checked={Boolean(value.musicEnabled)}
                onChange={(nextEnabled) => {
                  const nextId =
                    nextEnabled && !value.musicId && musicItems.length > 0 ? musicItems[0].id : value.musicId;
                  onChange({ ...value, musicEnabled: nextEnabled, musicId: nextId });
                }}
                label="Aktifkan Musik Latar"
                hint={
                  isClipMode
                    ? "Ubah untuk override musik khusus klip ini"
                    : "Backsound halus di belakang suara pembicara"
                }
                testId="music-enabled-toggle"
                accent="emerald"
                icon={<Music2 className="h-4 w-4 shrink-0 text-[#047857] dark:text-emerald-400" />}
              />
            </div>

            {/* Segmented Mode: Auto per Niche | 1 Lagu Manual (hanya di panel global/default) */}
            {!isClipMode && (
              <div>
                <span className={labelCls}>Mode Musik</span>
                <SegmentedControl
                  options={MUSIC_MODE_OPTS}
                  value={musicMode}
                  onChange={(nextMode) => onChange({ ...value, musicMode: nextMode })}
                  ariaLabel="Mode musik latar"
                  getTestId={(v) => `music-mode-${v}`}
                />
              </div>
            )}

            {/* MODE AUTO PER NICHE (panel global/default) */}
            {!isClipMode && musicMode === "auto_niche" ? (
              <>
                {/* Pemilih Niche Ringkas */}
                <div
                  data-testid="music-niche-picker"
                  className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className={`${labelCls} mb-0`}>Niche / Topik ({nichesList.length})</span>
                    {onMusicNichesChange && (
                      <button
                        type="button"
                        data-testid="niche-add-toggle"
                        onClick={() => {
                          setLocalMusicErr(null);
                          setAddingNiche((v) => !v);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#EADAC9] bg-[#FBF8F4] px-2 py-1 text-[11px] font-semibold text-[#6D4C41] transition hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#D7B48C]"
                      >
                        {addingNiche ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                        <span>{addingNiche ? "Tutup" : "Niche Baru"}</span>
                      </button>
                    )}
                  </div>

                  {addingNiche && onMusicNichesChange && (
                    <div className="mb-2.5 flex items-center gap-1.5" data-testid="niche-add-form">
                      <input
                        type="text"
                        data-testid="niche-new-input"
                        value={newNicheLabel}
                        onChange={(e) => setNewNicheLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddCustomNiche();
                          }
                        }}
                        placeholder="Nama niche, mis. Gaming..."
                        className={`${inputCls} min-w-0 flex-1 py-1.5 text-xs`}
                      />
                      <button
                        type="button"
                        data-testid="niche-add-submit"
                        onClick={handleAddCustomNiche}
                        className="inline-flex shrink-0 items-center justify-center rounded-xl bg-[#6D4C41] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#3E2723]"
                      >
                        Tambah
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Pilih niche musik"
                      data-testid="niche-select"
                      value={activeNiche?.id || "umum"}
                      onChange={(e) => setSelectedNicheId(e.target.value)}
                      className={`${inputCls} min-w-0 flex-1 py-1.5 text-xs font-semibold`}
                    >
                      {nichesList.map((n) => {
                        const track = n.musicId ? musicItems.find((m) => m.id === n.musicId) : null;
                        const statusText = track
                          ? `♪ ${track.name.slice(0, 22)}${track.name.length > 22 ? "…" : ""} (${clampMusicVolume(n.volume, DEFAULT_MUSIC_VOLUME)}%)`
                          : "Belum diatur";
                        return (
                          <option key={n.id} value={n.id}>
                            {n.label} — {statusText}
                          </option>
                        );
                      })}
                    </select>
                    {activeNiche &&
                      activeNiche.id !== "umum" &&
                      !BUILT_IN_NICHE_IDS.has(activeNiche.id) &&
                      onDeleteNiche && (
                        <button
                          type="button"
                          data-testid={`niche-delete-${activeNiche.id}`}
                          aria-label={`Hapus niche ${activeNiche.label}`}
                          disabled={musicBusy}
                          onClick={() => onDeleteNiche(activeNiche)}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-red-200 bg-red-50 text-red-600 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                  </div>

                  {activeNiche && (
                    <p className="mt-1.5 text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                      {activeNiche.musicId && musicItems.some((m) => m.id === activeNiche.musicId) ? (
                        <>
                          Lagu aktif:{" "}
                          <b className="text-[#3E2723] dark:text-[#FBF8F4]">
                            {musicItems.find((m) => m.id === activeNiche.musicId)?.name}
                          </b>
                        </>
                      ) : activeNiche.id === "umum" ? (
                        "Pilih lagu default untuk niche netral atau fallback niche lain."
                      ) : (
                        "Belum ada lagu khusus — otomatis fallback ke Umum / Default."
                      )}
                    </p>
                  )}
                </div>

                {/* Pilih Lagu dari Perpustakaan untuk Niche Terpilih */}
                <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className={`${labelCls} mb-0 truncate`}>
                      Lagu · {activeNiche?.label || "Umum"} ({musicItems.length})
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {activeNiche?.musicId && onMusicNichesChange && (
                        <button
                          type="button"
                          data-testid="niche-clear-song"
                          onClick={() => updateSelectedNiche({ musicId: null })}
                          className="text-[11px] font-semibold text-[#A66E43] underline hover:text-[#6D4C41]"
                        >
                          Kosongkan
                        </button>
                      )}
                      {musicLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#A66E43]" />}
                    </div>
                  </div>

                  {musicItems.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[#EADAC9] bg-[#FBF8F4] px-2.5 py-2 text-xs text-[#6D4C41] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#D7B48C]">
                      Belum ada musik tersimpan. Tempel link TikTok/YouTube atau upload file di bawah.
                    </p>
                  ) : (
                    <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-0.5" data-testid="music-list">
                      {musicItems.map((item) => {
                        const selected = activeNiche?.musicId === item.id;
                        const isPlaying = playingId === item.id;
                        const nicheVol = clampMusicVolume(activeNiche?.volume, DEFAULT_MUSIC_VOLUME);
                        return (
                          <li
                            key={item.id}
                            className={`flex min-w-0 items-center gap-1.5 rounded-xl border px-2 py-1.5 transition ${
                              selected
                                ? "border-[#6D4C41] bg-[#F5ECE3] dark:border-[#D7B48C] dark:bg-[#3E2723]"
                                : "border-[#EADAC9]/80 bg-[#FBF8F4] dark:border-[#533B32] dark:bg-[#180F0C]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => updateSelectedNiche({ musicId: item.id })}
                              data-testid={`music-select-${item.id}`}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <span
                                className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                                  selected
                                    ? "border-[#6D4C41] bg-[#6D4C41] dark:border-[#D7B48C] dark:bg-[#D7B48C]"
                                    : "border-[#C69763]"
                                }`}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                                  {item.name}
                                </span>
                                <span className="block text-[10px] text-[#6D4C41] dark:text-[#D7B48C]">
                                  {formatTime(item.durationSec)}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => togglePlayPreview(item, nicheVol)}
                              aria-label={isPlaying ? `Stop ${item.name}` : `Putar ${item.name}`}
                              data-testid={`music-play-${item.id}`}
                              className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition ${
                                isPlaying
                                  ? "border-[#6D4C41] bg-[#6D4C41] text-white"
                                  : "border-[#EADAC9] bg-white text-[#3E2723] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4]"
                              }`}
                            >
                              {isPlaying ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                            </button>
                            {onDeleteMusic && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isPlaying) stopPreview();
                                  onDeleteMusic(item);
                                }}
                                disabled={musicBusy}
                                aria-label={`Hapus ${item.name}`}
                                data-testid={`music-delete-${item.id}`}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Volume Niche Terpilih */}
                {activeNiche && (
                  <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                        <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
                        <span className="truncate">Volume · {activeNiche.label}</span>
                      </span>
                      <span
                        data-testid="niche-volume-value"
                        className="shrink-0 rounded-md bg-[#F5ECE3] px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-[#3E2723] dark:bg-[#3E2723] dark:text-[#FBF8F4]"
                      >
                        {clampMusicVolume(activeNiche.volume, DEFAULT_MUSIC_VOLUME)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      aria-label={`Volume niche ${activeNiche.label}`}
                      data-testid="niche-volume-slider"
                      value={clampMusicVolume(activeNiche.volume, DEFAULT_MUSIC_VOLUME)}
                      onChange={(e) => {
                        const nextVol = clampMusicVolume(e.target.value, DEFAULT_MUSIC_VOLUME);
                        if (audioRef.current) {
                          audioRef.current.volume = Math.max(0.02, nextVol / 100);
                        }
                        updateSelectedNiche({ volume: nextVol });
                      }}
                      className="h-2 w-full cursor-pointer accent-[#6D4C41]"
                    />
                  </div>
                )}

                {/* Tombol Simpan Seterusnya (Auto per Niche) */}
                {onApplyMusicDefaults && (
                  <button
                    type="button"
                    data-testid="music-apply-forever"
                    disabled={musicBusy}
                    onClick={() =>
                      onApplyMusicDefaults({
                        musicEnabled: Boolean(value.musicEnabled),
                        musicMode: "auto_niche",
                        musicId: value.musicId || null,
                        musicVolume: musicVol,
                        niches: nichesList,
                      })
                    }
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#6D4C41] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:opacity-60"
                  >
                    {musicBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    <span>Simpan Seterusnya</span>
                  </button>
                )}
              </>
            ) : (
              <>
                {/* MODE 1 LAGU MANUAL / OVERRIDE PER KLIP */}
                {/* Daftar Musik Tersimpan */}
                <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className={`${labelCls} mb-0`}>Musik Tersimpan ({musicItems.length})</span>
                    {musicLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#A66E43]" />}
                  </div>

                  {musicItems.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[#EADAC9] bg-[#FBF8F4] px-2.5 py-2 text-xs text-[#6D4C41] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#D7B48C]">
                      Belum ada musik tersimpan. Tempel link TikTok/YouTube atau upload file di bawah.
                    </p>
                  ) : (
                    <ul className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5" data-testid="music-list">
                      {musicItems.map((item) => {
                        const selected = value.musicId === item.id;
                        const isPlaying = playingId === item.id;
                        return (
                          <li
                            key={item.id}
                            className={`flex min-w-0 items-center gap-1.5 rounded-xl border px-2 py-1.5 transition ${
                              selected
                                ? "border-[#6D4C41] bg-[#F5ECE3] dark:border-[#D7B48C] dark:bg-[#3E2723]"
                                : "border-[#EADAC9]/80 bg-[#FBF8F4] dark:border-[#533B32] dark:bg-[#180F0C]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onChange({ ...value, musicId: item.id })}
                              data-testid={`music-select-${item.id}`}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <span
                                className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                                  selected
                                    ? "border-[#6D4C41] bg-[#6D4C41] dark:border-[#D7B48C] dark:bg-[#D7B48C]"
                                    : "border-[#C69763]"
                                }`}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                                  {item.name}
                                </span>
                                <span className="block text-[10px] text-[#6D4C41] dark:text-[#D7B48C]">
                                  {formatTime(item.durationSec)}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => togglePlayPreview(item, musicVol)}
                              aria-label={isPlaying ? `Stop ${item.name}` : `Putar ${item.name}`}
                              data-testid={`music-play-${item.id}`}
                              className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition ${
                                isPlaying
                                  ? "border-[#6D4C41] bg-[#6D4C41] text-white"
                                  : "border-[#EADAC9] bg-white text-[#3E2723] hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#241713] dark:text-[#FBF8F4]"
                              }`}
                            >
                              {isPlaying ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                            </button>
                            {onDeleteMusic && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isPlaying) stopPreview();
                                  onDeleteMusic(item);
                                }}
                                disabled={musicBusy}
                                aria-label={`Hapus ${item.name}`}
                                data-testid={`music-delete-${item.id}`}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Volume Musik 0%-100% */}
                <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
                      <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#A66E43]" />
                      <span>Volume Musik</span>
                    </span>
                    <span
                      data-testid="music-volume-value"
                      className="rounded-md bg-[#F5ECE3] px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-[#3E2723] dark:bg-[#3E2723] dark:text-[#FBF8F4]"
                    >
                      {musicVol}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    aria-label="Volume musik latar"
                    data-testid="music-volume-slider"
                    value={musicVol}
                    onChange={(e) => {
                      const nextVol = clampMusicVolume(e.target.value, DEFAULT_MUSIC_VOLUME);
                      if (audioRef.current) {
                        audioRef.current.volume = Math.max(0.02, nextVol / 100);
                      }
                      onChange({ ...value, musicVolume: nextVol });
                    }}
                    className="h-2 w-full cursor-pointer accent-[#6D4C41]"
                  />
                  <p className="mt-1 text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                    Default 18% agar lembut dan tidak menutupi suara pembicara.
                  </p>
                </div>

                {/* Tombol Simpan / Terapkan Seterusnya (hanya di panel global/default) */}
                {!isClipMode && onApplyMusicDefaults && (
                  <button
                    type="button"
                    data-testid="music-apply-forever"
                    disabled={musicBusy}
                    onClick={() =>
                      onApplyMusicDefaults({
                        musicEnabled: Boolean(value.musicEnabled),
                        musicMode: "manual",
                        musicId: value.musicId || null,
                        musicVolume: musicVol,
                        niches: nichesList,
                      })
                    }
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#6D4C41] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:opacity-60"
                  >
                    {musicBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    <span>Simpan Seterusnya</span>
                  </button>
                )}
              </>
            )}

            {(localMusicErr || musicNotice) && (
              <div
                role="status"
                className={`flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs ${
                  localMusicErr || musicNotice?.tone === "err"
                    ? "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-200"
                    : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                }`}
              >
                {localMusicErr || musicNotice?.tone === "err" ? (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 break-words">{localMusicErr || musicNotice?.text}</span>
              </div>
            )}

            {/* Tambah Musik (Ringkas) */}
            {(onImportMusicUrl || onUploadMusicFile) && (
              <div className="rounded-xl border border-[#EADAC9] bg-white/90 p-3 dark:border-[#533B32] dark:bg-[#241713]">
                <span className={labelCls}>Tambah Musik</span>
                {onImportMusicUrl && (
                  <div className="flex flex-col gap-1.5 sm:flex-row">
                    <div className="relative min-w-0 flex-1">
                      <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#A66E43]" />
                      <input
                        type="url"
                        inputMode="url"
                        data-testid="music-url-input"
                        value={musicUrlInput}
                        disabled={musicBusy}
                        onChange={(e) => setMusicUrlInput(e.target.value)}
                        placeholder="Tempel link TikTok / YouTube..."
                        className={`${inputCls} py-1.5 pl-8 text-xs`}
                      />
                    </div>
                    <button
                      type="button"
                      data-testid="music-import-url-btn"
                      disabled={musicBusy}
                      onClick={handleImportClick}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#3E2723] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#241713] disabled:opacity-50"
                    >
                      {musicBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Music2 className="h-3.5 w-3.5" />}
                      <span>Ambil Audio</span>
                    </button>
                  </div>
                )}

                {onUploadMusicFile && (
                  <div className="mt-2">
                    <input
                      ref={musicFileInputRef}
                      type="file"
                      accept=".mp3,.m4a,.wav,.ogg,.aac,.mp4,.mov,.webm,audio/*,video/*"
                      className="hidden"
                      onChange={handleMusicFilePicked}
                    />
                    <button
                      type="button"
                      data-testid="music-upload-btn"
                      disabled={musicBusy}
                      onClick={() => musicFileInputRef.current?.click()}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#C69763] bg-[#FBF8F4] px-3 py-1.5 text-xs font-semibold text-[#3E2723] transition hover:bg-[#F5ECE3] disabled:opacity-50 dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#A66E43]" />
                      <span>Upload File Audio/Video</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 5: VIDEO */}
        {activeTab === "video" && (
          <div role="tabpanel" aria-label="Pengaturan video" className="min-w-0 space-y-3">
            <div>
              <span className={labelCls}>Rasio</span>
              <SegmentedControl
                options={RATIO_OPTS}
                value={value.ratio}
                onChange={(ratio) => onChange({ ...value, ratio })}
                ariaLabel="Rasio"
              />
            </div>

            <div>
              <span className={labelCls}>Kualitas</span>
              <SegmentedControl
                options={QUALITY_OPTS}
                value={value.quality}
                onChange={(quality) => onChange({ ...value, quality })}
                ariaLabel="Kualitas"
              />
            </div>

            <div>
              <span className={labelCls}>Fokus Pembicara</span>
              <SegmentedControl
                options={FOCUS_OPTS}
                value={value.faceFocus}
                onChange={(faceFocus) => onChange({ ...value, faceFocus })}
                ariaLabel="Fokus pembicara"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
