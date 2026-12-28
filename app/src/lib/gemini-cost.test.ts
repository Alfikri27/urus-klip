import test from "node:test";
import assert from "node:assert/strict";
import { actualCostIdr, billingStatusLabel, costUnknown, formatCount, formatIdr, formatSince, formatUsd, type GeminiUsage, type UsageSum } from "./gemini-cost";

test("angka biaya kecil tidak dibulatkan jadi nol", () => {
  assert.equal(formatIdr(0), "Rp0");
  assert.equal(formatIdr(0.42), "Rp0,42");
  assert.equal(formatIdr(0.001), "< Rp0,01");
  assert.equal(formatUsd(0.0067), "$0,0067");
  assert.equal(formatCount(1250), "1.250");
  assert.equal(formatSince("2026-12-28T05:05:00.000Z"), "28 Des 12:05 WIB");
  assert.equal(costUnknown({ calls: 2, unknownPriceCalls: 2 } as UsageSum), true);
  assert.equal(costUnknown({ calls: 0, unknownPriceCalls: 0 } as UsageSum), false);
  assert.equal(billingStatusLabel("gratis"), "API Gemini: gratis");
  assert.equal(billingStatusLabel("belum"), "API Gemini: belum diverifikasi");
  assert.equal(actualCostIdr({ billing: { status: "gratis" }, costIdr: 7.3 } as GeminiUsage), 0);
  assert.equal(actualCostIdr({ billing: { status: "berbayar" }, costIdr: 7.3 } as GeminiUsage), 7.3);
});
