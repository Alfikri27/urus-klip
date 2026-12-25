import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, normalizeMusicDefaults, resolveMusicForClip, switchTitleFormat } from "./format";
import {
  applyClipEditChange,
  applyGlobalRenderStyleToAllDrafts,
  buildRenderClipPayload,
  mergeGlobalRenderStyleIntoDraft,
  pickClipSettings,
  resolveDisplayedClipSettings,
  syncGlobalRenderStyleToDrafts,
  syncHighlightsWithDrafts,
} from "./renderSync";
import type { ClipSettings, Highlight } from "./types";

const sampleHighlights: Highlight[] = [
  {
    id: "clip-1",
    title: "Tidurnya kurang terus hanya 3 sampai 2 jam",
    niche: "kesehatan",
    startSec: 10,
    endSec: 45,
    subtitles: [{ start: 0, end: 2, text: "Tidurnya kurang terus" }],
  },
  {
    id: "clip-2",
    title: "Rahasia sukses bisnis kopi rumahan",
    niche: "bisnis",
    startSec: 60,
    endSec: 105,
    subtitles: [{ start: 0, end: 2, text: "Rahasia sukses bisnis" }],
  },
];

const defaultMusic = normalizeMusicDefaults({
  musicEnabled: true,
  musicMode: "auto_niche",
  musicId: "mus-default",
  musicVolume: 18,
  niches: [
    { id: "umum", label: "Umum / Default", musicId: "mus-default", volume: 18 },
    { id: "kesehatan", label: "Kesehatan", musicId: "mus-health", volume: 22 },
  ],
});

const sampleMusicItems = [
  { id: "mus-default", name: "Default Soft", filename: "mus-default.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
  { id: "mus-health", name: "Health Calm", filename: "mus-health.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
  { id: "mus-custom", name: "Custom Beat", filename: "mus-custom.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
];

test("repro regression: switching from old yellow top_quote to white bottom_white_card updates drafts and payload", () => {
  const oldYellowTopQuote: ClipSettings = {
    ...pickClipSettings(DEFAULT_SETTINGS),
    titleFormat: "top_quote",
    titleSize: "medium",
    titleBgColor: "#FFD600",
    titleTextColor: "#111111",
    titleAccentColor: "#FFD600",
    frameColor: "#ffff00",
  };

  // Drafts initially created while old yellow top_quote was active
  const initialDrafts = syncHighlightsWithDrafts({}, sampleHighlights, oldYellowTopQuote);
  assert.equal(initialDrafts["clip-1"].settings.titleFormat, "top_quote");
  assert.equal(initialDrafts["clip-1"].settings.titleBgColor, "#FFD600");

  // User changes global panel (or Simpan Pengaturan Default) to Kotak Bawah + Latar #FFFFFF + Teks #111111 + Aksen #C81E1E
  const newWhiteBottomCard: ClipSettings = {
    ...oldYellowTopQuote,
    titleFormat: "bottom_white_card",
    showTitle: true,
    titleSize: "medium",
    titleBgColor: "#FFFFFF",
    titleTextColor: "#111111",
    titleAccentColor: "#C81E1E",
    frameColor: "#047857",
  };

  const syncedDrafts = syncGlobalRenderStyleToDrafts(initialDrafts, newWhiteBottomCard);
  const payload = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: syncedDrafts["clip-1"],
    globalStyle: newWhiteBottomCard,
    musicDefaults: defaultMusic,
    maxDurationSec: 300,
  });

  assert.equal(payload.titleFormat, "bottom_white_card");
  assert.equal(payload.showTitle, true);
  assert.equal(payload.showTitleOverlay, true);
  assert.equal(payload.titleSize, "medium");
  assert.equal(payload.titleBgColor, "#FFFFFF");
  assert.equal(payload.titleTextColor, "#111111");
  assert.equal(payload.titleAccentColor, "#C81E1E");
  assert.equal(payload.frameColor, "#047857");
});

test("per-clip music override NEVER freezes visual/title settings from global changes", () => {
  const initialStyle: ClipSettings = {
    ...pickClipSettings(DEFAULT_SETTINGS),
    titleFormat: "top_quote",
    titleBgColor: "#FFD600",
    titleAccentColor: "#FFD600",
  };

  let drafts = syncHighlightsWithDrafts({}, sampleHighlights, initialStyle);
  const resolved = resolveMusicForClip({
    niche: sampleHighlights[0].niche,
    defaults: defaultMusic,
    items: sampleMusicItems,
  });
  const displayed = resolveDisplayedClipSettings(drafts["clip-1"], initialStyle, defaultMusic, resolved);

  // User opens Edit Klip on clip-1 and ONLY edits music (selects custom track & volume 35%)
  const afterMusicEdit = applyClipEditChange(drafts["clip-1"], displayed, {
    ...displayed,
    musicEnabled: true,
    musicId: "mus-custom",
    musicVolume: 35,
  });
  drafts = { ...drafts, "clip-1": afterMusicEdit };

  assert.equal(drafts["clip-1"].musicCustomized, true);
  assert.equal(drafts["clip-1"].customized, false, "Music override must NOT mark visual customized=true");

  // User now changes global panel to Kotak Bawah + Latar #FFFFFF + Aksen #C81E1E + Ukuran Besar
  const updatedGlobal: ClipSettings = {
    ...initialStyle,
    titleFormat: "bottom_white_card",
    showTitle: true,
    titleSize: "large",
    titleBgColor: "#FFFFFF",
    titleTextColor: "#111111",
    titleAccentColor: "#C81E1E",
    customTitle: "TIDUR KURANG *2-3 JAM* BAHAYA",
  };

  drafts = syncGlobalRenderStyleToDrafts(drafts, updatedGlobal);

  // Clip 1 MUST receive the new global visual/title settings AND preserve its custom music override
  const p1 = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"],
    globalStyle: updatedGlobal,
    musicDefaults: defaultMusic,
  });
  assert.equal(p1.titleFormat, "bottom_white_card");
  assert.equal(p1.titleSize, "large");
  assert.equal(p1.titleBgColor, "#FFFFFF");
  assert.equal(p1.titleTextColor, "#111111");
  assert.equal(p1.titleAccentColor, "#C81E1E");
  assert.equal(p1.customTitle, "TIDUR KURANG *2-3 JAM* BAHAYA");
  assert.equal(p1.isCustomTitle, true);
  assert.equal(p1.musicOverride, true);
  assert.equal(p1.musicId, "mus-custom");
  assert.equal(p1.musicVolume, 35);
});

