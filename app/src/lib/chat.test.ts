import test from "node:test";
import assert from "node:assert/strict";
import { planChatActions } from "./chat";
import { DEFAULT_SETTINGS } from "./format";
import { pickClipSettings, syncHighlightsWithDrafts } from "./renderSync";

const highlights = [
  { id: "clip-1", title: "Satu", startSec: 0, endSec: 60 },
  { id: "clip-2", title: "Dua", startSec: 60, endSec: 120 },
];
const renderStyle = pickClipSettings(DEFAULT_SETTINGS);
const snap = { highlights, renderStyle, drafts: syncHighlightsWithDrafts({}, highlights, renderStyle), musicIds: [], canRender: true };

test("rencana aksi: pilih eksklusif, rentang, pengaturan, lalu render memakai state baru", () => {
  const plan = planChatActions(snap, [
    { type: "render", clipIds: [] },
    { type: "select_clips", clipIds: ["clip-2"], selected: true, exclusive: true },
    { type: "set_range", clipId: "clip-2", endSec: 90 },
    { type: "update_settings", settings: { ratio: "1:1", targetDuration: 45 } },
  ]);
  assert.deepEqual(plan.renderIds, ["clip-2"]);
  assert.equal(plan.drafts["clip-2"].endText, "01:30");
  assert.equal(plan.drafts["clip-2"].settings.ratio, "1:1");
  assert.equal(plan.form.targetDuration, 45);
  assert.equal(snap.drafts["clip-1"].selected, true, "state asli tidak diubah");
});

test("rencana aksi: analisis baru menunda aksi klip; id asing dilewati", () => {
  const plan = planChatActions(snap, [
    { type: "render", clipIds: [] },
    { type: "analyze", start: true, url: "https://youtu.be/abc" },
  ]);
  assert.equal(plan.startAnalyze, true);
  assert.equal(plan.renderIds, null);
  assert.equal(planChatActions(snap, [{ type: "set_title", clipId: "x", title: "y" }]).lines.length, 0);
});

test("rencana aksi: usulan auto-posting hanya masuk daftar konfirmasi", () => {
  const plan = planChatActions(snap, [
    {
      type: "save_automation_rule",
      name: "Pagi",
      source: "@channel",
      channelName: "Clip SSC1",
      times: ["09:00"],
      clipsPerVideo: 2,
      focusTopics: "waktu",
      targetDuration: 45,
    },
    { type: "set_automation_enabled", name: "Pagi", enabled: false },
  ]);
  assert.equal(plan.automation.length, 2);
  assert.match(plan.lines.join(" "), /nonaktif/);
  assert.match(plan.lines.join(" "), /Jeda/);
  assert.equal(plan.renderIds, null);
});

test("rencana aksi: pemotongan hanya masuk daftar konfirmasi", () => {
  const plan = planChatActions(snap, [
    { type: "potong_analyze", url: "https://youtu.be/dQw4w9WgXcQ" },
    { type: "potong_select_parts", parts: [1, 2] },
    { type: "potong_split", minutesPerPart: 2, resolution: "720" },
    { type: "potong_set_settings", minutesPerPart: 1.5, resolution: "best" },
    { type: "potong_prepare_manypage", parts: [1] },
  ]);
  assert.equal(plan.potong.length, 5);
  assert.match(plan.lines.join(" "), /Potong video/);
  assert.match(plan.lines.join(" "), /1.5 menit/);
  assert.match(plan.lines.join(" "), /belum membuat draft/);
  assert.equal(plan.renderIds, null);
});
