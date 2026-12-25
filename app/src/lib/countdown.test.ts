import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCountdownView,
  computeClockSkewMs,
  formatCountdown,
  isJobGoneError,
  remainingMs,
} from "./countdown";

test("formatCountdown menghasilkan MM:SS", () => {
  assert.equal(formatCountdown(60000), "01:00");
  assert.equal(formatCountdown(59000), "00:59");
  assert.equal(formatCountdown(58100), "00:59");
  assert.equal(formatCountdown(1), "00:01");
  assert.equal(formatCountdown(0), "00:00");
  assert.equal(formatCountdown(-500), "00:00");
  assert.equal(formatCountdown(NaN), "00:00");
});

test("remainingMs memakai jam server (skew)", () => {
  const client = 1_000_000;
  const serverTime = new Date(client + 5000).toISOString(); // server 5 dtk lebih cepat
  const skew = computeClockSkewMs(serverTime, client);
  assert.equal(skew, 5000);
  const deadline = new Date(client + 5000 + 60000).toISOString();
  assert.equal(remainingMs(deadline, skew, client), 60000);
  assert.equal(remainingMs(deadline, skew, client + 61000), 0);
  assert.equal(remainingMs(null, 0, client), null);
  assert.equal(computeClockSkewMs(undefined, client), 0);
});

test("buildCountdownView untuk setiap status", () => {
  const p = buildCountdownView("pending", 59000);
  assert.equal(p.showTimer, true);
  assert.equal(p.title, "Unduh dalam 00:59 sebelum file dan data dihapus otomatis");
  const d = buildCountdownView("downloading", 10000);
  assert.equal(d.showTimer, false);
  assert.match(d.title, /Unduhan dimulai/);
  assert.match(d.detail, /dibersihkan otomatis setelah unduhan selesai/);
  const part = buildCountdownView("partial", 30000);
  assert.equal(part.showTimer, true);
  assert.match(part.title, /00:30/);
  assert.equal(buildCountdownView("downloaded", 0).tone, "cleaning");
  assert.equal(buildCountdownView(null, 1000).showTimer, true);
});

test("isJobGoneError mengenali job terhapus", () => {
  assert.equal(isJobGoneError(new Error("Job tidak ditemukan.")), true);
  assert.equal(isJobGoneError(new Error("Permintaan gagal (HTTP 410).")), true);
  assert.equal(isJobGoneError(new Error("Failed to fetch")), false);
});
