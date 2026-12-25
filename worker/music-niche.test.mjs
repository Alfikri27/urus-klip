import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILT_IN_MUSIC_NICHES,
  DEFAULT_MUSIC_MODE,
  DEFAULT_MUSIC_VOLUME,
  migrateMusicDefaults,
  normalizeMusicNiches,
  resolveMusicSelectionForClip,
} from "./music-niche.mjs";

const SAMPLE_ITEMS = [
  { id: "mus-umum", name: "Lagu Umum", filename: "mus-umum.mp3" },
  { id: "mus-horor", name: "Lagu Horor", filename: "mus-horor.mp3" },
  { id: "mus-default", name: "Lagu Fallback", filename: "mus-default.mp3" },
  { id: "mus-manual", name: "Lagu Manual", filename: "mus-manual.mp3" },
];

test("migrateMusicDefaults upgrades legacy defaults without losing saved musicId", () => {
  const legacy = {
    musicEnabled: true,
    musicId: "mus-default",
    musicVolume: 24,
  };
  const migrated = migrateMusicDefaults(legacy);
  assert.equal(migrated.musicEnabled, true);
  assert.equal(migrated.musicMode, DEFAULT_MUSIC_MODE);
  assert.equal(migrated.musicId, "mus-default");
  assert.equal(migrated.musicVolume, 24);
  assert.equal(migrated.niches.length, 10);
  assert.deepEqual(
    migrated.niches.map((n) => n.id),
    BUILT_IN_MUSIC_NICHES.map((n) => n.id),
  );
  assert.equal(migrated.niches[0].id, "umum");
  assert.equal(migrated.niches[0].volume, DEFAULT_MUSIC_VOLUME);
});

test("normalizeMusicNiches preserves custom niches and always keeps umum", () => {
  const niches = normalizeMusicNiches([
    { id: "horor", label: "Horor / Misteri", musicId: "mus-horor", volume: 22 },
    { id: "gaming", label: "Gaming / Esports", musicId: "mus-manual", volume: 150 },
  ]);
  assert.equal(niches[0].id, "umum");
  const horor = niches.find((n) => n.id === "horor");
  const gaming = niches.find((n) => n.id === "gaming");
  assert.equal(horor?.musicId, "mus-horor");
  assert.equal(horor?.volume, 22);
  assert.equal(gaming?.label, "Gaming / Esports");
  assert.equal(gaming?.volume, 100);
});

test("resolveMusicSelectionForClip resolves niche -> umum fallback -> default musicId", () => {
  const baseDefaults = migrateMusicDefaults({
    musicEnabled: true,
    musicMode: "auto_niche",
    musicId: "mus-default",
    musicVolume: 16,
    niches: [
      { id: "umum", label: "Umum / Default", musicId: "mus-umum", volume: 20 },
      { id: "horor", label: "Horor / Misteri", musicId: "mus-horor", volume: 28 },
      { id: "edukasi", label: "Edukasi", musicId: null, volume: 18 },
    ],
  });

  // 1. Direct niche hit (horor)
  const hororRes = resolveMusicSelectionForClip({
    clip: { id: "clip-1", niche: "horor", musicOverride: false },
    defaults: baseDefaults,
    musicItems: SAMPLE_ITEMS,
  });
  assert.equal(hororRes.musicEnabled, true);
  assert.equal(hororRes.musicId, "mus-horor");
  assert.equal(hororRes.musicVolume, 28);
  assert.equal(hororRes.source, "niche");

  // 2. Fallback to niche umum when edukasi has no song
  const eduRes = resolveMusicSelectionForClip({
    clip: { id: "clip-2", niche: "edukasi", musicOverride: false },
    defaults: baseDefaults,
    musicItems: SAMPLE_ITEMS,
  });
  assert.equal(eduRes.musicEnabled, true);
  assert.equal(eduRes.musicId, "mus-umum");
  assert.equal(eduRes.musicVolume, 20);
  assert.equal(eduRes.source, "umum_fallback");

  // 3. Fallback to main musicId when neither edukasi nor umum has a song
  const noUmumDefaults = {
    ...baseDefaults,
    niches: baseDefaults.niches.map((n) => (n.id === "umum" ? { ...n, musicId: null } : n)),
  };
  const defFallbackRes = resolveMusicSelectionForClip({
    clip: { id: "clip-3", niche: "edukasi", musicOverride: false },
    defaults: noUmumDefaults,
    musicItems: SAMPLE_ITEMS,
  });
  assert.equal(defFallbackRes.musicEnabled, true);
  assert.equal(defFallbackRes.musicId, "mus-default");
  assert.equal(defFallbackRes.musicVolume, 16);
  assert.equal(defFallbackRes.source, "default_fallback");

  // 4. Per-clip manual override takes precedence over auto_niche
  const overrideRes = resolveMusicSelectionForClip({
    clip: {
      id: "clip-4",
      niche: "horor",
      musicOverride: true,
      musicEnabled: true,
      musicId: "mus-manual",
      musicVolume: 33,
    },
    defaults: baseDefaults,
    musicItems: SAMPLE_ITEMS,
  });
  assert.equal(overrideRes.musicEnabled, true);
  assert.equal(overrideRes.musicId, "mus-manual");
  assert.equal(overrideRes.musicVolume, 33);
  assert.equal(overrideRes.source, "manual_override");

  // 5. Manual mode uses main musicId + musicVolume
  const manualRes = resolveMusicSelectionForClip({
    clip: { id: "clip-5", niche: "horor", musicOverride: false },
    defaults: { ...baseDefaults, musicMode: "manual" },
    musicItems: SAMPLE_ITEMS,
  });
  assert.equal(manualRes.musicEnabled, true);
  assert.equal(manualRes.musicId, "mus-default");
  assert.equal(manualRes.musicVolume, 16);
  assert.equal(manualRes.source, "manual");
});
