import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_RETENTION_DAYS,
  getStorageSummary,
  isDeletableJobFile,
  isSafeChildPath,
  loadRetentionSettings,
  resolveSafeJobDir,
  runRetentionCleanup,
  saveRetentionSettings,
  validateRetentionDays,
} from "./retention.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "urus-klip-ret-test-"));
  const jobsDir = path.join(root, "jobs");
  const musicDir = path.join(root, "music");
  const settingsPath = path.join(root, "retention-settings.json");
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.mkdirSync(musicDir, { recursive: true });
  return {
    root,
    jobsDir,
    musicDir,
    settingsPath,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function writeSizedFile(filePath, sizeBytes, mtimeMs) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(sizeBytes, 0x41));
  const dt = new Date(mtimeMs);
  fs.utimesSync(filePath, dt, dt);
}

function createFixtureJob(jobsDir, jobData, files, nowMs) {
  const jobDir = path.join(jobsDir, jobData.id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(jobData, null, 2), "utf-8");
  for (const f of files) {
    const abs = path.join(jobDir, f.relPath);
    const mtime = f.ageDays !== undefined ? nowMs - f.ageDays * DAY_MS : nowMs;
    if (f.text !== undefined) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, f.text, "utf-8");
      const dt = new Date(mtime);
      fs.utimesSync(abs, dt, dt);
    } else {
      writeSizedFile(abs, f.sizeBytes ?? 1024, mtime);
    }
  }
  return jobDir;
}

test("default retention is 7 days and invalid values are rejected", () => {
  const env = makeTempEnv();
  try {
    const initial = loadRetentionSettings(env.settingsPath);
    assert.equal(initial.retentionDays, DEFAULT_RETENTION_DAYS);
    assert.equal(initial.retentionDays, 7);
    assert.equal(initial.lastActiveRetentionDays, 7);

    // Valid values
    for (const valid of [3, 7, 14, 0]) {
      assert.equal(validateRetentionDays(valid), valid);
    }

    // Persist 14 -> 0 (remembers lastActiveRetentionDays = 14)
    const saved14 = saveRetentionSettings(env.settingsPath, { retentionDays: 14 });
    assert.equal(saved14.retentionDays, 14);
    assert.equal(saved14.lastActiveRetentionDays, 14);

    const saved0 = saveRetentionSettings(env.settingsPath, { retentionDays: 0 });
    assert.equal(saved0.retentionDays, 0);
    assert.equal(saved0.lastActiveRetentionDays, 14);

    const reloaded = loadRetentionSettings(env.settingsPath);
    assert.equal(reloaded.retentionDays, 0);
    assert.equal(reloaded.lastActiveRetentionDays, 14);

    // Invalid values rejected
    for (const bad of [-1, 1, 2, 5, 10, 30, 7.5, NaN, null, undefined, "", "abc", true, false, {}, []]) {
      assert.throws(() => validateRetentionDays(bad), /tidak valid/i);
    }
  } finally {
    env.cleanup();
  }
});

