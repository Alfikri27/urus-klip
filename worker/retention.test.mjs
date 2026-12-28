import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLEANUP_INTERVAL_MS,
  DEFAULT_RETENTION_MINUTES,
  formatRetentionDuration,
  getStorageSummary,
  isDeletableJobFile,
  isProtectedActiveJob,
  isSafeChildPath,
  loadRetentionSettings,
  minutesFromUnit,
  resolveRetentionMinutesFromPayload,
  resolveSafeJobDir,
  runRetentionCleanup,
  saveRetentionSettings,
  validateRetentionMinutes,
} from "./retention.mjs";

const MINUTE_MS = 60 * 1000;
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

function fileAgeMs(file, nowMs) {
  if (file.ageMinutes !== undefined) return nowMs - file.ageMinutes * MINUTE_MS;
  if (file.ageDays !== undefined) return nowMs - file.ageDays * DAY_MS;
  return nowMs;
}

function createFixtureJob(jobsDir, jobData, files, nowMs) {
  const jobDir = path.join(jobsDir, jobData.id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(jobData, null, 2), "utf-8");
  for (const f of files) {
    const abs = path.join(jobDir, f.relPath);
    const mtime = fileAgeMs(f, nowMs);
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

test("default retention is 10 minutes, cleanup interval is 2 minutes, and custom minutes are accepted", () => {
  const env = makeTempEnv();
  try {
    assert.equal(DEFAULT_RETENTION_MINUTES, 10);
    assert.equal(CLEANUP_INTERVAL_MS, 2 * 60 * 1000);

    const initial = loadRetentionSettings(env.settingsPath);
    assert.equal(initial.retentionMinutes, 10);
    assert.equal(initial.lastActiveRetentionMinutes, 10);

    assert.equal(validateRetentionMinutes(10), 10);
    assert.equal(validateRetentionMinutes(45), 45);
    assert.equal(validateRetentionMinutes(0), 0);
    assert.equal(validateRetentionMinutes("120"), 120);

    const savedCustom = saveRetentionSettings(env.settingsPath, { retentionMinutes: 45 });
    assert.equal(savedCustom.retentionMinutes, 45);
    assert.equal(savedCustom.lastActiveRetentionMinutes, 45);

    const saved0 = saveRetentionSettings(env.settingsPath, { retentionMinutes: 0 });
    assert.equal(saved0.retentionMinutes, 0);
    assert.equal(saved0.lastActiveRetentionMinutes, 45);

    const reloaded = loadRetentionSettings(env.settingsPath);
    assert.equal(reloaded.retentionMinutes, 0);
    assert.equal(reloaded.lastActiveRetentionMinutes, 45);

    for (const bad of [-1, 7.5, NaN, null, undefined, "", "abc", true, false, {}, []]) {
      assert.throws(() => validateRetentionMinutes(bad), /tidak valid|negatif|nonaktif/i);
    }
    assert.throws(() => validateRetentionMinutes(-3), /negatif/i);

    assert.equal(resolveRetentionMinutesFromPayload({ retentionMinutes: 90 }), 90);
    assert.equal(resolveRetentionMinutesFromPayload({ retentionDays: 7 }), 10080);
    assert.throws(() => resolveRetentionMinutesFromPayload({}), /retentionMinutes/i);
  } finally {
    env.cleanup();
  }
});

test("legacy 7-day settings migrate once to 10 minutes, then 7 days can be saved again", () => {
  const env = makeTempEnv();
  try {
    fs.writeFileSync(
      env.settingsPath,
      JSON.stringify(
        {
          retentionDays: 7,
          lastActiveRetentionDays: 7,
          lastCleanupAt: null,
          lastCleanupResult: null,
          updatedAt: "2026-12-28T07:13:14.226Z",
        },
        null,
        2,
      ),
      "utf-8",
    );

    const migrated = loadRetentionSettings(env.settingsPath);
    assert.equal(migrated.retentionMinutes, 10);
    assert.equal(migrated.lastActiveRetentionMinutes, 10);
    assert.equal(migrated.retentionUnit, "minutes");

    const persisted = JSON.parse(fs.readFileSync(env.settingsPath, "utf-8"));
    assert.equal(persisted.retentionMinutes, 10);

    const savedWeek = saveRetentionSettings(env.settingsPath, { retentionMinutes: 7 * 24 * 60 });
    assert.equal(savedWeek.retentionMinutes, 10080);

    const reloaded = loadRetentionSettings(env.settingsPath);
    assert.equal(reloaded.retentionMinutes, 10080);
    assert.equal(formatRetentionDuration(reloaded.retentionMinutes), "7 hari");

    const again = loadRetentionSettings(env.settingsPath);
    assert.equal(again.retentionMinutes, 10080);
  } finally {
    env.cleanup();
  }
});

test("minute hour day conversion and natural duration labels", () => {
  assert.equal(minutesFromUnit(10, "minutes"), 10);
  assert.equal(minutesFromUnit(1, "hours"), 60);
  assert.equal(minutesFromUnit(24, "jam"), 1440);
  assert.equal(minutesFromUnit(3, "days"), 4320);
  assert.equal(minutesFromUnit(7, "hari"), 10080);
  assert.throws(() => minutesFromUnit(0, "minutes"), /positif/i);
  assert.throws(() => minutesFromUnit(2, "weeks"), /satuan/i);

  assert.equal(formatRetentionDuration(10), "10 menit");
  assert.equal(formatRetentionDuration(30), "30 menit");
  assert.equal(formatRetentionDuration(60), "1 jam");
  assert.equal(formatRetentionDuration(1440), "24 jam");
  assert.equal(formatRetentionDuration(4320), "3 hari");
  assert.equal(formatRetentionDuration(10080), "7 hari");
  assert.equal(formatRetentionDuration(45), "45 menit");
  assert.equal(formatRetentionDuration(0), "Nonaktif");
});

test("deletes videos aged >= 10 minutes while preserving newer files, history, and active jobs", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const jobsMap = new Map();

    const oldJob = {
      id: "klip-old-done",
      status: "done",
      sourceType: "youtube",
      streamingSaved: true,
      sourceUrl: "https://youtu.be/demo1",
      createdAt: new Date(nowMs - 20 * MINUTE_MS).toISOString(),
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
        { relPath: "source.mp4", sizeBytes: 500_000, ageMinutes: 20 },
        { relPath: "upload_raw.mov", sizeBytes: 250_000, ageMinutes: 20 },
        { relPath: "urus-klip-old.zip", sizeBytes: 100_000, ageMinutes: 20 },
        { relPath: "clips/clip-1_9x16_720p.mp4", sizeBytes: 300_000, ageMinutes: 20 },
        { relPath: "clips/clip-1.ass", text: "[Script Info]", ageMinutes: 20 },
        { relPath: "clips/clip-1_overlay.png", sizeBytes: 4096, ageMinutes: 20 },
        { relPath: "clips/clip-1_thumb.jpg", sizeBytes: 8192, ageMinutes: 20 },
        { relPath: "analysis.json", text: "{}", ageMinutes: 20 },
        { relPath: "transcript.json", text: "[]", ageMinutes: 20 },
        { relPath: "subs/sub.id.json3", text: "{}", ageMinutes: 20 },
      ],
      nowMs,
    );
    jobsMap.set(oldJob.id, oldJob);

    const freshJob = {
      id: "klip-fresh-done",
      status: "done",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 5 * MINUTE_MS).toISOString(),
      meta: { title: "Video Baru" },
      renderedClips: [{ id: "clip-1", fileName: "clip-1.mp4", title: "Baru" }],
    };
    const freshDir = createFixtureJob(
      env.jobsDir,
      freshJob,
      [
        { relPath: "source.mp4", sizeBytes: 400_000, ageMinutes: 5 },
        { relPath: "clips/clip-1.mp4", sizeBytes: 200_000, ageMinutes: 5 },
      ],
      nowMs,
    );
    jobsMap.set(freshJob.id, freshJob);

    const analyzingJob = {
      id: "klip-active-analyzing",
      status: "analyzing",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 40 * MINUTE_MS).toISOString(),
    };
    const analyzingDir = createFixtureJob(
      env.jobsDir,
      analyzingJob,
      [{ relPath: "source.mp4", sizeBytes: 150_000, ageMinutes: 40 }],
      nowMs,
    );
    jobsMap.set(analyzingJob.id, analyzingJob);

    const renderingJob = {
      id: "klip-active-rendering",
      status: "rendering",
      sourceType: "youtube",
      createdAt: new Date(nowMs - 40 * MINUTE_MS).toISOString(),
    };
    const renderingDir = createFixtureJob(
      env.jobsDir,
      renderingJob,
      [{ relPath: "clips/clip-1.mp4", sizeBytes: 120_000, ageMinutes: 40 }],
      nowMs,
    );
    jobsMap.set(renderingJob.id, renderingJob);

    const musicFile = path.join(env.musicDir, "bg-track.mp4");
    writeSizedFile(musicFile, 50_000, nowMs - 30 * DAY_MS);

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
    assert.equal(beforeSummary.retentionMinutes, 10);
    assert.equal(beforeSummary.retentionEnabled, true);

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
    assert.equal(result.retentionMinutesUsed, 10);

    assert.equal(fs.existsSync(path.join(oldDir, "source.mp4")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "upload_raw.mov")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "urus-klip-old.zip")), false);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_9x16_720p.mp4")), false);

    assert.equal(fs.existsSync(path.join(oldDir, "job.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "analysis.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "transcript.json")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "subs", "sub.id.json3")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1.ass")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_overlay.png")), true);
    assert.equal(fs.existsSync(path.join(oldDir, "clips", "clip-1_thumb.jpg")), true);

    const diskJob = JSON.parse(fs.readFileSync(path.join(oldDir, "job.json"), "utf-8"));
    assert.equal(diskJob.status, "done");
    assert.equal(diskJob.fileStatus, "expired");
    assert.equal(diskJob.filesCleanedAt, new Date(nowMs).toISOString());
    assert.equal(diskJob.renderedClips[0].fileAvailable, false);
    assert.equal(jobsMap.get("klip-old-done").fileStatus, "expired");
    assert.equal(jobsMap.get("klip-old-done").filesCleanedAt, new Date(nowMs).toISOString());

    assert.equal(fs.existsSync(path.join(freshDir, "source.mp4")), true);
    assert.equal(fs.existsSync(path.join(freshDir, "clips", "clip-1.mp4")), true);
    assert.equal(jobsMap.get("klip-fresh-done").fileStatus, undefined);
    assert.equal(fs.existsSync(path.join(analyzingDir, "source.mp4")), true);
    assert.equal(fs.existsSync(path.join(renderingDir, "clips", "clip-1.mp4")), true);
    assert.equal(fs.existsSync(musicFile), true);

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

