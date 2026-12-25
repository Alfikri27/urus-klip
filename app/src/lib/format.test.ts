import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  clampRange,
  formatBytes,
  formatTime,
  isDriveUrl,
  isYouTubeUrl,
  makeManualHighlight,
  normalizeAppSettings,
  parseTime,
  parseTitleEmphasis,
  scoreTone,
  subtitlesFromTranscript,
  switchTitleFormat,
} from "./format";

test("formatTime", () => {
  assert.equal(formatTime(0), "00:00");
  assert.equal(formatTime(75.9), "01:15");
  assert.equal(formatTime(3723), "1:02:03");
});

test("parseTime", () => {
  assert.equal(parseTime("01:15"), 75);
  assert.equal(parseTime("1:02:03"), 3723);
  assert.equal(parseTime("12.5"), 12.5);
  assert.equal(parseTime("abc"), null);
});

test("url detectors", () => {
  assert.equal(isYouTubeUrl("https://youtu.be/BkQqv0uk2UQ"), true);
  assert.equal(isYouTubeUrl("https://www.youtube.com/watch?v=8rBvlyE503A"), true);
  assert.equal(isYouTubeUrl("https://drive.google.com/file/d/x/view"), false);
  assert.equal(isDriveUrl("https://drive.google.com/file/d/x/view?usp=sharing"), true);
});

test("score & bytes", () => {
  assert.equal(scoreTone(98), "high");
  assert.equal(scoreTone(80), "mid");
  assert.equal(scoreTone(50), "low");
  assert.equal(formatBytes(3426860), "3.27 MB");
});

test("subtitles from transcript are relative", () => {
  const t = [
    { id: 1, start: 10, end: 14, text: "halo" },
    { id: 2, start: 14, end: 20, text: "dunia" },
    { id: 3, start: 40, end: 45, text: "lain" },
  ];
  const subs = subtitlesFromTranscript(t, 12, 22);
  assert.equal(subs.length, 2);
  assert.equal(subs[0].start, 0);
  assert.equal(subs[1].start, 2);
  const m = makeManualHighlight(t, 10, 20, 1);
  assert.equal(m.manual, true);
  assert.ok(m.title.length > 0);
});

test("clampRange", () => {
  assert.deepEqual(clampRange(-5, 10), { startSec: 0, endSec: 10 });
  assert.deepEqual(clampRange(10, 5), { startSec: 10, endSec: 11 });
  assert.deepEqual(clampRange(10, 300, 200), { startSec: 10, endSec: 200 });
});

test("parseTitleEmphasis handles *asterisk* markup and auto core emphasis", () => {
  const explicit = parseTitleEmphasis("PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*");
  assert.deepEqual(
    explicit,
    [
      { word: "PEMBERSIHAN", accent: false },
      { word: "RIBUAN", accent: true },
      { word: "POLISI", accent: true },
      { word: "TERKAIT", accent: false },
      { word: "KASUS", accent: true },
      { word: "MAKAR", accent: true },
    ],
  );

  const auto = parseTitleEmphasis("16 GR PROTEIN YANG PENTING UNTUK TUBUH");
  const accentedWords = auto.filter((t) => t.accent).map((t) => t.word);
  assert.ok(accentedWords.includes("16"));
  assert.ok(accentedWords.includes("GR"));
  assert.ok(!accentedWords.includes("YANG"));
  assert.ok(!accentedWords.includes("UNTUK"));
});

test("switchTitleFormat updates default accent automatically, keeps titleBgColor white, and preserves custom colors", () => {
  const s1 = switchTitleFormat(DEFAULT_SETTINGS, "top_quote");
  assert.equal(s1.titleFormat, "top_quote");
  assert.equal(s1.titleBgColor, "#FFFFFF");
  assert.equal(s1.titleAccentColor, "#FFD600");
  assert.equal(s1.titleSize, "medium");
  assert.equal(s1.showTitle, true);

  const s2 = switchTitleFormat(s1, "bottom_white_card");
  assert.equal(s2.titleBgColor, "#FFFFFF");
  assert.equal(s2.titleAccentColor, "#C81E1E");

  const customAccent = switchTitleFormat({ ...DEFAULT_SETTINGS, titleAccentColor: "#1D4ED8" }, "top_quote");
  assert.equal(customAccent.titleBgColor, "#FFFFFF");
  assert.equal(customAccent.titleAccentColor, "#1D4ED8");

  const customBg = switchTitleFormat({ ...DEFAULT_SETTINGS, titleBgColor: "#111827", titleSize: "large" }, "top_quote");
  assert.equal(customBg.titleBgColor, "#111827");
  assert.equal(customBg.titleAccentColor, "#FFD600");
  assert.equal(customBg.titleSize, "large");

  const migrated = normalizeAppSettings({ showTitle: false });
  assert.equal(migrated.titleFormat, "none");
  assert.equal(migrated.titleSize, "medium");
  assert.equal(migrated.titleBgColor, "#FFFFFF");
  assert.equal(migrated.frameEnabled, true);
  assert.equal(migrated.frameColor, "#047857");

  // Pengaturan lama (tanpa titleFormat) yang menyimpan preset banner Kuning #FFD600 atau Krem #FFF6E0 dimigrasi ke putih #FFFFFF
  const migratedYellow = normalizeAppSettings({ showTitle: true, titleBgColor: "#FFD600" });
  assert.equal(migratedYellow.titleFormat, "bottom_white_card");
  assert.equal(migratedYellow.titleBgColor, "#FFFFFF");
  const migratedCream = normalizeAppSettings({ showTitle: true, titleBgColor: "#FFF6E0" });
  assert.equal(migratedCream.titleBgColor, "#FFFFFF");

  // Pengaturan baru dengan titleFormat eksplisit tetap mempertahankan warna latar pilihan pengguna dan titleSize
  const explicitCustom = normalizeAppSettings({ titleFormat: "top_quote", titleBgColor: "#FFF6E0", titleSize: "small" });
  assert.equal(explicitCustom.titleBgColor, "#FFF6E0");
  assert.equal(explicitCustom.titleSize, "small");

  // Nilai titleSize tidak valid fallback ke medium
  const invalidSize = normalizeAppSettings({ titleSize: "huge" as unknown as "medium" });
  assert.equal(invalidSize.titleSize, "medium");
});
