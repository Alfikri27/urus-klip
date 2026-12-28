import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  classifyWatchInput,
  createChannelWatch,
  evaluateAccountHealth,
  inLookbackWindow,
  nextIntervalSlot,
  parseBulkText,
  parseRssFeed,
} from "./channel-watch.mjs";
import { KEY_HEADER, handleAutomation } from "./automation-http.mjs";
import { MIN_LEAD_MS } from "./automation-service.mjs";

const CHANNEL_ID = `UC${"a".repeat(22)}`;
const WRITE_TOOLS = ["manypage_create_draft", "manypage_prepare_schedule", "manypage_schedule_post"];

function rssXml(videos) {
  const entries = videos
    .map(
      (v) => `<entry>
      <yt:videoId>${v.id}</yt:videoId>
      <title>${v.title}</title>
      <published>${v.published}</published>
    </entry>`,
    )
    .join("\n");
  return `<?xml version="1.0"?><feed>${entries}</feed>`;
}

function setup({
  dryRun = false,
  channel = { id: "c1", name: "SSC3", platformType: "tiktok", isConnected: true },
  calendar = { posts: [] },
  fail = {},
  rss = [],
  live = {},
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-")),
} = {}) {
  const ctx = {
    dir,
    calls: [],
    produced: 0,
    clock: Date.parse("2026-01-10T10:00:00+07:00"),
    rss,
    live,
    channel,
    calendar,
  };
  const source = path.join(dir, "source.mp4");
  fs.writeFileSync(source, "0123456789");
  ctx.client = {
    async callTool(name, args) {
      ctx.calls.push({ name, args });
      if (fail[name]) {
        const err = fail[name].shift();
        if (err) throw new Error(err);
      }
      if (name === "manypage_list_channels") return { channels: [ctx.channel] };
      if (name === "manypage_get_content_calendar") return ctx.calendar;
      if (name === "manypage_validate_post") return { isValid: true };
      if (name === "manypage_create_draft") return { draftId: `d${ctx.calls.length}` };
      return { success: true };
    },
  };
  ctx.make = () =>
    createChannelWatch({
      dir,
      mediaDir: path.join(dir, "media"),
      publicBase: "https://worker.example",
      dryRun,
      now: () => ctx.clock,
      client: ctx.client,
      caption: async ({ clipTitle }) => `cap ${clipTitle}`,
      verifyStreaming: async () => true,
      resolveChannelId: async () => CHANNEL_ID,
      listLiveVideos: async () => Object.entries(ctx.live).map(([id, liveStatus]) => ({ id, liveStatus })),
      fetchImpl: async (url) => {
        if (String(url).includes("oembed")) {
          return { ok: true, text: async () => JSON.stringify({ author_url: "https://www.youtube.com/@dariVideo" }) };
        }
        return { ok: true, text: async () => rssXml(ctx.rss) };
      },
      produceClips: async ({ count }) => {
        ctx.produced++;
        return {
          jobId: "klip-w",
          streamingLink: "https://urusstreaming.online/v/tesLink01",
          clips: Array.from({ length: count }, (_, i) => ({ clipId: `clip-${i}`, title: `Klip ${i}`, filePath: source })),
        };
      },
    });
  ctx.watch = ctx.make();
  ctx.count = (name) => ctx.calls.filter((c) => c.name === name).length;
  return ctx;
}

const LIST = {
  name: "SSC3 Berita",
  topic: "berita",
  channelId: "c1",
  lookbackDays: 2,
  intervalMin: 60,
  checkTime: "08:00",
  clipsPerVideo: 1,
  focusTopics: "",
};

async function readyList(ctx, extra = {}) {
  const list = await ctx.watch.saveList({ ...LIST, ...extra });
  await ctx.watch.addSources(list.id, { text: "@sumberA" });
  return list;
}

test("bulk parse: 200+ link, duplikat, invalid, pemisah baris/koma/spasi", async () => {
  const handles = Array.from({ length: 210 }, (_, i) => `@kanal${String(i).padStart(3, "0")}`);
  const text = [
    handles.slice(0, 80).join("\n"),
    handles.slice(80, 160).join(", "),
    handles.slice(160).join(" "),
    "@kanal000",
    "https://evil.example/@x",
    "bukan-link",
    "https://www.youtube.com/watch?v=abcdefghijk",
  ].join("\n");
  const tokens = parseBulkText(text);
  assert.ok(tokens.length >= 210);
  const ctx = setup();
  const list = await ctx.watch.saveList(LIST);
  const result = await ctx.watch.addSources(list.id, { text });
  assert.equal(result.added, 211, "210 handle + 1 video yang channel-nya ter-resolve");
  assert.ok(result.duplicates >= 1);
  assert.ok(result.invalid.length >= 2);
  assert.ok(result.invalid.every((row) => Number.isInteger(row.line) && row.line >= 1));
  assert.equal(classifyWatchInput("@abc").sourceUrl, "https://www.youtube.com/@abc/videos");
  assert.equal(classifyWatchInput(`https://www.youtube.com/channel/${CHANNEL_ID}/shorts`).sourceUrl, `https://www.youtube.com/channel/${CHANNEL_ID}/videos`);
});

