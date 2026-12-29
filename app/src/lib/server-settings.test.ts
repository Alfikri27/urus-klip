import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "./format";
import spec from "../shared/clip-options.json";
import { changedKeys, fetchSharedSettings, fromShared, saveSharedPatch, saveSharedSettings, toShared } from "./server-settings";

test("pemetaan web <-> server bolak-balik", () => {
  const shared = toShared({ ...DEFAULT_SETTINGS, ratio: "1:1", subtitleEnabled: false, maxHighlights: 4 });
  assert.equal(shared.rasio, "1:1");
  assert.equal(shared.subtitle, false);
  assert.equal(shared.jumlahKlip, 4);
  const back = fromShared({ ...shared, formatJudul: "none", kualitasUnduh: "1080p" }, DEFAULT_SETTINGS);
  assert.equal(back.ratio, "1:1");
  assert.equal(back.maxHighlights, 4);
  assert.equal(back.downloadQuality, "1080p");
  assert.equal(back.showTitle, false);
});

test("nilai di luar rentang dirapikan", () => {
  const shared = toShared({ ...DEFAULT_SETTINGS, maxHighlights: 40, targetDuration: 5 });
  assert.equal(shared.jumlahKlip, 15);
  assert.equal(shared.durasiTarget, 15);
});

test("server belum pernah disimpan atau gagal: web memakai pengaturan lokal", async () => {
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  assert.equal(await fetchSharedSettings(reply({ settings: {}, updatedAt: null })), null);
  assert.equal(await fetchSharedSettings(reply({ error: "x" }, 401)), null);
  assert.deepEqual(await fetchSharedSettings(reply({ settings: { rasio: "1:1" }, updatedAt: "2026-12-29" })), { rasio: "1:1" });
  assert.equal(await saveSharedSettings(DEFAULT_SETTINGS, reply({ ok: false }, 500)), false);
});

test("semua pengaturan form web ikut ke server, termasuk musik, judul, dan kualitas unduh", () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    downloadQuality: "480p" as const,
    quality: "1080p" as const,
    customTitle: "Judul *Uji*",
    musicEnabled: true,
    musicMode: "manual" as const,
    musicId: "lagu-1",
    musicVolume: 35,
  };
  const shared = toShared(settings);
  assert.deepEqual(
    [shared.kualitasUnduh, shared.kualitas, shared.teksJudul, shared.musik, shared.modeMusik, shared.lagu, shared.volumeMusik],
    ["480p", "1080p", "Judul *Uji*", true, "manual", "lagu-1", 35],
  );
  const back = fromShared({ ...shared, lagu: "" }, DEFAULT_SETTINGS);
  assert.equal(back.musicId, null);
  assert.equal(back.downloadQuality, "480p");
  // Semua kunci form Urus Clip di sumber bersama punya pasangan di web.
  const handledElsewhere = ["judulAI", "hapusSumber", "fokusTopik"];
  for (const field of spec.clip) {
    assert.ok(field.key in shared || handledElsewhere.includes(field.key), field.key);
  }
});

test("hanya kunci yang berubah yang dikirim", async () => {
  const before = toShared(DEFAULT_SETTINGS);
  const patch = changedKeys(before, toShared({ ...DEFAULT_SETTINGS, ratio: "16:9" }));
  assert.deepEqual(patch, { rasio: "16:9" });
  let body = "";
  const capture = (async (_url: string, init: RequestInit) => ((body = String(init.body)), new Response("{}"))) as unknown as typeof fetch;
  assert.equal(await saveSharedPatch(patch, capture), true);
  assert.deepEqual(JSON.parse(body), { confirmed: true, settings: { rasio: "16:9" } });
  body = "";
  assert.equal(await saveSharedPatch({}, capture), true);
  assert.equal(body, "");
});
