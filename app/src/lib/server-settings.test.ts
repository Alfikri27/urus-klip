import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "./format";
import { fetchSharedSettings, fromShared, saveSharedSettings, toShared } from "./server-settings";

test("pemetaan web <-> server bolak-balik", () => {
  const shared = toShared({ ...DEFAULT_SETTINGS, ratio: "1:1", subtitleEnabled: false, maxHighlights: 4 });
  assert.equal(shared.rasio, "1:1");
  assert.equal(shared.subtitle, false);
  assert.equal(shared.jumlahKlip, 4);
  const back = fromShared({ ...shared, formatJudul: "none", kualitas: "1080p" }, DEFAULT_SETTINGS);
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