test("filter 2 hari: tanpa tanggal atau di luar jendela tidak masuk; live dilewati", async () => {
  const now = Date.parse("2026-01-10T10:00:00+07:00");
  assert.equal(inLookbackWindow(now - 1 * 24 * 60 * 60_000, now, 2), true);
  assert.equal(inLookbackWindow(now - 3 * 24 * 60 * 60_000, now, 2), false);
  assert.equal(inLookbackWindow(null, now, 2), false);
  const parsed = parseRssFeed(
    rssXml([
      { id: "abcdefghijk", title: "Baru", published: "2026-01-09T10:00:00+00:00" },
      { id: "lmnopqrstuv", title: "Lama", published: "2026-01-01T10:00:00+00:00" },
    ]),
  );
  assert.equal(parsed.length, 2);
  assert.ok(parsed[0].publishedMs);

  const ctx = setup({
    rss: [
      { id: "videobaru01", title: "Baru", published: "2026-01-09T12:00:00+00:00" },
      { id: "videolama01", title: "Lama", published: "2026-01-01T12:00:00+00:00" },
      { id: "videolive01", title: "Live", published: "2026-01-10T01:00:00+00:00" },
      { id: "videonodate", title: "TanpaTanggal", published: "" },
    ],
    live: { videolive01: "is_live" },
  });
  const list = await readyList(ctx);
  await ctx.watch.setEnabled(list.id, true);
  await ctx.watch.runNow();
  const videos = ctx.watch.status().history.map((h) => h.video);
  assert.deepEqual(videos, ["Baru"]);
  assert.equal(ctx.produced, 1);
});

test("daftar baru nonaktif; simpan/aktifkan tidak langsung menjadwalkan; anti-dobel", async () => {
  const ctx = setup({
    rss: [{ id: "videobaru02", title: "Baru", published: "2026-01-09T12:00:00+00:00" }],
  });
  const list = await readyList(ctx);
  assert.equal(list.enabled, false);
  await ctx.watch.tick();
  assert.equal(ctx.produced, 0);

  await ctx.watch.setEnabled(list.id, true);
  assert.equal(ctx.produced, 0, "aktifkan tidak langsung memproses");
  await ctx.watch.runNow();
  assert.equal(ctx.produced, 1);
  await ctx.watch.runNow();
  assert.equal(ctx.produced, 1, "video yang sama tidak diproses ulang");

  const other = await ctx.watch.saveList({ ...LIST, name: "SSC3 Cadangan" });
  await ctx.watch.addSources(other.id, { text: "@sumberB" });
  await ctx.watch.setEnabled(other.id, true);
  await ctx.watch.runNow();
  assert.equal(ctx.produced, 1, "akun tujuan sama: anti-dobel lintas daftar");
});

test("interval 60 menit per akun tujuan lintas daftar", async () => {
  const taken = new Set();
  const now = Date.parse("2026-01-10T08:00:00+07:00");
  const a = nextIntervalSlot(taken, 60, now, MIN_LEAD_MS);
  taken.add(a);
  const b = nextIntervalSlot(taken, 60, now, MIN_LEAD_MS);
  assert.equal(Date.parse(`${b}+07:00`) - Date.parse(`${a}+07:00`), 60 * 60_000);

  const ctx = setup({
    rss: [
      { id: "videoaaa001", title: "A", published: "2026-01-09T12:00:00+00:00" },
      { id: "videobbb001", title: "B", published: "2026-01-09T13:00:00+00:00" },
    ],
  });
  const one = await readyList(ctx, { clipsPerVideo: 1 });
  await ctx.watch.setEnabled(one.id, true);
  await ctx.watch.runNow();
  await ctx.watch.runNow();
  const slots = ctx.calls.filter((c) => c.name === "manypage_schedule_post").map((c) => c.args.postTime);
  assert.equal(slots.length, 2);
  assert.equal(Date.parse(`${slots[1]}+07:00`) - Date.parse(`${slots[0]}+07:00`), 60 * 60_000);
});

