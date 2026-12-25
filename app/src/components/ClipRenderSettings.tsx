"use client";

import { useMemo } from "react";
import { Frame, LayoutTemplate, Quote, Slash } from "lucide-react";
import { normalizeTitleSize, parseTitleEmphasis, switchTitleFormat } from "@/lib/format";
import type {
  ClipSettings,
  FaceFocus,
  Quality,
  Ratio,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
  TitleFormat,
  TitleSize,
} from "@/lib/types";

const labelCls = "mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]";
const inputCls =
  "w-full rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm outline-none transition focus:border-[#A66E43] focus:ring-2 focus:ring-[#C69763]/30 dark:border-[#533B32] dark:bg-[#180F0C]";

export const RATIO_OPTS: { value: Ratio; label: string }[] = [
  { value: "9:16", label: "9:16 Vertikal" },
  { value: "16:9", label: "16:9 YouTube" },
  { value: "1:1", label: "1:1 Kotak" },
  { value: "4:5", label: "4:5 Portrait" },
];

export const QUALITY_OPTS: { value: Quality; label: string }[] = [
  { value: "480p", label: "480p" },
  { value: "720p", label: "720p" },
  { value: "1080p", label: "1080p" },
];

export const FOCUS_OPTS: { value: FaceFocus; label: string }[] = [
  { value: "auto", label: "Otomatis Fokus Wajah" },
  { value: "center", label: "Tengah" },
  { value: "blur_bg", label: "Latar Blur" },
];

export const STYLE_OPTS: { value: SubtitleStyle; label: string }[] = [
  { value: "hijau", label: "Viral (Hijau Sorot)" },
  { value: "kasual", label: "Kasual (Kuning Sorot)" },
  { value: "tegas", label: "Tegas (Putih Bold)" },
  { value: "minimal", label: "Minimal (Kotak Gelap)" },
];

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

