import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultMeta, ensureMeta, readMeta, setBillingStatus } from "./gemini-meta.mjs";
import { parsePricingPage, refreshPricing } from "./gemini-pricing.mjs";
import { summarizeGeminiUsage, recordGeminiUsage } from "./gemini-usage.mjs";

const fixture = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "gemini-pricing.fixture.html"), "utf-8");

test("parser tarif: yakin pada tabel resmi, menolak halaman asing", () => {
  const parsed = parsePricingPage(fixture);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.models["gemini-3.5-flash-lite"].input, 0.3);
  assert.equal(parsed.models["gemini-3.5-flash-lite"].output, 2.5);
  assert.equal(parsed.models["gemini-3.5-flash-lite"].cached, 0.03);
  assert.equal(parsed.models["gemini-3.6-flash"].input, 0.75);
  assert.equal(parsed.models["gemini-3.6-flash"].output, 3.75);
  assert.equal(parsed.models["gemini-3.6-flash"].cached, 0.075);
  assert.equal(parsed.models["gemini-3.6-flash"].schedule[1].input, 1.5);
  const bad = parsePricingPage("<html><body>bukan halaman tarif</body></html>");
  assert.equal(bad.ok, false);
});

test("penyegaran gagal atau ragu mempertahankan harga lama", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meta-"));
  const file = path.join(dir, "gemini-meta.json");
  ensureMeta(file);
  const before = readMeta(file);
  const failed = await refreshPricing(file, {
    force: true,
    fetchImpl: async () => {
      throw new Error("jaringan putus");
    },
  });
  assert.equal(failed.kept, true);
  assert.equal(readMeta(file).pricing.models["gemini-3.5-flash-lite"].input, before.pricing.models["gemini-3.5-flash-lite"].input);

  const unsure = await refreshPricing(file, {
    force: true,
    fetchImpl: async () => new Response("<html>Gemini Developer API pricing tanpa tabel model</html>", { status: 200 }),
  });
  assert.equal(unsure.kept, true);
  assert.equal(readMeta(file).pricing.models["gemini-3.6-flash"].output, 3.75);
});

test("harga berubah dicatat; status bawaan gratis; biaya sebenarnya Rp0", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meta-bill-"));
  const metaFile = path.join(dir, "gemini-meta.json");
  const usageFile = path.join(dir, "gemini-usage.json");
  ensureMeta(metaFile);
  const changed = fixture.replace("$0.30 (text / image / video / audio)", "$0.40 (text / image / video / audio)");
  const refreshed = await refreshPricing(metaFile, {
    force: true,
    now: Date.parse("2026-12-28T08:00:00.000Z"),
    fetchImpl: async () => new Response(changed, { status: 200 }),
  });
  assert.equal(refreshed.refreshed, true);
  const meta = readMeta(metaFile);
  assert.equal(meta.pricing.models["gemini-3.5-flash-lite"].input, 0.4);
  assert.ok(meta.priceChanges.some((row) => row.model === "gemini-3.5-flash-lite" && row.field === "input" && row.old === 0.3 && row.new === 0.4));

  recordGeminiUsage(usageFile, { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, totalTokenCount: 1200 } }, {
    source: "chat",
    model: "gemini-3.5-flash-lite",
    at: "2026-12-28T01:00:00.000Z",
  });
  const sum = summarizeGeminiUsage(usageFile, Date.parse("2026-12-28T10:00:00+07:00"), metaFile);
  assert.equal(sum.billing.status, "gratis");
  assert.equal(sum.billing.label, "API Gemini: gratis");
  assert.equal(sum.costIdr, 0);
  assert.ok(sum.estimateCostIdr > 0);
  assert.match(sum.billing.verifiedNote, /Free tier akun sabaksentrals/);
  const text = JSON.stringify(sum);
  assert.equal(text.includes("GEMINI_API_KEY"), false);
  assert.equal(text.includes("Bearer"), false);

  setBillingStatus(metaFile, "berbayar", { at: "2026-12-28T08:10:00.000Z" });
  const paid = summarizeGeminiUsage(usageFile, Date.parse("2026-12-28T10:00:00+07:00"), metaFile);
  assert.equal(paid.billing.status, "berbayar");
  assert.ok(paid.costIdr > 0);
  assert.equal(defaultMeta().billing.status, "gratis");
});