test("explicit per-clip visual override is preserved until 'Terapkan Tampilan ke Semua Klip' is called", () => {
  const globalWhiteCard = pickClipSettings(DEFAULT_SETTINGS);
  let drafts = syncHighlightsWithDrafts({}, sampleHighlights, globalWhiteCard);
  const resolved = resolveMusicForClip({
    niche: sampleHighlights[0].niche,
    defaults: defaultMusic,
    items: sampleMusicItems,
  });
  const displayed = resolveDisplayedClipSettings(drafts["clip-1"], globalWhiteCard, defaultMusic, resolved);

  // User explicitly edits clip-1 visual to top_quote with dark bg
  const afterVisualEdit = applyClipEditChange(drafts["clip-1"], displayed, {
    ...displayed,
    titleFormat: "top_quote",
    showTitle: true,
    titleBgColor: "#111827",
    titleTextColor: "#FFFFFF",
    titleAccentColor: "#FFD600",
  });
  drafts = { ...drafts, "clip-1": afterVisualEdit };

  assert.equal(drafts["clip-1"].customized, true);
  assert.equal(drafts["clip-1"].musicCustomized, false, "Visual edit must NOT mark musicCustomized=true");

  // Global changes to blue accent should apply to clip-2, NOT clobber clip-1's explicit visual override
  const globalBlue: ClipSettings = {
    ...globalWhiteCard,
    titleAccentColor: "#1D4ED8",
    titleSize: "small",
  };
  drafts = syncGlobalRenderStyleToDrafts(drafts, globalBlue);

  const p1 = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"],
    globalStyle: globalBlue,
    musicDefaults: defaultMusic,
  });
  const p2 = buildRenderClipPayload({
    highlight: sampleHighlights[1],
    draft: drafts["clip-2"],
    globalStyle: globalBlue,
    musicDefaults: defaultMusic,
  });

  assert.equal(p1.titleFormat, "top_quote");
  assert.equal(p1.titleBgColor, "#111827");
  assert.equal(p1.titleTextColor, "#FFFFFF");
  assert.equal(p1.titleAccentColor, "#FFD600");
  assert.equal(p1.musicOverride, false);

  assert.equal(p2.titleFormat, "bottom_white_card");
  assert.equal(p2.titleBgColor, "#FFFFFF");
  assert.equal(p2.titleAccentColor, "#1D4ED8");
  assert.equal(p2.titleSize, "small");

  // Clicking "Terapkan Tampilan ke Semua Klip" resets clip-1 override to globalBlue
  drafts = applyGlobalRenderStyleToAllDrafts(drafts, globalBlue);
  assert.equal(drafts["clip-1"].customized, false);
  assert.equal(drafts["clip-1"].musicCustomized, false);
  const p1AfterApplyAll = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"],
    globalStyle: globalBlue,
    musicDefaults: defaultMusic,
  });
  assert.equal(p1AfterApplyAll.titleFormat, "bottom_white_card");
  assert.equal(p1AfterApplyAll.titleBgColor, "#FFFFFF");
  assert.equal(p1AfterApplyAll.titleAccentColor, "#1D4ED8");
  assert.equal(p1AfterApplyAll.titleSize, "small");
});

