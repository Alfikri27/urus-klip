import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampRange,
  formatBytes,
  formatTime,
  isDriveUrl,
  isYouTubeUrl,
  makeManualHighlight,
  parseTime,
  scoreTone,
  subtitlesFromTranscript,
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
