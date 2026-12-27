import test from "node:test";
import assert from "node:assert/strict";
import { parseChatReply, runChat } from "./chat.mjs";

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

test("parser: JSON rusak melempar pesan jelas", () => {
  assert.throws(() => parseChatReply("maaf, bukan json"), /JSON/);
});

test("runChat: error Gemini tidak membocorkan key", async () => {
  const config = { apiKey: "KUNCI-RAHASIA-123", aiEnabled: true, aiModel: "gemini-x" };
  const fetchImpl = async () => new Response("KUNCI-RAHASIA-123 invalid", { status: 403 });
  await assert.rejects(runChat({ config, message: "halo", fetchImpl }), (e) => /403/.test(e.message) && !e.message.includes("RAHASIA"));
  await assert.rejects(runChat({ config: { apiKey: "" }, message: "halo" }), /API Key/);
});