test("global customTitle, top_quote white bg, and none format serialize accurately without overwrite", () => {
  const base = pickClipSettings(DEFAULT_SETTINGS);
  const drafts = syncHighlightsWithDrafts({}, sampleHighlights, base);

  // 1. Even if draft still had empty customTitle, global customTitle is sent cleanly (not wiped by spread)
  const withGlobalCustom: ClipSettings = { ...base, customTitle: "JUDUL *CUSTOM* GLOBAL" };
  const pCustom = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"], // stale draft before state sync
    globalStyle: withGlobalCustom,
    musicDefaults: defaultMusic,
  });
  assert.equal(pCustom.customTitle, "JUDUL *CUSTOM* GLOBAL");
  assert.equal(pCustom.isCustomTitle, true);

  // 2. Quote Atas keeps #FFFFFF background and #FFD600 badge accent
  const topQuoteWhite = switchTitleFormat(base, "top_quote");
  const pQuote = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"],
    globalStyle: topQuoteWhite,
    musicDefaults: defaultMusic,
  });
  assert.equal(pQuote.titleFormat, "top_quote");
  assert.equal(pQuote.titleBgColor, "#FFFFFF");
  assert.equal(pQuote.titleTextColor, "#111111");
  assert.equal(pQuote.titleAccentColor, "#FFD600");
  assert.equal(pQuote.showTitle, true);

  // 3. Tanpa Judul sets showTitle=false, showTitleOverlay=false, titleFormat="none"
  const noneStyle = switchTitleFormat(base, "none");
  const pNone = buildRenderClipPayload({
    highlight: sampleHighlights[0],
    draft: drafts["clip-1"],
    globalStyle: noneStyle,
    musicDefaults: defaultMusic,
  });
  assert.equal(pNone.titleFormat, "none");
  assert.equal(pNone.showTitle, false);
  assert.equal(pNone.showTitleOverlay, false);
});

test("syncHighlightsWithDrafts reconciles existing drafts when globalStyle changes (e.g. after Simpan Pengaturan Default)", () => {
  const oldStyle: ClipSettings = {
    ...pickClipSettings(DEFAULT_SETTINGS),
    titleFormat: "top_quote",
    titleBgColor: "#FFD600",
    titleAccentColor: "#FFD600",
  };
  const drafts = syncHighlightsWithDrafts({}, sampleHighlights, oldStyle);

  // Simulate Simpan Pengaturan Default updating globalStyle while same highlights remain mounted
  const savedDefaultStyle: ClipSettings = {
    ...pickClipSettings(DEFAULT_SETTINGS),
    titleFormat: "bottom_white_card",
    titleSize: "large",
    titleBgColor: "#FFFFFF",
    titleTextColor: "#111111",
    titleAccentColor: "#15803D",
  };

  const reconciled = syncHighlightsWithDrafts(drafts, sampleHighlights, savedDefaultStyle);
  assert.equal(reconciled["clip-1"].settings.titleFormat, "bottom_white_card");
  assert.equal(reconciled["clip-1"].settings.titleBgColor, "#FFFFFF");
  assert.equal(reconciled["clip-1"].settings.titleAccentColor, "#15803D");
  assert.equal(reconciled["clip-1"].settings.titleSize, "large");

  // Also test direct merge helper
  const merged = mergeGlobalRenderStyleIntoDraft(drafts["clip-2"], savedDefaultStyle);
  assert.equal(merged.settings.titleFormat, "bottom_white_card");
  assert.equal(merged.settings.titleBgColor, "#FFFFFF");
});
