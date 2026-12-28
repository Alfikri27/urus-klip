import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_INTERVAL_MIN, createChannelWatch } from "./channel-watch.mjs";
import { createSegmentStore, partTitle, splitSegments } from "./segment-cut.mjs";
import { captionHasStreamingLink, captionHasWatchLinks, composeWatchCaption } from "./streaming.mjs";

const LINK = "https://urusstreaming.online/v/tesLink01";
const FOOTER = "Tonton versi lengkapnya di https://urusstreaming.online";
const CHANNEL_ID = `UC${"a".repeat(22)}`;

function setup({ duration = 900, rss = ["videopart01"], dir = fs.mkdtempSync(path.join(os.tmpdir(), "seg-")) } = {}) {
  const ctx = { dir, calls: [], rendered: [], analyzed: 0, clock: Date.parse("2026-01-10T10:00:00+07:00") };
  const source = path.join(dir, "job-source.mp4");
  fs.writeFileSync(source, "sumber");
  ctx.segments = createSegmentStore({
    dir: path.join(dir, "segments"),
    analyze: async () => {
      ctx.analyzed++;
      return { id: "klip-s", sourcePath: source, meta: { title: "Siaran Panjang", duration } };
    },
    ensureStreaming: async () => ({ link: LINK, code: "tesLink01" }),
    render: async (work, _source, parts) => {
      fs.mkdirSync(path.join(work, "clips"), { recursive: true });
      return parts.map((p) => {
        ctx.rendered.push(p);
        const filePath = path.join(work, "clips", `${p.clipId}.mp4`);
        fs.writeFileSync(filePath, p.clipId);
        return { clipId: p.clipId, filePath };
      });
    },
  });
  ctx.make = () =>
    createChannelWatch({
      dir,
      publicBase: "https://worker.example",
      now: () => ctx.clock,
      segments: ctx.segments,
      client: {
        async callTool(name, args) {
          ctx.calls.push({ name, args });
          if (name === "manypage_list_channels") return { channels: [{ id: "c1", name: "SSC3", isConnected: true }] };
          if (name === "manypage_get_content_calendar") return { posts: [] };
          if (name === "manypage_validate_post") return { isValid: true };
          if (name === "manypage_create_draft") return { draftId: `d${ctx.calls.length}` };
          return { success: true };
        },
      },
      caption: async () => "tidak dipakai untuk part",
      verifyStreaming: async () => true,
      resolveChannelId: async () => CHANNEL_ID,
      fetchImpl: async () => ({
        ok: true,
        text: async () =>
          `<feed>${rss
            .map((id, i) => `<entry><yt:videoId>${id}</yt:videoId><title>${id}</title><published>2026-01-09T1${i}:00:00+00:00</published></entry>`)
            .join("")}</feed>`,
      }),
      produceClips: async () => assert.fail("mode berurutan tidak memakai klip AI"),
    });
  ctx.watch = ctx.make();
  ctx.args = (name) => ctx.calls.filter((c) => c.name === name).map((c) => c.args);
  return ctx;
}

async function start(ctx, extra = {}) {
  const list = await ctx.watch.saveList({ name: "Berurutan", channelId: "c1", cutMode: "sequential", ...extra });
  await ctx.watch.addSources(list.id, { text: "@sumberA" });
  await ctx.watch.setEnabled(list.id, true);
  return list;
}

test("part 3 menit: batas, sisa pendek dibuang, maksimal 60", () => {
  assert.deepEqual(
    splitSegments(550).map((p) => [p.partNumber, p.startSec, p.endSec]),
    [[1, 0, 180], [2, 180, 360], [3, 360, 540], [4, 540, 550]],
  );
  assert.equal(splitSegments(549.9).length, 3);
  assert.equal(splitSegments(360).length, 2);
  assert.equal(splitSegments(5).length, 0);
  assert.equal(splitSegments(0).length, 0);
  assert.equal(splitSegments(100_000).length, 60);
  assert.match(partTitle("x".repeat(200), 13), / - Part 13$/);
  assert.ok(partTitle("x".repeat(200), 13).length <= 80);
});