for (const kasus of [
  {
    name: "terputus",
    channel: { id: "c1", name: "SSC3", platformType: "tiktok", isConnected: false },
    calendar: { posts: [] },
  },
  {
    name: "posted-error",
    channel: { id: "c1", name: "SSC3", platformType: "tiktok", isConnected: true },
    calendar: { posts: [{ status: "posted-error", channelId: "c1", postedAt: "2026-01-09T10:00:00+07:00" }] },
  },
  {
    name: "ManyPage gagal",
    channel: { id: "c1", name: "SSC3", platformType: "tiktok", isConnected: true },
    fail: { manypage_list_channels: Array(20).fill("Brankas MCP membalas HTTP 502.") },
  },
]) {
  test(`gerbang kesehatan: ${kasus.name} => tidak dijadwalkan, status ditahan`, async () => {
    const ctx = setup({
      channel: kasus.channel,
      calendar: kasus.calendar,
      rss: [{ id: "videoheld01", title: "Tahan", published: "2026-01-09T12:00:00+00:00" }],
    });
    const list = await readyList(ctx);
    await ctx.watch.setEnabled(list.id, true);
    if (kasus.fail) ctx.client.callTool = async (name, args) => {
      ctx.calls.push({ name, args });
      const err = kasus.fail[name]?.shift();
      if (err) throw new Error(err);
      if (name === "manypage_list_channels") return { channels: [ctx.channel] };
      if (name === "manypage_get_content_calendar") return ctx.calendar;
      return { success: true };
    };
    await ctx.watch.runNow();
    for (const name of WRITE_TOOLS) assert.equal(ctx.count(name), 0, name);
    assert.equal(ctx.watch.status().history[0].status, "held");
    assert.equal(ctx.produced, 0);
  });
}

test("evaluateAccountHealth memetakan status UI", () => {
  assert.equal(evaluateAccountHealth({ found: true, raw: { isConnected: true }, postedErrors: [] }).label, "Sehat");
  assert.equal(evaluateAccountHealth({ found: true, raw: { isConnected: false } }).label, "Terputus");
  assert.equal(evaluateAccountHealth({ found: true, raw: { isConnected: true, restricted: true } }).label, "Perlu dicek");
  assert.equal(evaluateAccountHealth({ listError: "timeout" }).label, "Tidak diketahui");
});

test("endpoint tulis watch wajib confirmed: true", async () => {
  const ctx = setup();
  const key = "k".repeat(32);
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://x").pathname;
    const r = await handleAutomation({
      req,
      pathname,
      automation: { status: () => ({ ok: true }), channels: async () => [], isRunning: () => false },
      watch: ctx.watch,
      key,
      readJsonBody: async (req2) => {
        const chunks = [];
        for await (const c of req2) chunks.push(c);
        const txt = Buffer.concat(chunks).toString("utf-8").trim();
        return txt ? JSON.parse(txt) : {};
      },
    });
    res.writeHead(r.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { [KEY_HEADER]: key, "Content-Type": "application/json" };
  try {
    assert.equal((await fetch(`${base}/api/automation/watch/status`, { headers })).status, 200);
    assert.equal((await fetch(`${base}/api/automation/watch/lists`, { method: "POST", headers, body: JSON.stringify(LIST) })).status, 400);
    const created = await fetch(`${base}/api/automation/watch/lists`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...LIST, confirmed: true }),
    });
    assert.equal(created.status, 200);
    const body = await created.json();
    assert.equal(body.list.enabled, false);
    assert.equal(
      (await fetch(`${base}/api/automation/watch/run`, { method: "POST", headers, body: JSON.stringify({}) })).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${base}/api/automation/watch/lists/${body.list.id}`, {
          method: "DELETE",
          headers,
          body: JSON.stringify({}),
        })
      ).status,
      400,
    );
  } finally {
    server.close();
  }
});

test("state rusak tidak direset diam-diam; tick tidak berjalan bersamaan", async () => {
  const ctx = setup({
    rss: [{ id: "videobaru03", title: "Baru", published: "2026-01-09T12:00:00+00:00" }],
  });
  const list = await readyList(ctx);
  await ctx.watch.setEnabled(list.id, true);
  const [a, b] = await Promise.all([ctx.watch.runNow(), ctx.watch.runNow()]);
  assert.deepEqual([a.skipped, b.skipped].sort(), [false, true]);
  fs.writeFileSync(path.join(ctx.dir, "channel-watch.json"), "{rusak");
  const broken = ctx.make();
  assert.equal(broken.status().ok, false);
  assert.equal((await broken.tick()).skipped, true);
  await assert.rejects(broken.saveList(LIST), /rusak/);
  assert.equal(fs.readFileSync(path.join(ctx.dir, "channel-watch.json"), "utf-8"), "{rusak");
});