test("deletes old video/zip files while preserving newer files, active jobs, and all text/subtitle/thumbnail history", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const jobsMap = new Map();

    // Job 1: old completed job (10 days old) -> videos & zip deleted, history/meta/subtitles/thumbnails kept
    const oldJob = {
      id: "klip-old-done",
      status: "done",
      sourceType: "youtube",
      streamingSaved: true,
      sourceUrl: "https://youtu.be/demo1",
      createdAt: new Date(nowMs - 10 * DAY_MS).toISOString(),
      meta: { title: "Video Lama Selesai", duration: 600 },
      highlights: [{ id: "clip-1", title: "Hook Penting" }],
      renderedClips: [
        { id: "clip-1", fileName: "clip-1_9x16_720p.mp4", thumbnailFileName: "clip-1_thumb.jpg", title: "Hook Penting" },
      ],
    };
    const oldDir = createFixtureJob(
      env.jobsDir,
      oldJob,
      [
        { relPath: "source.mp4", sizeBytes: 500_000, ageDays: 10 },
        { relPath: "upload_raw.mov", sizeBytes: 250_000, ageDays: 10 },
        { relPath: "urus-klip-old.zip", sizeBytes: 100_000, ageDays: 10 },
        { relPath: "clips/clip-1_9x16_720p.mp4", sizeBytes: 300_000, ageDays: 10 },
        { relPath: "clips/clip-1.ass", text: "[Script Info]", ageDays: 10 },
        { relPath: "clips/clip-1_overlay.png", sizeBytes: 4096, ageDays: 10 },
        { relPath: "clips/clip-1_thumb.jpg", sizeBytes: 8192, ageDays: 10 },
        { relPath: "analysis.json", text: "{}", ageDays: 10 },
        { relPath: "transcript.json", text: "[]", ageDays: 10 },
        { relPath: "subs/sub.id.json3", text: "{}", ageDays: 10 },
      ],
      nowMs,
    );
    jobsMap.set(oldJob.id, oldJob);

    // Job 2: recent job (2 days old) -> all files kept
    const freshJob = {
      id: "klip-fresh-done",
      status: "done",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 2 * DAY_MS).toISOString(),
      meta: { title: "Video Baru" },
      renderedClips: [{ id: "clip-1", fileName: "clip-1.mp4", title: "Baru" }],
    };
    const freshDir = createFixtureJob(
      env.jobsDir,
      freshJob,
      [
        { relPath: "source.mp4", sizeBytes: 400_000, ageDays: 2 },
        { relPath: "clips/clip-1.mp4", sizeBytes: 200_000, ageDays: 2 },
      ],
      nowMs,
    );
    jobsMap.set(freshJob.id, freshJob);

    // Job 3: analyzing job with old file -> MUST BE SKIPPED
    const analyzingJob = {
      id: "klip-active-analyzing",
      status: "analyzing",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 15 * DAY_MS).toISOString(),
    };
    const analyzingDir = createFixtureJob(
      env.jobsDir,
      analyzingJob,
      [{ relPath: "source.mp4", sizeBytes: 150_000, ageDays: 15 }],
      nowMs,
    );
    jobsMap.set(analyzingJob.id, analyzingJob);

    // Job 4: rendering job with old file -> MUST BE SKIPPED
    const renderingJob = {
      id: "klip-active-rendering",
      status: "rendering",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 15 * DAY_MS).toISOString(),
    };
    const renderingDir = createFixtureJob(
      env.jobsDir,
      renderingJob,
      [{ relPath: "clips/clip-1.mp4", sizeBytes: 120_000, ageDays: 15 }],
      nowMs,
    );
    jobsMap.set(renderingJob.id, renderingJob);

    // Unrelated music file outside jobsDir -> MUST NEVER BE TOUCHED
    const musicFile = path.join(env.musicDir, "bg-track.mp4");
    writeSizedFile(musicFile, 50_000, nowMs - 30 * DAY_MS);

    // Summary BEFORE cleanup
    const beforeSummary = getStorageSummary({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
    });
    assert.equal(beforeSummary.historyCount, 4);
    assert.equal(beforeSummary.activeFileCount, 8);
    assert.equal(
      beforeSummary.activeBytes,
      500_000 + 250_000 + 100_000 + 300_000 + 400_000 + 200_000 + 150_000 + 120_000,
    );
    assert.equal(beforeSummary.cleanedJobsCount, 0);
    assert.equal(beforeSummary.retentionDays, 7);
    assert.equal(beforeSummary.retentionEnabled, true);

    // Run cleanup (default 7 days)
    const result = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: false,
      nowMs,
    });

    assert.equal(result.ok, true);
    assert.equal(result.deletedFiles, 4);
    assert.equal(result.freedBytes, 500_000 + 250_000 + 100_000 + 300_000);
    assert.equal(result.freedMB, Math.round((result.freedBytes / (1024 * 1024)) * 100) / 100);
    assert.equal(result.cleanedJobs, 1);

    // Verify old video/zip files deleted
    assert.equal(fs.existsSync(path.join(oldDir, "source.mp4")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "upload_raw.mov")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "urus-klip-old.zip")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_9x16_720p.mp4")), false);

    // Verify history/text/subtitle/overlay/thumbnail files PRESERVED
    assert.equal(fs.existsSync(path.join(oldDir, "job.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "analysis.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "transcript.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "subs", "sub.id.json3")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1.ass")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_overlay.png")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_thumb.jpg")), true);

    // Verify job.json & in-memory map updated with fileStatus=expired & filesCleanedAt, job.status untouched
    const diskJob = JSON.parse(fs.readFileSync(path.join(oldDir, "job.json"), "utf-8"));
    assert.equal(diskJob.status, "done");
    assert.equal(diskJob.fileStatus, "expired");
    assert.equal(diskJob.filesCleanedAt, new Date(nowMs).toISOString());
    assert.equal(diskJob.renderedClips[0].fileAvailable, false);
    assert.equal(jobsMap.get("klip-old-done").fileStatus, "expired");
    assert.equal(jobsMap.get("klip-old-done").filesCleanedAt, new Date(nowMs).toISOString());

    // Verify fresh & active jobs untouched
    assert.equal(fs.existsSync(path.join(freshDir, "source.mp4")), true);
    assert.equal(fs.existsSync(path.join(freshDir, "clips", "clip-1.mp4")), true);
    assert.equal(jobsMap.get("klip-fresh-done").fileStatus, undefined);
    assert.equal(fs.existsSync(path.join(analyzingDir, "source.mp4")), true);
    assert.equal(fs.existsSync(path.join(renderingDir, "clips", "clip-1.mp4")), true);
    assert.equal(fs.existsSync(musicFile), true);

    // Summary AFTER cleanup
    const afterSummary = getStorageSummary({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
    });
    assert.equal(afterSummary.historyCount, 4);
    assert.equal(afterSummary.cleanedJobsCount, 1);
    assert.equal(afterSummary.activeFileCount, 4);
    assert.equal(afterSummary.activeBytes, 400_000 + 200_000 + 150_000 + 120_000);
    assert.equal(afterSummary.lastCleanupAt, new Date(nowMs).toISOString());
    assert.equal(afterSummary.lastCleanupResult.deletedFiles, 4);
  } finally {
    env.cleanup();
  }
});

