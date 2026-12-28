import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createManyPageClient, extractToolResult, normalizeChannels, parseMcpResponse } from "./manypage.mjs";
import { createManyPageService } from "./manypage-service.mjs";

const rpc = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"data":[{"id":"a","name":"A","isConnected":true,"secret":"z"}],"paging":{"totalDocs":7}}' }] } };

test("parser MCP: JSON dan SSE menghasilkan data sama", () => {
  const json = parseMcpResponse(JSON.stringify(rpc), "application/json");
  const sse = parseMcpResponse(`: ping\n\nevent: message\ndata: ${JSON.stringify(rpc)}\n\n`, "text/event-stream");
  assert.deepEqual(extractToolResult(json), extractToolResult(sse));
  const ch = normalizeChannels(extractToolResult(sse));
  assert.equal(ch.total, 7);
  assert.deepEqual(ch.channels, [{ id: "a", name: "A", platformType: "", isConnected: true }]);
  assert.throws(() => extractToolResult({ result: { isError: true, content: [{ type: "text", text: "ditolak" }] } }), /ditolak/);
  assert.throws(() => parseMcpResponse("<html>", "text/html"), /JSON/);
});

test("klien: tool di luar daftar ditolak dan token disamarkan dari error", async () => {
  const client = createManyPageClient({
    getConfig: () => ({ configured: true, url: "https://x.invalid/mcp", token: "TOKEN-RAHASIA" }),
    fetchImpl: async () => { throw new Error("gagal TOKEN-RAHASIA"); },
  });
  await assert.rejects(client.callTool("manypage_delete_post"), /tidak diizinkan/);
  await assert.rejects(client.callTool("manypage_list_channels"), (e) => !e.message.includes("TOKEN-RAHASIA"));
});

test("layanan: prepare tidak membuat draft; draft/jadwal wajib confirmed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-mp-"));
  fs.mkdirSync(path.join(dir, "klip-1", "clips"), { recursive: true });
  fs.writeFileSync(path.join(dir, "klip-1", "clips", "a.mp4"), "x");
  const calls = [];
  const held = [];
  const client = {
    callTool: async (name) => {
      calls.push(name);
      if (name === "manypage_list_channels") return { data: [{ id: "c1", name: "C", isConnected: true }] };
      if (name === "manypage_validate_post") return { data: { isValid: true, errors: [] } };
      if (name === "manypage_create_draft") return { data: { id: "d1" } };
      return { data: {} };
    },
  };
  const svc = createManyPageService({
    client,
    jobs: new Map([["klip-1", { id: "klip-1", renderedClips: [{ id: "clip-1", fileName: "a.mp4", title: "Judul" }] }]]),
    jobsDir: dir,
    publicBase: "https://example.com",
    draftsPath: path.join(dir, "drafts.json"),
    holdJobFiles: (id) => held.push(id),
  });
  const base = { jobId: "klip-1", clipId: "clip-1" };
  await svc.prepare({ ...base, channelIds: ["c1"], postTime: "2999-01-01T10:00" });
  await assert.rejects(svc.draft(base), /konfirmasi/);
  await assert.rejects(svc.draft({ ...base, confirmed: "true" }), /konfirmasi/);
  await assert.rejects(svc.schedule({ draftId: "d1", channelIds: ["c1"], postTime: "2999-01-01T10:00" }), /konfirmasi/);
  assert.ok(!calls.includes("manypage_create_draft") && !calls.includes("manypage_schedule_post"));
  assert.deepEqual(held, ["klip-1"]);

  assert.equal((await svc.draft({ ...base, confirmed: true })).draftId, "d1");
  assert.ok(!calls.includes("manypage_schedule_post"));
  const sched = { confirmed: true, channelIds: ["c1"], postTime: "2999-01-01T10:00" };
  await assert.rejects(svc.schedule({ ...sched, draftId: "asing" }), /Urus Klip/);
  await assert.rejects(svc.schedule({ ...sched, draftId: "d1", postTime: "2000-01-01T10:00" }), /masa depan/);
  assert.equal((await svc.schedule({ ...sched, draftId: "d1" })).scheduled, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("layanan: part Urus Potong disalin lalu divalidasi tanpa draft", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-mp-potong-"));
  const calls = [];
  const client = {
    callTool: async (name) => {
      calls.push(name);
      if (name === "manypage_list_channels") return { data: [{ id: "c1", name: "C", isConnected: true }] };
      if (name === "manypage_validate_post") return { data: { isValid: true, errors: [] } };
      return { data: {} };
    },
  };
  const potongMedia = {
    holdPart: async () => ({
      jobId: "job-1",
      clipId: "part-001.mp4",
      fileName: "part-001.mp4",
      mediaName: "abcd.mp4",
      title: "Video — Part 1",
      videoUrl: "https://klip.example/media/potong/abcd.mp4",
      size: 12,
    }),
    removeMedia: () => true,
  };
  const svc = createManyPageService({
    client,
    jobs: new Map(),
    jobsDir: dir,
    publicBase: "https://klip.example",
    draftsPath: path.join(dir, "drafts.json"),
    holdJobFiles: () => false,
    potongMedia,
  });
  const prepared = await svc.prepare({ source: "potong", jobId: "job-1", filename: "part-001.mp4", caption: "Halo", channelIds: [] });
  assert.equal(prepared.filesHeld, true);
  assert.equal(prepared.summary.videoUrl, "https://klip.example/media/potong/abcd.mp4");
  assert.ok(!calls.includes("manypage_create_draft"));
  fs.rmSync(dir, { recursive: true, force: true });
});

