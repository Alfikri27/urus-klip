import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILT_IN_MUSIC_NICHES,
  DEFAULT_DELETE_SOURCE_AFTER,
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_SETTINGS,
  DELETE_SOURCE_AFTER_KEY,
  clampMusicVolume,
  clampRange,
  formatBytes,
  convertRetentionInputToMinutes,
  formatRetentionDuration,
  formatRetentionRule,
  formatStorageSize,
  resolveSummaryRetentionMinutes,
  retentionMinutesToCustomFields,
  formatTime,
  isDriveUrl,
  isJobFilesExpired,
  isYouTubeUrl,
  makeManualHighlight,
  mergeUniqueJobs,
  normalizeAppSettings,
  normalizeMusicDefaults,
  normalizeMusicNiches,
  parseDeleteSourceAfterPref,
  parseTime,
  parseTitleEmphasis,
  readDeleteSourceAfterPref,
  resolveMusicForClip,
  scoreTone,
  subtitlesFromTranscript,
  switchTitleFormat,
  writeDeleteSourceAfterPref,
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

  // Nilai titleFormat tidak valid/legacy fallback ke bottom_white_card + putih #FFFFFF
  const invalidFormat = normalizeAppSettings({
    titleFormat: "legacy_banner" as unknown as "bottom_white_card",
    titleBgColor: "#FFD600",
  });
  assert.equal(invalidFormat.titleFormat, "bottom_white_card");
  assert.equal(invalidFormat.titleBgColor, "#FFFFFF");
});

test("deleteSourceAfter defaults to true and respects explicit user choice in storage", () => {
  assert.equal(DEFAULT_DELETE_SOURCE_AFTER, true);
  assert.equal(parseDeleteSourceAfterPref(null), true);
  assert.equal(parseDeleteSourceAfterPref(undefined), true);
  assert.equal(parseDeleteSourceAfterPref(""), true);
  assert.equal(parseDeleteSourceAfterPref("invalid"), true);
  assert.equal(parseDeleteSourceAfterPref("true"), true);
  assert.equal(parseDeleteSourceAfterPref("false"), false);

  const store = new Map<string, string>();
  let writes = 0;
  const mockStorage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      writes += 1;
      store.set(key, value);
    },
  };

  // Belum pernah diubah pengguna -> default true dan tidak menulis ke storage saat baca
  assert.equal(readDeleteSourceAfterPref(mockStorage), true);
  assert.equal(writes, 0);
  assert.equal(store.has(DELETE_SOURCE_AFTER_KEY), false);

  // Pengguna uncheck manual -> simpan false dan hormati saat dibaca ulang
  writeDeleteSourceAfterPref(false, mockStorage);
  assert.equal(writes, 1);
  assert.equal(store.get(DELETE_SOURCE_AFTER_KEY), "false");
  assert.equal(readDeleteSourceAfterPref(mockStorage), false);
  assert.equal(writes, 1);
  assert.equal(store.get(DELETE_SOURCE_AFTER_KEY), "false");

  // Pengguna centang ulang -> simpan true
  writeDeleteSourceAfterPref(true, mockStorage);
  assert.equal(store.get(DELETE_SOURCE_AFTER_KEY), "true");
  assert.equal(readDeleteSourceAfterPref(mockStorage), true);

  // Storage yang melempar error tetap fallback aman ke default true
  const brokenStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(readDeleteSourceAfterPref(brokenStorage), true);
  assert.doesNotThrow(() => writeDeleteSourceAfterPref(false, brokenStorage));
});

test("music defaults and clampMusicVolume normalize safely", () => {
  assert.equal(DEFAULT_MUSIC_VOLUME, 18);
  assert.equal(DEFAULT_SETTINGS.musicEnabled, false);
  assert.equal(DEFAULT_SETTINGS.musicId, null);
  assert.equal(DEFAULT_SETTINGS.musicVolume, 18);

  assert.equal(clampMusicVolume(18), 18);
  assert.equal(clampMusicVolume(-5), 0);
  assert.equal(clampMusicVolume(140), 100);
  assert.equal(clampMusicVolume("invalid"), 18);

  const normalized = normalizeAppSettings({ musicEnabled: true, musicId: "mus-abc123", musicVolume: 150 });
  assert.equal(normalized.musicEnabled, true);
  assert.equal(normalized.musicMode, DEFAULT_MUSIC_MODE);
  assert.equal(normalized.musicId, "mus-abc123");
  assert.equal(normalized.musicVolume, 100);
  assert.equal(normalized.musicNiches?.length, 10);
});

