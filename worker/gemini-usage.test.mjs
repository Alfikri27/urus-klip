import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  estimateCostUsd,
  recordGeminiUsage,
  summarizeGeminiUsage,
  usageFromResponse,
} from "./gemini-usage.mjs";
import { bearerToken, isMcpAuthorized, loadMcpToken } from "./mcp-auth.mjs";

const usageMetadata = {
  promptTokenCount: 1000,
  candidatesTokenCount: 200,
  thoughtsTokenCount: 50,
  cachedContentTokenCount: 100,
  totalTokenCount: 1250,
};

test("usage: tanpa usageMetadata tidak mencatat dan tidak mengarang", () => {
  assert.equal(usageFromResponse({}, { source: "chat", model: "gemini-3.5-flash-lite" }), null);
  assert.equal(usageFromResponse({ usageMetadata: { promptTokenCount: 1.5 } }, { source: "chat", model: "x" }), null);
  const rec = usageFromResponse({ usageMetadata }, { source: "chat", model: "gemini-3.5-flash-lite" });
  assert.equal(rec.promptTokenCount, 1000);
  assert.equal(rec.thoughtsTokenCount, 50);
  assert.equal(rec.cachedContentTokenCount, 100);
  assert.equal(rec.totalTokenCount, 1250);
});

test("biaya perkiraan memakai harga model dan cache", () => {
  const rec = usageFromResponse(
    { usageMetadata },
    { source: "analisis", model: "gemini-3.5-flash-lite", at: "2026-12-28T05:00:00.000Z" },
  );
  // 900 input * 0.30 + 100 cache * 0.03 + 250 output * 2.50, per 1 juta
  const expected = (900 * 0.3 + 100 * 0.03 + 250 * 2.5) / 1_000_000;
  assert.equal(estimateCostUsd(rec), expected);
  const unknown = usageFromResponse({ usageMetadata }, { source: "chat", model: "model-asing" });
  assert.equal(estimateCostUsd(unknown), null);
});

test("simpan atomik, ringkas per sumber, dan tidak membocorkan rahasia", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const file = path.join(dir, "gemini-usage.json");
  const before = summarizeGeminiUsage(file);
  assert.equal(before.calls, 0);
  assert.equal(before.startedAt, null);
  assert.equal(before.remainingCredit, null);

  recordGeminiUsage(file, { usageMetadata }, { source: "chat", model: "gemini-3.5-flash-lite", at: "2026-12-28T01:00:00.000Z" });
  recordGeminiUsage(file, { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }, {
    source: "auto-posting",
    model: "gemini-3.5-flash-lite",
    at: "2026-12-28T02:00:00.000Z",
  });
  recordGeminiUsage(file, { candidates: [] }, { source: "chat", model: "gemini-3.5-flash-lite" });

  const sum = summarizeGeminiUsage(file, Date.parse("2026-12-28T10:00:00+07:00"));
  assert.equal(sum.calls, 2);
  assert.equal(sum.startedAt, "2026-12-28T01:00:00.000Z");
  assert.equal(sum.tokens.total, 1265);
  assert.equal(sum.bySource.find((row) => row.source === "chat").calls, 1);
  assert.equal(sum.bySource.find((row) => row.source === "auto-posting").tokens.total, 15);
  assert.equal(sum.today.calls, 2);
  assert.equal(sum.billing.status, "gratis");
  assert.equal(sum.costIdr, 0);
  assert.ok(sum.estimateCostIdr > 0);
  const text = JSON.stringify(sum);
  assert.equal(text.includes("GEMINI_API_KEY"), false);
  assert.equal(text.includes("Bearer"), false);
  assert.match(sum.pricing.note, /perkiraan/i);

  const disk = JSON.parse(fs.readFileSync(file, "utf-8"));
  assert.equal(disk.records.length, 2);
  assert.ok(fs.existsSync(file));
});

test("MCP: token pendek atau salah ditolak", () => {
  assert.equal(isMcpAuthorized("abc", "short"), false);
  const token = "t".repeat(24);
  assert.equal(isMcpAuthorized(token, token), true);
  assert.equal(isMcpAuthorized("x".repeat(24), token), false);
  assert.equal(bearerToken("Bearer abc"), "abc");
  assert.equal(bearerToken("Basic abc"), "");
  assert.equal(loadMcpToken({ env: {} }), "");
});