test("part genap tidak dirender/dijadwalkan; 1, 3, 5 berjarak 60 menit dengan caption lengkap", async () => {
  const ctx = setup({ duration: 900 });
  const list = await start(ctx);
  assert.equal(list.intervalMin, 60);
  assert.equal(DEFAULT_INTERVAL_MIN, 60);
  assert.equal(list.skipEvenParts, true, "default aktif saat mode berurutan");
  assert.equal(list.segmentSeconds, 180);
  assert.equal(list.captionFooter, FOOTER);
  await ctx.watch.runNow();

  assert.deepEqual(ctx.rendered.map((p) => [p.startSec, p.endSec]), [[0, 180], [360, 540], [720, 900]]);
  const drafts = ctx.args("manypage_create_draft");
  assert.deepEqual(drafts.map((d) => d.title), [1, 3, 5].map((n) => `Siaran Panjang - Part ${n}`));
  for (const [i, n] of [1, 3, 5].entries()) {
    assert.equal(drafts[i].caption, `${LINK}\nSiaran Panjang - Part ${n}\n${FOOTER}`);
  }
  const slots = ctx.args("manypage_schedule_post").map((a) => Date.parse(`${a.postTime}+07:00`));
  assert.equal(slots.length, 3);
  assert.deepEqual([slots[1] - slots[0], slots[2] - slots[1]], [3_600_000, 3_600_000]);
  assert.equal(ctx.watch.status().history.length, 3);
  assert.equal(fs.readdirSync(path.join(ctx.dir, "segments")).length, 0, "folder kerja dibersihkan");
});

test("toggle mati: semua part; bertahap 4 per putaran, lanjut setelah restart, video lain menunggu", async () => {
  const ctx = setup({ duration: 180 * 6, rss: ["videopart01", "videopart02"] });
  await start(ctx, { skipEvenParts: false });
  await ctx.watch.runNow();
  assert.equal(ctx.args("manypage_schedule_post").length, 4);
  assert.equal(ctx.analyzed, 1, "video kedua menunggu");
  ctx.watch = ctx.make();
  await ctx.watch.tick();
  const titles = ctx.args("manypage_create_draft").map((d) => d.title);
  // Video pertama tuntas (Part 1-6) dulu, baru video kedua mulai (Part 1-4).
  assert.deepEqual(titles, [1, 2, 3, 4, 5, 6, 1, 2, 3, 4].map((n) => `Siaran Panjang - Part ${n}`));
  assert.equal(ctx.analyzed, 2, "sumber tiap video hanya diunduh sekali");
});

test("toggle dinyalakan di tengah proses: sisa part genap tidak dijadwalkan", async () => {
  const ctx = setup({ duration: 180 * 8 });
  const list = await start(ctx, { skipEvenParts: false });
  await ctx.watch.runNow();
  await ctx.watch.saveList({ id: list.id, skipEvenParts: true });
  await ctx.watch.tick();
  const parts = ctx.args("manypage_create_draft").map((d) => Number(d.title.split("Part ")[1]));
  assert.deepEqual(parts, [1, 2, 3, 4, 5, 7]);
});

test("caption: penutup custom, tanpa link dobel, aturan lama tetap dua baris", () => {
  const custom = composeWatchCaption(LINK, "Judul", `${LINK}\nCek urusstreaming.online`);
  assert.equal(custom, `${LINK}\nJudul\nCek urusstreaming.online`);
  assert.equal(custom.split(LINK).length, 2);
  assert.equal(composeWatchCaption(LINK, "Judul", ""), `${LINK}\nJudul\n${FOOTER}`);
  assert.equal(captionHasWatchLinks(`${LINK}\nJudul`, LINK, FOOTER), false);
  assert.equal(captionHasWatchLinks(`${LINK}\nJudul\n${FOOTER}`, LINK, FOOTER), true);
  assert.equal(captionHasStreamingLink(`${LINK}\nJudul\n${FOOTER}`, LINK), false);
  assert.throws(() => composeWatchCaption("", "Judul", FOOTER), /belum tersedia/);
});

test("daftar lama tanpa field baru: mode AI, toggle mati, penutup default", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seg-old-"));
  fs.writeFileSync(
    path.join(dir, "channel-watch.json"),
    JSON.stringify({ lists: [{ id: "list-0123abcd", name: "Lama", channelId: "c1", intervalMin: 60, sources: [] }], items: [] }),
  );
  const ctx = setup({ dir });
  const [old] = ctx.watch.status().lists;
  assert.deepEqual([old.cutMode, old.skipEvenParts, old.captionFooter, old.targetDuration], ["ai", false, FOOTER, 60]);
  const saved = await ctx.watch.saveList({ id: old.id, name: "Lama" });
  assert.deepEqual([saved.cutMode, saved.skipEvenParts], ["ai", false]);
  await assert.rejects(ctx.watch.saveList({ id: old.id, cutMode: "acak" }), /Mode pemotongan/);
});
