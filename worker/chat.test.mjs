import test from "node:test";
import assert from "node:assert/strict";
import { parseChatReply, runChat } from "./chat.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordGeminiUsage, summarizeGeminiUsage } from "./gemini-usage.mjs";

test("parser: aksi valid lolos, aksi asing & nilai ngawur dibuang", () => {
  const r = parseChatReply(
    "```json\n" +
      JSON.stringify({
        reply: "Siap",
        actions: [
          { type: "delete_job", jobId: "x" },
          { type: "select_clips", clipIds: ["clip-1"], selected: false },
          { type: "set_range", clipId: "clip-1", startSec: 50, endSec: 10 },
          { type: "update_settings", settings: { ratio: "2:3", targetDuration: 9999, geminiApiKey: "x", frameColor: "red" } },
          { type: "render" },
        ],
      }) +
      "\n```"
  );
  assert.deepEqual(r.actions, [
    { type: "select_clips", clipIds: ["clip-1"], selected: false, exclusive: false },
    { type: "update_settings", settings: { targetDuration: 300 } },
    { type: "render", clipIds: [] },
  ]);
});

test("parser: aksi potong divalidasi", () => {
  const r = parseChatReply(
    JSON.stringify({
      reply: "Siap potong",
      actions: [
        { type: "potong_analyze", url: "https://youtu.be/dQw4w9WgXcQ" },
        { type: "potong_select_parts", parts: [1, 2, 0, "x"] },
        { type: "potong_split", minutesPerPart: 2, resolution: "720p" },
        { type: "potong_set_settings", resolution: "999" },
        { type: "potong_prepare_manypage", parts: [1], caption: "Halo" },
        { type: "delete_job", jobId: "x" },
      ],
    }),
  );
  assert.deepEqual(r.actions, [
    { type: "potong_analyze", url: "https://youtu.be/dQw4w9WgXcQ" },
    { type: "potong_select_parts", parts: [1, 2] },
    { type: "potong_split", minutesPerPart: 2, resolution: "720" },
    { type: "potong_prepare_manypage", parts: [1], caption: "Halo" },
  ]);
});

test("parser: JSON rusak melempar pesan jelas", () => {
  assert.throws(() => parseChatReply("maaf, bukan json"), /JSON/);
});

test("parser: aksi auto-posting divalidasi ketat", () => {
  const r = parseChatReply(
    JSON.stringify({
      reply: "Usul",
      actions: [
        { type: "save_automation_rule", name: "Pagi", source: "@abc", channelName: "Clip", times: ["09:00", "99:00"], clipsPerVideo: 2, targetDuration: 45 },
        { type: "save_automation_rule", name: "X" },
        { type: "set_automation_enabled", id: "rule-12ab34cd", enabled: false },
        { type: "set_automation_enabled", id: "bukan", enabled: true },
        { type: "set_automation_enabled", name: "Pagi", enabled: "ya" },
      ],
    }),
  );
  assert.deepEqual(r.actions, [
    {
      type: "save_automation_rule",
      name: "Pagi",
      source: "@abc",
      channelName: "Clip",
      times: ["09:00"],
      clipsPerVideo: 2,
      targetDuration: 45,
    },
    { type: "set_automation_enabled", enabled: false, id: "rule-12ab34cd" },
  ]);
});

test("runChat: error Gemini tidak membocorkan key", async () => {
  const config = { apiKey: "KUNCI-RAHASIA-123", aiEnabled: true, aiModel: "gemini-x" };
  const fetchImpl = async () => new Response("KUNCI-RAHASIA-123 invalid", { status: 403 });
  await assert.rejects(runChat({ config, message: "halo", fetchImpl }), (e) => /403/.test(e.message) && !e.message.includes("RAHASIA"));
  await assert.rejects(runChat({ config: { apiKey: "" }, message: "halo" }), /API Key/);
});

test("runChat: mencatat usageMetadata dan tidak mencatat tanpa angka", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-usage-"));
  const file = path.join(dir, "gemini-usage.json");
  const config = { apiKey: "KUNCI", aiEnabled: true, aiModel: "gemini-3.5-flash-lite" };
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: "Halo", actions: [] }) }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 },
      }),
      { status: 200 },
    );
  const result = await runChat({
    config,
    message: "status token?",
    fetchImpl,
    onUsage: (data, model) => recordGeminiUsage(file, data, { source: "chat", model }),
  });
  assert.equal(result.reply, "Halo");
  const sum = summarizeGeminiUsage(file);
  assert.equal(sum.calls, 1);
  assert.equal(sum.tokens.total, 28);
  assert.equal(sum.bySource.find((row) => row.source === "chat").calls, 1);
});