const TITLE_FORMAT_CARDS: {
  value: TitleFormat;
  label: string;
  desc: string;
  icon: typeof LayoutTemplate;
}[] = [
  {
    value: "bottom_white_card",
    label: "Kotak Putih Bawah",
    desc: "Kapital tebal 2 warna di bawah",
    icon: LayoutTemplate,
  },
  {
    value: "top_quote",
    label: "Quote Atas",
    desc: "Badge kutip & strip baris kiri atas",
    icon: Quote,
  },
  {
    value: "none",
    label: "Tanpa Judul",
    desc: "Video bersih tanpa kotak judul",
    icon: Slash,
  },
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

export function LiveMiniPreview({
  settings,
  sampleTitle,
}: {
  settings: ClipSettings;
  sampleTitle?: string;
}) {
  const effectiveTitle = (settings.customTitle || "").trim() || (sampleTitle || "").trim() || "PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*";
  const titleSize = normalizeTitleSize(settings.titleSize);
  const quoteMaxChars = titleSize === "small" ? 24 : titleSize === "large" ? 16 : 20;
  const tokens = useMemo(() => parseTitleEmphasis(effectiveTitle), [effectiveTitle]);
  const quoteLines = useMemo(() => splitQuotePreviewLines(effectiveTitle, quoteMaxChars), [effectiveTitle, quoteMaxChars]);

  const bg = settings.titleBgColor || "#FFFFFF";
  const textCol = settings.titleTextColor || "#111111";
  const accentCol = settings.titleAccentColor || (settings.titleFormat === "top_quote" ? "#FFD600" : "#C81E1E");
  const frameCol = settings.frameColor || "#047857";
  const activeSubColor = settings.subtitleStyle === "hijau" ? "#22FF55" : "#FFD600";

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
      ? "h-5 w-5 rounded"
      : titleSize === "large"
        ? "h-8 w-8 rounded-md"
        : "h-7 w-7 rounded-md";
  const quoteBadgeSvgCls =
    titleSize === "small" ? "h-3 w-3" : titleSize === "large" ? "h-5 w-5" : "h-4 w-4";
  const quoteStripCls =
    titleSize === "small"
      ? "px-1.5 py-0.5 text-[8.5px]"
      : titleSize === "large"
        ? "px-2 py-1 text-[12px]"
        : "px-1.5 py-0.5 text-[10px]";
  const bottomCardPadCls =
    titleSize === "small"
      ? "px-1.5 py-1.5"
      : titleSize === "large"
        ? "px-2.5 py-2.5"
        : "px-2 py-2";
  const bottomCardTextCls =
    titleSize === "small"
      ? "text-[8.5px] leading-[1.16]"
      : titleSize === "large"
        ? "text-[13.5px] leading-[1.08]"
        : "text-[11px] leading-[1.12]";

  return (
    <div className="flex flex-col items-center">
      <span className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
        Live Mini-Preview 9:16
      </span>
      <div
        data-testid="live-mini-preview"
        className="relative aspect-[9/16] w-full max-w-[205px] overflow-hidden rounded-2xl border-2 border-[#3E2723]/25 bg-gradient-to-b from-[#2b2623] via-[#1c1917] to-[#11100f] shadow-md dark:border-[#D7B48C]/25"
      >
        {/* Simulasi siluet pembicara di latar */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center opacity-30">
          <div className="h-12 w-12 rounded-full bg-white/25" />
          <div className="mt-2 h-16 w-24 rounded-t-full bg-white/20" />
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
            className="pointer-events-none absolute left-[6%] right-[8%] top-[9%] z-10 flex flex-col items-start gap-1.5"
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
          <div className={`pointer-events-none absolute inset-x-2 z-20 text-center ${subBottomClass}`}>
            <span
              className={`inline-block rounded px-1.5 py-0.5 font-black uppercase tracking-tight text-white ${
                settings.subtitleSize === "lg"
                  ? "text-[12px]"
                  : settings.subtitleSize === "sm"
                    ? "text-[9px]"
                    : "text-[10.5px]"
              } ${settings.subtitleStyle === "minimal" ? "bg-black/65" : ""}`}
              style={
                settings.subtitleStyle === "minimal"
                  ? undefined
                  : {
                      textShadow:
                        "-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 2px 4px rgba(0,0,0,0.85)",
                    }
              }
            >
              INI POIN{" "}
              <span style={{ color: activeSubColor }}>TERPENTING</span>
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
                <span
                  key={idx}
                  style={{ color: t.accent ? accentCol : textCol }}
                >
                  {idx > 0 ? " " : ""}
                  {t.word.toUpperCase()}
                </span>
              ))}
            </p>
          </div>
        )}
      </div>
      <p className="mt-1.5 text-center text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
        {settings.frameEnabled ? "Bingkai warna aktif (tanpa teks)" : "Bingkai warna nonaktif"}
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
}: {
  value: ClipSettings;
  onChange: (v: ClipSettings) => void;
  sampleTitle?: string;
  showCustomTitle?: boolean;
  compact?: boolean;
}) {
  const bg = value.titleBgColor || "#FFFFFF";
  const textCol = value.titleTextColor || "#111111";
  const accentCol = value.titleAccentColor || (value.titleFormat === "top_quote" ? "#FFD600" : "#C81E1E");
  const frameCol = value.frameColor || "#047857";
  const titleSize = normalizeTitleSize(value.titleSize);

  return (
    <div className={`grid items-start gap-4 ${compact ? "md:grid-cols-[minmax(0,1fr)_195px]" : "lg:grid-cols-[minmax(0,1fr)_215px]"}`}>
      <div className="min-w-0 space-y-4">
        {/* 1. Pilihan Format Judul */}
        <div>
          <span className={labelCls}>Pilihan Format Judul</span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Format judul">
            {TITLE_FORMAT_CARDS.map((card) => {
              const Icon = card.icon;
              const active = value.titleFormat === card.value;
              return (
                <button
                  key={card.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`title-format-${card.value}`}
                  onClick={() => onChange(switchTitleFormat(value, card.value))}
                  className={`flex min-w-0 items-start gap-2 rounded-xl border p-2.5 text-left transition ${
                    active
                      ? "border-[#6D4C41] bg-[#F5ECE3] ring-2 ring-[#C69763]/40 dark:border-[#D7B48C] dark:bg-[#3E2723]"
                      : "border-[#EADAC9] bg-[#FBF8F4] hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#180F0C]"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      active
                        ? "bg-[#6D4C41] text-white"
                        : "bg-[#EADAC9]/60 text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#D7B48C]"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-bold">{card.label}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                      {card.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Input Teks Judul Sendiri */}
        {showCustomTitle && value.titleFormat !== "none" && (
          <div>
            <label className={labelCls}>Teks Judul Sendiri (Opsional)</label>
            <input
              type="text"
              data-testid="custom-title-input"
              value={value.customTitle || ""}
              onChange={(e) => onChange({ ...value, customTitle: e.target.value })}
              placeholder="Kosongkan untuk pakai judul hook otomatis tiap klip..."
              className={inputCls}
            />
            <p className="mt-1 text-[11px] leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">
              Tip: Apit kata penting dengan <b>*bintang*</b> untuk warna aksen, contoh:{" "}
              <span className="font-mono">PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*</span>
            </p>
          </div>
        )}

        {/* 3. Pengaturan Warna Judul */}
        {value.titleFormat !== "none" && (
          <div className="rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
            <span className={labelCls}>Pengaturan Warna Judul</span>
            <div className="space-y-3">
              {/* Warna Latar Kotak */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full text-xs font-semibold sm:w-32">Latar Kotak</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {BG_COLOR_PRESETS.map((p) => {
                    const active = bg.toLowerCase() === p.hex.toLowerCase();
                    return (
                      <button
                        key={p.hex}
                        type="button"
                        title={p.label}
                        onClick={() => onChange({ ...value, titleBgColor: p.hex })}
                        className={`h-7 w-7 rounded-lg border shadow-sm transition ${
                          active ? "ring-2 ring-[#6D4C41] ring-offset-1" : ""
                        }`}
                        style={{ backgroundColor: p.hex, borderColor: "rgba(0,0,0,0.2)" }}
                        aria-label={`Latar kotak ${p.label}`}
                      />
                    );
                  })}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]">
                    <input
                      type="color"
                      aria-label="Pilih warna latar kotak"
                      value={bg}
                      onChange={(e) => onChange({ ...value, titleBgColor: e.target.value })}
                      className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span data-testid="title-bg-hex" className="font-mono text-[11px]">{bg.toUpperCase()}</span>
                  </label>
                </div>
              </div>

              {/* Warna Teks Utama */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full text-xs font-semibold sm:w-32">Teks Utama</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {TEXT_COLOR_PRESETS.map((p) => {
                    const active = textCol.toLowerCase() === p.hex.toLowerCase();
                    return (
                      <button
                        key={p.hex}
                        type="button"
                        title={p.label}
                        onClick={() => onChange({ ...value, titleTextColor: p.hex })}
                        className={`h-7 w-7 rounded-lg border shadow-sm transition ${
                          active ? "ring-2 ring-[#6D4C41] ring-offset-1" : ""
                        }`}
                        style={{ backgroundColor: p.hex, borderColor: "rgba(0,0,0,0.2)" }}
                        aria-label={`Teks utama ${p.label}`}
                      />
                    );
                  })}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]">
                    <input
                      type="color"
                      aria-label="Pilih warna teks utama"
                      value={textCol}
                      onChange={(e) => onChange({ ...value, titleTextColor: e.target.value })}
                      className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span className="font-mono text-[11px]">{textCol.toUpperCase()}</span>
                  </label>
                </div>
              </div>

              {/* Warna Aksen Penekanan / Badge Kutip */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-full text-xs font-semibold sm:w-32">
                  {value.titleFormat === "top_quote" ? "Badge Kutip" : "Warna Aksen"}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {ACCENT_COLOR_PRESETS.map((p) => {
                    const active = accentCol.toLowerCase() === p.hex.toLowerCase();
                    return (
                      <button
                        key={p.hex}
                        type="button"
                        onClick={() => onChange({ ...value, titleAccentColor: p.hex })}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold transition ${
                          active
                            ? "border-[#6D4C41] bg-white ring-2 ring-[#6D4C41]/40 dark:bg-[#241713]"
                            : "border-[#EADAC9] bg-white/80 hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#241713]"
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-black/15"
                          style={{ backgroundColor: p.hex }}
                        />
                        {p.label}
                      </button>
                    );
                  })}
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]">
                    <input
                      type="color"
                      aria-label="Pilih warna aksen"
                      value={accentCol}
                      onChange={(e) => onChange({ ...value, titleAccentColor: e.target.value })}
                      className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                    />
                    <span data-testid="title-accent-hex" className="font-mono text-[11px]">{accentCol.toUpperCase()}</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 3b. Ukuran Judul */}
        {value.titleFormat !== "none" && (
          <div data-testid="title-size-control">
            <span className={labelCls}>Ukuran Judul</span>
            <ChipGroup
              options={TITLE_SIZE_OPTS}
              value={titleSize}
              onChange={(nextSize) => onChange({ ...value, titleSize: nextSize })}
              ariaLabel="Ukuran judul"
            />
          </div>
        )}

        {/* 4. Fitur Bingkai Warna (Thumbnail & Video, Tanpa Teks) */}
        <div className="rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                data-testid="frame-enabled-toggle"
                className="h-4 w-4 accent-[#047857]"
                checked={value.frameEnabled}
                onChange={(e) => onChange({ ...value, frameEnabled: e.target.checked })}
              />
              <Frame className="h-4 w-4 text-[#047857] dark:text-emerald-400" />
              Bingkai Warna (Thumbnail &amp; Video)
            </label>
            <span className="text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
              Gradasi &amp; bingkai warna lembut tanpa teks.
            </span>
          </div>
          {value.frameEnabled && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {FRAME_COLOR_PRESETS.map((p) => {
                const active = frameCol.toLowerCase() === p.hex.toLowerCase();
                return (
                  <button
                    key={p.hex}
                    type="button"
                    onClick={() => onChange({ ...value, frameColor: p.hex })}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold transition ${
                      active
                        ? "border-[#6D4C41] bg-white ring-2 ring-[#6D4C41]/40 dark:bg-[#241713]"
                        : "border-[#EADAC9] bg-white/80 hover:border-[#C69763] dark:border-[#533B32] dark:bg-[#241713]"
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 rounded-full border border-black/20"
                      style={{ backgroundColor: p.hex }}
                    />
                    {p.label}
                  </button>
                );
              })}
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#EADAC9] bg-white px-2 py-1 text-xs dark:border-[#533B32] dark:bg-[#241713]">
                <input
                  type="color"
                  aria-label="Pilih warna bingkai bebas"
                  value={frameCol}
                  onChange={(e) => onChange({ ...value, frameColor: e.target.value })}
                  className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                />
                <span className="font-mono text-[11px]">{frameCol.toUpperCase()}</span>
              </label>
            </div>
          )}
        </div>

        {/* 5. Pengaturan Video & Subtitle */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className={labelCls}>Rasio</span>
            <ChipGroup options={RATIO_OPTS} value={value.ratio} onChange={(ratio) => onChange({ ...value, ratio })} ariaLabel="Rasio" />
          </div>
          <div>
            <span className={labelCls}>Kualitas</span>
            <ChipGroup options={QUALITY_OPTS} value={value.quality} onChange={(quality) => onChange({ ...value, quality })} ariaLabel="Kualitas" />
          </div>
          <div>
            <span className={labelCls}>Fokus Pembicara</span>
            <ChipGroup options={FOCUS_OPTS} value={value.faceFocus} onChange={(faceFocus) => onChange({ ...value, faceFocus })} ariaLabel="Fokus pembicara" />
          </div>
          <div>
            <span className={labelCls}>Gaya Subtitle</span>
            <ChipGroup options={STYLE_OPTS} value={value.subtitleStyle} onChange={(subtitleStyle) => onChange({ ...value, subtitleStyle })} ariaLabel="Gaya subtitle" />
          </div>
          <div>
            <span className={labelCls}>Ukuran Subtitle</span>
            <ChipGroup options={SIZE_OPTS} value={value.subtitleSize} onChange={(subtitleSize) => onChange({ ...value, subtitleSize })} ariaLabel="Ukuran subtitle" />
          </div>
          <div>
            <span className={labelCls}>Posisi Subtitle</span>
            <ChipGroup options={POS_OPTS} value={value.subtitlePosition} onChange={(subtitlePosition) => onChange({ ...value, subtitlePosition })} ariaLabel="Posisi subtitle" />
          </div>
          <div className="sm:col-span-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#6D4C41]"
                checked={value.subtitleEnabled}
                onChange={(e) => onChange({ ...value, subtitleEnabled: e.target.checked })}
              />
              Tampilkan Subtitle (Montserrat Bold)
            </label>
          </div>
        </div>
      </div>

      {/* Live Mini-Preview 9:16 */}
      <div
        data-testid="live-mini-preview-panel"
        className={`order-first flex flex-col items-center justify-start rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C] ${
          compact ? "md:order-last md:sticky md:top-4" : "lg:order-last lg:sticky lg:top-4"
        }`}
      >
        <LiveMiniPreview settings={value} sampleTitle={sampleTitle} />
      </div>
    </div>
  );
}