test("never deletes files from queued, downloading, transcribing, analyzing, rendering, or uploading jobs", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const jobsMap = new Map();
    const protectedJobs = [
      { id: "klip-queued", status: "queued" },
      { id: "klip-downloading", status: "downloading" },
      { id: "klip-transcribing", status: "transcribing" },
      { id: "klip-analyzing", status: "analyzing" },
      { id: "klip-rendering", status: "rendering" },
      { id: "klip-uploading", status: "uploading" },
    ];

    for (const job of protectedJobs) {
      createFixtureJob(
        env.jobsDir,
        job,
        [{ relPath: "source.mp4", sizeBytes: 10_000, ageMinutes: 40 }],
        nowMs,
      );
      jobsMap.set(job.id, job);
      assert.equal(isProtectedActiveJob(job), true);
    }

    const doneJob = { id: "klip-done-old", status: "done" };
    const doneDir = createFixtureJob(
      env.jobsDir,
      doneJob,
      [{ relPath: "source.mp4", sizeBytes: 11_000, ageMinutes: 40 }],
      nowMs,
    );
    jobsMap.set(doneJob.id, doneJob);
    assert.equal(isProtectedActiveJob(doneJob), false);

    const autoRes = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: false,
      nowMs,
    });
    assert.equal(autoRes.deletedFiles, 1);
    assert.equal(fs.existsSync(path.join(doneDir, "source.mp4")), false);

    for (const job of protectedJobs) {
      assert.equal(fs.existsSync(path.join(env.jobsDir, job.id, "source.mp4")), true, job.id);
    }

    const manualRes = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: true,
      nowMs,
    });
    assert.equal(manualRes.deletedFiles, 0);
    for (const job of protectedJobs) {
      assert.equal(fs.existsSync(path.join(env.jobsDir, job.id, "source.mp4")), true, `manual ${job.id}`);
    }
  } finally {
    env.cleanup();
  }
});

