import { test } from "node:test";
import assert from "node:assert/strict";
import { paginateJobsList } from "./jobs-pagination.mjs";

function makeSampleJobs(count) {
  const jobs = [];
  for (let i = 1; i <= count; i++) {
    jobs.push({
      id: `klip-${String(i).padStart(3, "0")}`,
      status: i % 5 === 0 ? "error" : "done",
      createdAt: new Date(Date.UTC(2026, 11, 25, 12, 0, count - i)).toISOString(),
    });
  }
  return jobs;
}

test("paginateJobsList returns all jobs when no pagination params are given (backward compatible)", () => {
  const all = makeSampleJobs(45);
  const res = paginateJobsList(all, new URLSearchParams());
  assert.equal(res.paginated, false);
  assert.equal(res.jobs.length, 45);
  assert.equal(res.total, 45);
  assert.equal(res.failedCount, 9);
  assert.equal(res.hasMore, false);
});

test("paginateJobsList paginates 20 items per page with accurate total, hasMore, and failedCount", () => {
  const all = makeSampleJobs(45);

  const p1 = paginateJobsList(all, new URLSearchParams("limit=20&page=1"));
  assert.equal(p1.paginated, true);
  assert.equal(p1.jobs.length, 20);
  assert.equal(p1.jobs[0].id, "klip-001");
  assert.equal(p1.jobs[19].id, "klip-020");
  assert.equal(p1.page, 1);
  assert.equal(p1.limit, 20);
  assert.equal(p1.total, 45);
  assert.equal(p1.failedCount, 9);
  assert.equal(p1.hasMore, true);

  const p2 = paginateJobsList(all, new URLSearchParams("limit=20&page=2"));
  assert.equal(p2.jobs.length, 20);
  assert.equal(p2.jobs[0].id, "klip-021");
  assert.equal(p2.jobs[19].id, "klip-040");
  assert.equal(p2.page, 2);
  assert.equal(p2.hasMore, true);
  assert.equal(p2.failedCount, 9);

  const p3 = paginateJobsList(all, new URLSearchParams("limit=20&page=3"));
  assert.equal(p3.jobs.length, 5);
  assert.equal(p3.jobs[0].id, "klip-041");
  assert.equal(p3.jobs[4].id, "klip-045");
  assert.equal(p3.page, 3);
  assert.equal(p3.hasMore, false);
  assert.equal(p3.total, 45);

  const p4 = paginateJobsList(all, new URLSearchParams("limit=20&page=4"));
  assert.equal(p4.jobs.length, 0);
  assert.equal(p4.hasMore, false);
  assert.equal(p4.total, 45);
});

test("paginateJobsList supports offset parameter and clamps limit safely", () => {
  const all = makeSampleJobs(35);

  const byOffset = paginateJobsList(all, new URLSearchParams("limit=10&offset=20"));
  assert.equal(byOffset.paginated, true);
  assert.equal(byOffset.offset, 20);
  assert.equal(byOffset.page, 3);
  assert.equal(byOffset.jobs.length, 10);
  assert.equal(byOffset.jobs[0].id, "klip-021");
  assert.equal(byOffset.hasMore, true);

  const clamped = paginateJobsList(all, new URLSearchParams("limit=500&page=1"));
  assert.equal(clamped.limit, 100);
  assert.equal(clamped.jobs.length, 35);
  assert.equal(clamped.hasMore, false);
});
