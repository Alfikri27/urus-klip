import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAutoExpire, resolveDownloadTtlMs, DEFAULT_DOWNLOAD_TTL_MS } from "./auto-expire.mjs";

function makeEnv(ttlMs = 60000) {
  const jobsDir = fs.mkdtempSync(path.join(os.tmpdir(), "urus-klip-expire-"));
  const jobs = new Map();
  let clock = 1_000_000;
  const timers = new Map();
  let seq = 0;
  const saveJob = (job) => {
    const dir = path.join(jobsDir, job.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job, null, 2));
    jobs.set(job.id, job);
  };
  const opts = {
    jobs,
    jobsDir,
    saveJob,
    ttlMs,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: clock + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  };
  function advance(ms) {
    const target = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = Math.max(clock, due[1].at);
      due[1].fn();
    }
    clock = target;
  }
  function addJob(id, clipNames, { flag = true, auto } = {}) {
    const dir = path.join(jobsDir, id, "clips");
    fs.mkdirSync(dir, { recursive: true });
    for (const n of clipNames) fs.writeFileSync(path.join(dir, n), "video");
    const job = {
      id,
      status: "done",
      renderedClips: clipNames.map((n, i) => ({ id: `c${i}`, fileName: n, fileAvailable: true })),
    };
    saveJob(job);
    if (flag) (auto || makeAuto()).markRenderDone(job);
    return job;
  }
  let _auto = null;
  function makeAuto() {
    if (!_auto) _auto = createAutoExpire(opts);
    return _auto;
  }
  return { jobsDir, jobs, opts, advance, addJob, auto: makeAuto, timers, now: () => clock };
}

const exists = (env, id) => fs.existsSync(path.join(env.jobsDir, id));

test("TTL default 60000 dan override env", () => {
  assert.equal(resolveDownloadTtlMs({}), DEFAULT_DOWNLOAD_TTL_MS);
  assert.equal(DEFAULT_DOWNLOAD_TTL_MS, 60000);
  assert.equal(resolveDownloadTtlMs({ URUS_KLIP_DOWNLOAD_TTL_MS: "250" }), 250);
  assert.equal(resolveDownloadTtlMs({ URUS_KLIP_DOWNLOAD_TTL_MS: "abc" }), 60000);
});

test("job baru done tanpa unduh dihapus setelah 60 detik (file + job.json + registry)", () => {
  const env = makeEnv();
  const job = env.addJob("klip-new", ["a.mp4"]);
  assert.equal(job.autoDeleteAfterDownload, true);
  assert.ok(job.downloadDeadlineAt);
  const saved = JSON.parse(fs.readFileSync(path.join(env.jobsDir, "klip-new", "job.json"), "utf-8"));
  assert.equal(saved.autoDeleteAfterDownload, true);
  env.advance(59000);
  assert.ok(exists(env, "klip-new"));
  env.advance(1500);
  assert.equal(exists(env, "klip-new"), false);
  assert.equal(env.jobs.has("klip-new"), false);
});

test("job lama tanpa flag tidak pernah dihapus (termasuk setelah restore)", () => {
  const env = makeEnv();
  env.addJob("klip-old", ["a.mp4"], { flag: false });
  const auto = env.auto();
  assert.equal(auto.restore(), 0);
  assert.equal(auto.fire("klip-old"), false);
  env.advance(10 * 60 * 1000);
  assert.ok(exists(env, "klip-old"));
  assert.ok(env.jobs.has("klip-old"));
  // intent pada job lama tidak berefek
  assert.equal(auto.downloadIntent("klip-old").tracked, false);
  assert.equal(auto.info(env.jobs.get("klip-old")).autoDeleteAfterDownload, false);
});

test("klik unduh (download-intent) membatalkan expiry 60 detik, lalu jendela aman baru", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-a", ["a.mp4"]);
  env.advance(30000);
  const r = auto.downloadIntent("klip-a");
  assert.equal(r.downloadState, "downloading");
  env.advance(45000); // sudah > 60 dtk sejak render, tetapi intent memperpanjang
  assert.ok(exists(env, "klip-a"));
  env.advance(20000); // tidak ada transfer setelah intent: jendela aman habis
  assert.equal(exists(env, "klip-a"), false);
});

test("unduh satu klip dari multi-klip tidak menghapus klip lain sebelum jendela aman", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-m", ["a.mp4", "b.mp4"]);
  const t = auto.beginTransfer("klip-m", { kind: "clip", file: "a.mp4" });
  env.advance(80000); // transfer berjalan lama: tidak terhapus
  assert.ok(exists(env, "klip-m"));
  t.finish();
  assert.equal(env.jobs.get("klip-m").downloadState, "partial");
  env.advance(30000);
  assert.ok(fs.existsSync(path.join(env.jobsDir, "klip-m", "clips", "b.mp4")));
  env.advance(31000);
  assert.equal(exists(env, "klip-m"), false);
});