test("completed job with filesHeld=true is still cleaned after 10 minutes", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const heldJob = {
      id: "klip-held-done",
      status: "done",
      filesHeld: true,
      downloadState: "pending",
    };
    const heldDir = createFixtureJob(
      env.jobsDir,
      heldJob,
      [{ relPath: "source.mp4", sizeBytes: 12_000, ageMinutes: 10 }],
      nowMs,
    );
    const staleDownloadJob = {
      id: "klip-stale-download-state",
      status: "done",
      downloadState: "downloading",
    };
    const staleDir = createFixtureJob(
      env.jobsDir,
      staleDownloadJob,
      [{ relPath: "clips/clip-1.mp4", sizeBytes: 8_000, ageMinutes: 15 }],
      nowMs,
    );

    assert.equal(isProtectedActiveJob(heldJob), false);
    assert.equal(isProtectedActiveJob(staleDownloadJob), false);

    const result = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap: new Map([
        [heldJob.id, heldJob],
        [staleDownloadJob.id, staleDownloadJob],
      ]),
      manual: false,
      nowMs,
    });

    assert.equal(result.deletedFiles, 2);
    assert.equal(fs.existsSync(path.join(heldDir, "source.mp4")), false);
    assert.equal(fs.existsSync(path.join(staleDir, "clips", "clip-1.mp4")), false);
    assert.equal(fs.existsSync(path.join(heldDir, "job.json")), true);
  } finally {
    env.cleanup();
  }
});