test("normalizeMusicDefaults migrates legacy payload without dropping musicId and keeps umum", () => {
  const migrated = normalizeMusicDefaults({
    musicEnabled: true,
    musicId: "mus-legacy-1",
    musicVolume: 22,
  });
  assert.equal(migrated.musicEnabled, true);
  assert.equal(migrated.musicMode, "auto_niche");
  assert.equal(migrated.musicId, "mus-legacy-1");
  assert.equal(migrated.musicVolume, 22);
  assert.equal(migrated.niches.length, 10);
  assert.deepEqual(
    migrated.niches.map((n) => n.id),
    BUILT_IN_MUSIC_NICHES.map((n) => n.id),
  );

  // Niche umum tidak bisa hilang meski tidak dikirim
  const withoutUmum = normalizeMusicNiches([
    { id: "gaming", label: "Gaming", musicId: "mus-g", volume: 25 },
  ]);
  assert.equal(withoutUmum[0].id, "umum");
  assert.equal(withoutUmum[1].id, "gaming");
});

test("resolveMusicForClip resolves auto_niche, umum fallback, default musicId fallback, manual mode, and per-clip override", () => {
  const items = [
    { id: "mus-horor", name: "Horor Ambience", filename: "mus-horor.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
    { id: "mus-umum", name: "Soft Piano", filename: "mus-umum.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
    { id: "mus-fallback", name: "Default Beat", filename: "mus-fallback.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
    { id: "mus-clip", name: "Clip Override Track", filename: "mus-clip.mp3", durationSec: 30, sizeBytes: 1000, createdAt: "" },
  ];

  const defaults = normalizeMusicDefaults({
    musicEnabled: true,
    musicMode: "auto_niche",
    musicId: "mus-fallback",
    musicVolume: 15,
    niches: [
      { id: "umum", label: "Umum / Default", musicId: "mus-umum", volume: 19 },
      { id: "horor", label: "Horor / Misteri", musicId: "mus-horor", volume: 26 },
      { id: "bisnis", label: "Bisnis / Cuan", musicId: null, volume: 18 },
    ],
  });

  // Match niche horor
  const rHoror = resolveMusicForClip({ niche: "horor", defaults, items });
  assert.equal(rHoror.musicEnabled, true);
  assert.equal(rHoror.musicId, "mus-horor");
  assert.equal(rHoror.musicVolume, 26);
  assert.equal(rHoror.source, "niche");

  // Bisnis kosong -> fallback umum
  const rBisnis = resolveMusicForClip({ niche: "bisnis", defaults, items });
  assert.equal(rBisnis.musicEnabled, true);
  assert.equal(rBisnis.musicId, "mus-umum");
  assert.equal(rBisnis.musicVolume, 19);
  assert.equal(rBisnis.source, "umum_fallback");

  // Bisnis & umum kosong -> fallback default musicId
  const noUmum = {
    ...defaults,
    niches: defaults.niches.map((n) => (n.id === "umum" ? { ...n, musicId: null } : n)),
  };
  const rDefault = resolveMusicForClip({ niche: "bisnis", defaults: noUmum, items });
  assert.equal(rDefault.musicEnabled, true);
  assert.equal(rDefault.musicId, "mus-fallback");
  assert.equal(rDefault.musicVolume, 15);
  assert.equal(rDefault.source, "default_fallback");

  // Mode manual pakai musicId + musicVolume utama
  const rManual = resolveMusicForClip({
    niche: "horor",
    defaults: { ...defaults, musicMode: "manual" },
    items,
  });
  assert.equal(rManual.musicId, "mus-fallback");
  assert.equal(rManual.musicVolume, 15);
  assert.equal(rManual.source, "manual");

  // Override manual per klip tetap dihormati
  const rOverride = resolveMusicForClip({
    niche: "horor",
    musicOverride: true,
    clipMusicEnabled: true,
    clipMusicId: "mus-clip",
    clipMusicVolume: 31,
    defaults,
    items,
  });
  assert.equal(rOverride.musicId, "mus-clip");
  assert.equal(rOverride.musicVolume, 31);
  assert.equal(rOverride.source, "manual_override");
});

test("storage formatting, retention rules, expired job detection, and unique job merge", () => {
  assert.equal(formatStorageSize(0), "0 MB");
  assert.equal(formatStorageSize(512), "512 B");
  assert.equal(formatStorageSize(2048), "2 KB");
  assert.equal(formatStorageSize(10 * 1024 * 1024), "10.00 MB");
  assert.equal(formatStorageSize(2.5 * 1024 * 1024 * 1024), "2.50 GB");
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), "2.50 GB");

  assert.equal(formatRetentionDuration(10), "10 menit");
  assert.equal(formatRetentionDuration(30), "30 menit");
  assert.equal(formatRetentionDuration(60), "1 jam");
  assert.equal(formatRetentionDuration(1440), "24 jam");
  assert.equal(formatRetentionDuration(4320), "3 hari");
  assert.equal(formatRetentionDuration(10080), "7 hari");
  assert.equal(formatRetentionDuration(45), "45 menit");
  assert.equal(formatRetentionDuration(0), "Nonaktif");

  assert.match(formatRetentionRule(10), /10 menit.*catatan riwayat tetap disimpan/i);
  assert.match(formatRetentionRule(60), /1 jam/i);
  assert.match(formatRetentionRule(10080), /7 hari/i);
  assert.match(formatRetentionRule(0), /nonaktif/i);

  assert.equal(convertRetentionInputToMinutes("10", "minutes"), 10);
  assert.equal(convertRetentionInputToMinutes("2", "hours"), 120);
  assert.equal(convertRetentionInputToMinutes("3", "days"), 4320);
  assert.throws(() => convertRetentionInputToMinutes("", "minutes"), /isi durasi/i);
  assert.throws(() => convertRetentionInputToMinutes("0", "minutes"), /lebih dari 0/i);
  assert.throws(() => convertRetentionInputToMinutes("-5", "minutes"), /bilangan bulat positif/i);
  assert.throws(() => convertRetentionInputToMinutes("1.5", "hours"), /bilangan bulat positif/i);

  assert.deepEqual(retentionMinutesToCustomFields(10), { amount: "10", unit: "minutes" });
  assert.deepEqual(retentionMinutesToCustomFields(60), { amount: "1", unit: "hours" });
  assert.deepEqual(retentionMinutesToCustomFields(1440), { amount: "24", unit: "hours" });
  assert.deepEqual(retentionMinutesToCustomFields(10080), { amount: "7", unit: "days" });
  assert.deepEqual(retentionMinutesToCustomFields(45), { amount: "45", unit: "minutes" });

  assert.equal(resolveSummaryRetentionMinutes({ retentionMinutes: 45, retentionDays: 7 }), 45);
  assert.equal(resolveSummaryRetentionMinutes({ retentionDays: 7 }), 10);
  assert.equal(resolveSummaryRetentionMinutes({ retentionDays: 0 }), 0);

  assert.equal(isJobFilesExpired({ fileStatus: "expired" }), true);
  assert.equal(isJobFilesExpired({ fileStatus: "active" }), false);
  assert.equal(isJobFilesExpired(null), false);

  const page1 = [
    { id: "job-1", status: "done", sourceType: "youtube", createdAt: "2026-12-25T10:00:00Z" },
    { id: "job-2", status: "done", sourceType: "youtube", createdAt: "2026-12-25T09:00:00Z" },
  ];
  const page2 = [
    { id: "job-2", status: "done", fileStatus: "expired", sourceType: "youtube", createdAt: "2026-12-25T09:00:00Z" },
    { id: "job-3", status: "error", sourceType: "youtube", createdAt: "2026-12-25T08:00:00Z" },
  ];
  const merged = mergeUniqueJobs(page1, page2);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((j) => j.id),
    ["job-1", "job-2", "job-3"],
  );
  assert.equal(merged[1].fileStatus, "expired");
});
