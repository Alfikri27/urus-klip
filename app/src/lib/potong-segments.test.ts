import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDurationLabel,
  normalizePotongSettings,
  parseYouTubeId,
  planSegments,
} from "./potong-segments";
import { computeDeadline, formatCountdown } from "./potong-autodelete";
import { minutesToSeconds, pickValidParts } from "./potong-chat";

test("parseYouTubeId: watch, youtu.be, shorts, live", () => {
  assert.equal(parseYouTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(parseYouTubeId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(parseYouTubeId("https://www.youtube.com/shorts/xYz_123-AbC"), "xYz_123-AbC");
  assert.equal(parseYouTubeId("https://www.youtube.com/live/LiveId12345"), "LiveId12345");
  assert.equal(parseYouTubeId("bukan-link"), null);
});

test("planSegments: sisa detik tetap jadi part terakhir", () => {
  const parts = planSegments(125, 60);
  assert.equal(parts.length, 3);
  assert.equal(parts[2].isRemainder, true);
  assert.equal(parts[2].durationSec, 5);
  assert.equal(formatDurationLabel(90), "1 Menit 30 Detik");
});

test("pengaturan potong: durasi minimal 5 detik dan resolusi valid", () => {
  assert.deepEqual(normalizePotongSettings({ defaultSegmentSeconds: 2, defaultQuality: "999" as never }), {
    defaultSegmentSeconds: 5,
    defaultQuality: "720",
  });
  assert.equal(normalizePotongSettings({ defaultSegmentSeconds: 90, defaultQuality: "best" }).defaultQuality, "best");
});

test("hitung mundur potong dan pilihan part", () => {
  assert.equal(formatCountdown(60000), "01:00");
  assert.equal(computeDeadline({ status: "done", doneAt: "x", autoDeleteInMs: 1500 } as never, 1000), 2500);
  assert.equal(computeDeadline({ status: "done" } as never, 1000), null);
  assert.deepEqual(pickValidParts([3, 1, 1, 9], [1, 2, 3]), [1, 3]);
  assert.equal(minutesToSeconds(1.5), 90);
});