test("retention 0 (disabled) skips auto cleanup, while manual cleanup uses last active retention days", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const jobsMap = new Map();

    // Set retention to 3 then disable (0) -> lastActiveRetentionDays = 3
    saveRetentionSettings(env.settingsPath, { retentionDays: 3 });
    saveRetentionSettings(env.settingsPath, { retentionDays: 0 });

    const job5d = {
      id: "klip-5-days",
      status: "done",
      createdAt: new Date(nowMs - 5 * DAY_MS).toISOString(),
    };
    const jobDir = createFixtureJob(
      env.jobsDir,
      job5d,
      [{ relPath: "source.mp4", sizeBytes: 123_456, ageDays: 5 }],
      nowMs,
    );
    jobsMap.set(job5d.id, job5d);

    // Auto cleanup must NOT delete anything when disabled
    const autoRes = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: false,
      nowMs,
    });
    assert.equal(autoRes.skipped, true);
    assert.equal(autoRes.deletedFiles, 0);
    assert.equal(fs.existsSync(path.join(jobDir, "source.mp4")), true);

    // Manual cleanup uses lastActiveRetentionDays (3) and explains it
    const manualRes = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: true,
      nowMs,
    });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.retentionDaysUsed, 3);
    assert.match(manualRes.note, /nonaktif.*3 hari/i);
    assert.equal(manualRes.deletedFiles, 1);
    assert.equal(manualRes.freedBytes, 123_456);
    assert.equal(manualRes.cleanedJobs, 1);
    assert.equal(fs.existsSync(path.join(jobDir, "source.mp4")), false);
    assert.equal(jobsMap.get("klip-5-days").fileStatus, "expired");
  } finally {
    env.cleanup();
  }
});

test("path security blocks traversal and protects preserved metadata files", () => {
  const env = makeTempEnv();
  try {
    assert.equal(resolveSafeJobDir(env.jobsDir, "../music"), null);
    assert.equal(resolveSafeJobDir(env.jobsDir, "..\\music"), null);
    assert.equal(resolveSafeJobDir(env.jobsDir, "klip-123/../../etc"), null);
    assert.equal(isSafeChildPath(env.jobsDir, env.musicDir), false);
    assert.equal(isSafeChildPath(env.jobsDir, path.join(env.jobsDir, "klip-abc")), true);

    // Never deletable
    assert.equal(isDeletableJobFile("", "job.json"), false);
    assert.equal(isDeletableJobFile("", "analysis.json"), false);
    assert.equal(isDeletableJobFile("", "transcript.json"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1.ass"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1_overlay.png"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1_thumb.jpg"), false);
    assert.equal(isDeletableJobFile("", "source.json"), false);

    // Deletable physical video/zip files
    assert.equal(isDeletableJobFile("", "source.mp4"), true);
    assert.equal(isDeletableJobFile("", "upload_raw.mkv"), true);
    assert.equal(isDeletableJobFile("", "source.part"), true);
    assert.equal(isDeletableJobFile("", "urus-klip-1.zip"), true);
    assert.equal(isDeletableJobFile("clips", "clip-1_9x16_720p.mp4"), true);
    assert.equal(isDeletableJobFile("clips", "temp.tmp"), true);
  } finally {
    env.cleanup();
  }
});