const YT_LINK = "https://urusstreaming.online/v/aaa111bbb2";

function youtubeManual({ caption, streamingLink = YT_LINK, youtubeRequired, postCaption } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-mp-yt-"));
  fs.mkdirSync(path.join(dir, "klip-yt", "clips"), { recursive: true });
  fs.writeFileSync(path.join(dir, "klip-yt", "clips", "a.mp4"), "x");
  const calls = [];
  const job = {
    id: "klip-yt",
    sourceType: "youtube",
    sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    streamingLink,
    streamingSaved: true,
    renderedClips: [{ id: "clip-1", fileName: "a.mp4", title: "Judul", postCaption: postCaption || `${YT_LINK}\nJudul singkat` }],
  };
  const svc = createManyPageService({
    client: {
      callTool: async (name) => {
        calls.push(name);
        if (name === "manypage_list_channels") return { data: [{ id: "c1", name: "C", isConnected: true }] };
        if (name === "manypage_validate_post") return { data: { isValid: true, errors: [] } };
        if (name === "manypage_create_draft") return { data: { id: "d-yt" } };
        return { data: {} };
      },
    },
    jobs: new Map([["klip-yt", job]]),
    jobsDir: dir,
    publicBase: "https://example.com",
    draftsPath: path.join(dir, "drafts.json"),
    holdJobFiles: () => true,
    ensureStreaming: async () => ({ link: streamingLink }),
    verifyStreaming: async () => true,
    makeClipTitle: async () => "Judul singkat",
  });
  return { dir, calls, svc, job, draftsPath: path.join(dir, "drafts.json"), caption };
}

test("jadwal manual YouTube: draft dengan link di baris pertama boleh dijadwalkan (mock)", async () => {
  const ctx = youtubeManual();
  await ctx.svc.draft({ jobId: "klip-yt", clipId: "clip-1", confirmed: true, caption: `${YT_LINK}\nJudul singkat` });
  const res = await ctx.svc.schedule({ draftId: "d-yt", channelIds: ["c1"], postTime: "2999-01-01T10:00", confirmed: true });
  assert.equal(res.scheduled, true);
  assert.ok(ctx.calls.includes("manypage_schedule_post"));
  fs.rmSync(ctx.dir, { recursive: true, force: true });
});

test("jadwal manual YouTube: draft lama tanpa link di baris pertama ditahan", async () => {
  const ctx = youtubeManual({ postCaption: "Judul lama tanpa link" });
  fs.writeFileSync(ctx.draftsPath, JSON.stringify([{
    draftId: "d-old",
    jobId: "klip-yt",
    clipId: "clip-1",
    fileName: "a.mp4",
    createdAt: new Date().toISOString(),
  }]));
  await assert.rejects(
    ctx.svc.schedule({ draftId: "d-old", channelIds: ["c1"], postTime: "2999-01-01T10:00", confirmed: true }),
    /baris pertama/,
  );
  assert.equal(ctx.calls.includes("manypage_prepare_schedule"), false);
  assert.equal(ctx.calls.includes("manypage_schedule_post"), false);
  fs.rmSync(ctx.dir, { recursive: true, force: true });
});

test("jadwal manual YouTube: caption draft yang diubah tanpa link ditahan", async () => {
  const ctx = youtubeManual();
  await ctx.svc.draft({ jobId: "klip-yt", clipId: "clip-1", confirmed: true, caption: `${YT_LINK}\nJudul singkat` });
  const drafts = JSON.parse(fs.readFileSync(ctx.draftsPath, "utf-8"));
  drafts[0].caption = "Judul diubah tanpa link";
  fs.writeFileSync(ctx.draftsPath, JSON.stringify(drafts));
  await assert.rejects(
    ctx.svc.schedule({ draftId: "d-yt", channelIds: ["c1"], postTime: "2999-01-01T10:00", confirmed: true }),
    /baris pertama/,
  );
  assert.equal(ctx.calls.includes("manypage_schedule_post"), false);
  fs.rmSync(ctx.dir, { recursive: true, force: true });
});
