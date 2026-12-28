import assert from "node:assert/strict";
import { test } from "node:test";
import { streamingCaptionHoldReason } from "./handoff-caption";

const LINK = "https://urusstreaming.online/v/aaa111bbb2";

test("handoff: sumber non-YouTube tidak wajib link", () => {
  assert.equal(streamingCaptionHoldReason({ required: false, caption: "Judul saja", streamingLink: null }), null);
});

test("handoff: caption dua baris dengan link di atas lolos", () => {
  assert.equal(
    streamingCaptionHoldReason({ required: true, streamingLink: LINK, caption: `${LINK}\nJudul singkat` }),
    null,
  );
});

test("handoff: link belum ada atau caption bukan dua baris ditahan", () => {
  assert.match(String(streamingCaptionHoldReason({ required: true, streamingLink: null, caption: "Judul" })), /belum tersedia/);
  assert.match(
    String(streamingCaptionHoldReason({ required: true, streamingLink: LINK, caption: "Judul tanpa link" })),
    /dua baris/,
  );
  assert.match(
    String(streamingCaptionHoldReason({ required: true, streamingLink: LINK, caption: `${LINK}\n` })),
    /dua baris/,
  );
});