test("semua klip diunduh -> hapus cepat setelah jeda singkat", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-all", ["a.mp4", "b.mp4"]);
  auto.beginTransfer("klip-all", { kind: "clip", file: "a.mp4" }).finish();
  env.advance(10000);
  assert.ok(exists(env, "klip-all"));
  auto.beginTransfer("klip-all", { kind: "clip", file: "b.mp4" }).finish();
  env.advance(5100);
  assert.equal(exists(env, "klip-all"), false);
});

test("ZIP selesai -> job dihapus setelah transfer", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-z", ["a.mp4", "b.mp4"]);
  const t = auto.beginTransfer("klip-z", { kind: "zip" });
  env.advance(70000);
  assert.ok(exists(env, "klip-z"));
  t.finish();
  env.advance(1000);
  assert.ok(exists(env, "klip-z"));
  env.advance(4500);
  assert.equal(exists(env, "klip-z"), false);
  assert.equal(env.jobs.has("klip-z"), false);
});

test("preview/Range tidak dihitung unduh dan tidak membatalkan timer; stream aktif menunda hapus", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-p", ["a.mp4"]);
  const p = auto.beginTransfer("klip-p", { kind: "preview", file: "a.mp4" });
  assert.equal(env.jobs.get("klip-p").downloadState, "pending");
  p.finish();
  assert.equal(env.jobs.get("klip-p").downloadState, "pending");
  assert.deepEqual(env.jobs.get("klip-p").downloadedClips, []);
  env.advance(61000);
  assert.equal(exists(env, "klip-p"), false); // preview selesai tidak menahan timer

  const env2 = makeEnv();
  const auto2 = env2.auto();
  env2.addJob("klip-q", ["a.mp4"]);
  const p2 = auto2.beginTransfer("klip-q", { kind: "preview", file: "a.mp4" });
  env2.advance(62000);
  assert.ok(exists(env2, "klip-q")); // stream masih berjalan, tidak dihapus di tengah pemutaran
  p2.finish();
  env2.advance(6000);
  assert.equal(exists(env2, "klip-q"), false);
});

test("transfer dibatalkan: tidak dihapus saat itu, jendela aman dijadwalkan ulang", () => {
  const env = makeEnv();
  const auto = env.auto();
  env.addJob("klip-ab", ["a.mp4"]);
  const t = auto.beginTransfer("klip-ab", { kind: "clip", file: "a.mp4" });
  env.advance(50000);
  t.abort();
  assert.ok(exists(env, "klip-ab"));
  assert.deepEqual(env.jobs.get("klip-ab").downloadedClips, []);
  env.advance(59000);
  assert.ok(exists(env, "klip-ab"));
  env.advance(2000);
  assert.equal(exists(env, "klip-ab"), false);
});

test("pemulihan deadline setelah restart: belum lewat -> sisa waktu; sudah lewat -> hapus; lama aman", () => {
  const env = makeEnv();
  env.addJob("klip-r1", ["a.mp4"]);
  env.addJob("klip-r2", ["a.mp4"]);
  env.addJob("klip-old", ["a.mp4"], { flag: false });
  env.jobs.get("klip-r2").downloadDeadlineAt = new Date(env.now() - 1000).toISOString();

  // "restart": registry baru dibaca dari disk, timer lama hilang
  const jobs2 = new Map();
  for (const id of ["klip-r1", "klip-r2", "klip-old"]) {
    jobs2.set(id, JSON.parse(fs.readFileSync(path.join(env.jobsDir, id, "job.json"), "utf-8")));
  }
  // r2 disimpan dengan deadline lampau
  jobs2.get("klip-r2").downloadDeadlineAt = new Date(env.now() - 1000).toISOString();
  env.timers.clear();
  const auto2 = createAutoExpire({ ...env.opts, jobs: jobs2 });
  assert.equal(auto2.restore(), 2);
  env.advance(1);
  assert.equal(exists(env, "klip-r2"), false);
  assert.ok(exists(env, "klip-r1"));
  env.advance(60000);
  assert.equal(exists(env, "klip-r1"), false);
  assert.ok(exists(env, "klip-old"));
  assert.ok(jobs2.has("klip-old"));
});

test("info() menyertakan countdown dan serverTime", () => {
  const env = makeEnv();
  const auto = env.auto();
  const job = env.addJob("klip-i", ["a.mp4"]);
  const info = auto.info(job);
  assert.equal(info.autoDeleteAfterDownload, true);
  assert.equal(info.downloadState, "pending");
  assert.equal(info.downloadTtlMs, 60000);
  assert.equal(Date.parse(info.downloadDeadlineAt) - Date.parse(info.serverTime), 60000);
});

test("job yang sedang render ulang tidak dihapus oleh timer", () => {
  const env = makeEnv();
  const auto = env.auto();
  const job = env.addJob("klip-rr", ["a.mp4"]);
  job.status = "rendering";
  assert.equal(auto.fire("klip-rr"), false);
  assert.ok(exists(env, "klip-rr"));
});
