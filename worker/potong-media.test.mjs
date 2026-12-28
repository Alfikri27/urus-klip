import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPotongMediaStore } from "./potong-media.mjs";

test("hold part: hanya job/file valid, menyalin ke media acak", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "potong-media-"));
  const store = createPotongMediaStore({
    dir,
    publicBase: "https://klip.example",
    potongBase: "https://potong.example",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/jobs/job-1")) {
        return new Response(JSON.stringify({ job: { id: "job-1", status: "done", title: "Video", parts: [{ index: 1, filename: "part-001.mp4" }] } }), { status: 200 });
      }
      if (String(url).includes("/parts/part-001.mp4")) return new Response(Buffer.from("mp4data"), { status: 200 });
      return new Response("no", { status: 404 });
    },
  });
  await assert.rejects(store.holdPart({ jobId: "../x", filename: "part-001.mp4" }), /tidak valid/);
  const held = await store.holdPart({ jobId: "job-1", filename: "part-001.mp4" });
  assert.match(held.videoUrl, /^https:\/\/klip\.example\/media\/potong\/[a-f0-9]{32}\.mp4$/);
  assert.equal(held.clipId, "part-001.mp4");
  assert.ok(store.mediaPath(held.mediaName));
  assert.equal(store.removeMedia(held.mediaName), true);
  fs.rmSync(dir, { recursive: true, force: true });
});