test("in-memory active transfer is skipped, leftover downloadState is not", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const liveJob = { id: "klip-live-transfer", status: "done" };
    const liveDir = createFixtureJob(
      env.jobsDir,
      liveJob,
      [{ relPath: "source.mp4", sizeBytes: 9_000, ageMinutes: 20 }],
      nowMs,
    );

    const skipped = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap: new Map([[liveJob.id, liveJob]]),
      manual: false,
      nowMs,
      isTransferActive: (id) => id === "klip-live-transfer",
    });
    assert.equal(skipped.deletedFiles, 0);
    assert.equal(fs.existsSync(path.join(liveDir, "source.mp4")), true);

    const cleaned = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap: new Map([[liveJob.id, liveJob]]),
      manual: true,
      nowMs,
      isTransferActive: () => false,
    });
    assert.equal(cleaned.deletedFiles, 1);
    assert.equal(fs.existsSync(path.join(liveDir, "source.mp4")), false);
  } finally {
    env.cleanup();
  }
});

test("retention 0 (disabled) skips auto cleanup, while manual cleanup uses last active retention minutes", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const jobsMap = new Map();

    saveRetentionSettings(env.settingsPath, { retentionMinutes: 30 });
    saveRetentionSettings(env.settingsPath, { retentionMinutes: 0 });

    const jobOld = {
      id: "klip-40-min",
      status: "done",
      createdAt: new Date(nowMs - 40 * MINUTE_MS).toISOString(),
    };
    const jobDir = createFixtureJob(
      env.jobsDir,
      jobOld,
      [{ relPath: "source.mp4", sizeBytes: 123_456, ageMinutes: 40 }],
      nowMs,
    );
    jobsMap.set(jobOld.id, jobOld);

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

    const manualRes = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap,
      manual: true,
      nowMs,
    });
    assert.equal(manualRes.ok, true);
    assert.equal(manualRes.retentionMinutesUsed, 30);
    assert.match(manualRes.note, /nonaktif.*30 menit/i);
    assert.equal(manualRes.deletedFiles, 1);
    assert.equal(manualRes.freedBytes, 123_456);
    assert.equal(manualRes.cleanedJobs, 1);
    assert.equal(fs.existsSync(path.join(jobDir, "source.mp4")), false);
    assert.equal(jobsMap.get("klip-40-min").fileStatus, "expired");
  } finally {
    env.cleanup();
  }
});

test("custom retention of 45 minutes deletes older files and keeps newer ones", () => {
  const env = makeTempEnv();
  try {
    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    saveRetentionSettings(env.settingsPath, { retentionMinutes: 45 });

    const oldJob = { id: "klip-custom-old", status: "done" };
    const oldDir = createFixtureJob(
      env.jobsDir,
      oldJob,
      [{ relPath: "source.mp4", sizeBytes: 2000, ageMinutes: 45 }],
      nowMs,
    );
    const freshJob = { id: "klip-custom-fresh", status: "done" };
    const freshDir = createFixtureJob(
      env.jobsDir,
      freshJob,
      [{ relPath: "source.mp4", sizeBytes: 2000, ageMinutes: 20 }],
      nowMs,
    );

    const result = runRetentionCleanup({
      jobsDir: env.jobsDir,
      settingsPath: env.settingsPath,
      jobsMap: new Map([
        [oldJob.id, oldJob],
        [freshJob.id, freshJob],
      ]),
      manual: false,
      nowMs,
    });
    assert.equal(result.retentionMinutesUsed, 45);
    assert.equal(result.deletedFiles, 1);
    assert.equal(fs.existsSync(path.join(oldDir, "source.mp4")), false);
    assert.equal(fs.existsSync(path.join(freshDir, "source.mp4")), true);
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

    assert.equal(isDeletableJobFile("", "job.json"), false);
    assert.equal(isDeletableJobFile("", "analysis.json"), false);
    assert.equal(isDeletableJobFile("", "transcript.json"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1.ass"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1_overlay.png"), false);
    assert.equal(isDeletableJobFile("clips", "clip-1_thumb.jpg"), false);
    assert.equal(isDeletableJobFile("", "source.json"), false);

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
