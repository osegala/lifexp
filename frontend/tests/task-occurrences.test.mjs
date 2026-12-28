import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { apiRoutes } from "../src/api/routes.ts";

function fixture() {
  const calls = [], exports = {};
  let data = { capabilities: { occurrenceReads: true, dateSpecificCompletion: true, newScheduleWrites: false },
    calendar: { from: "2026-12-01", to: "2026-12-07" }, tasks: [], occurrences: [], pagination: { nextCursor: null } }, failure;
  const api = Object.fromEntries(["get", "post"].map(method => [method, async (...args) => {
    calls.push([method, ...args]); if (failure) throw failure; return { data };
  }]));
  const source = ts.transpileModule(readFileSync(new URL("../src/tasks/occurrences.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  new Function("exports", "require", source)(exports, id => ({ "../api/client": { api }, "../api/routes": { apiRoutes } })[id]);
  return { ...exports, calls, setData: value => { data = value; }, fail: error => { failure = error; } };
}
const query = { from: "2026-12-01", to: "2026-12-07", limit: 25 };
const row = { taskId: "daily", occurrenceDate: "2026-12-03", scheduleRevision: `v1:${"a".repeat(64)}`,
  completed: false, canComplete: true, reason: null };

test("calendar requests bind account/range, expose pagination and never reuse a legacy task response as permission", async () => {
  const f = fixture();
  assert.equal((await f.loadTaskCalendar("owner", query)).capabilities.newScheduleWrites, false);
  assert.deepEqual(f.calls[0], ["get", "/tasks", { params: query, expectedUserId: "owner" }]);
  for (const response of [null, undefined, { tasks: [] }, { capabilities: { occurrenceReads: true }, occurrences: [] },
    { capabilities: { occurrenceReads: true, dateSpecificCompletion: true }, calendar: { from: "wrong" }, tasks: [], occurrences: [] }]) {
    f.setData(response); await assert.rejects(f.loadTaskCalendar("owner", query), { code: "OCCURRENCE_API_UNAVAILABLE" });
  }
  const calls = f.calls.length; await assert.rejects(f.loadTaskCalendar("", query)); assert.equal(f.calls.length, calls);
});

test("future, historical-unknown, completed and missing-revision rows cannot fall through to empty-body completion", async () => {
  const f = fixture();
  for (const patch of [{ canComplete: false, reason: "FUTURE_OCCURRENCE" }, { completed: null },
    { completed: true }, { scheduleRevision: undefined }, { scheduleRevision: "stale" }, { reason: "TASK_INACTIVE" }]) {
    await assert.rejects(f.completeOccurrence("owner", { ...row, ...patch }), { code: "OCCURRENCE_NOT_ELIGIBLE" });
  }
  await assert.rejects(f.completeOccurrence("", row)); assert.equal(f.calls.length, 0);
});

test("eligible recurring and undated one-off completion send exactly date+revision, scoped to the expected account", async () => {
  const f = fixture();
  const confirmed = { rewards: { xp: 47, coins: 7, worldPoints: 0 } }; f.setData(confirmed);
  assert.deepEqual(await f.completeOccurrence("owner", { ...row, xpReward: 999 }), confirmed);
  assert.deepEqual(f.calls[0], ["post", "/tasks/daily/complete", { occurrenceDate: row.occurrenceDate,
    scheduleRevision: row.scheduleRevision }, { expectedUserId: "owner" }]);
  await f.completeOccurrence("owner", { ...row, occurrenceDate: null });
  assert.equal(f.calls[1][2].occurrenceDate, null, "null must remain undated, never silently become today");
});

test("network and stale-schedule errors propagate without a fallback, reward mutation or repeated submission", async () => {
  const f = fixture(), error = Object.assign(new Error("Reload schedule"), { status: 409 }); f.fail(error);
  await assert.rejects(f.completeOccurrence("owner", row), e => e === error);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][2].scheduleRevision, row.scheduleRevision);
});

test("timed check-in sends exactly the occurrence identity and uses the non-reward acknowledgement", async () => {
  const f = fixture();
  f.setData({ checkInOnly: true, occurrence: { occurrenceId: "daily#2026-12-03#12:00" } });
  assert.equal((await f.completeOccurrence("owner", { ...row, occurrenceTime: "12:00" })).checkInOnly, true);
  assert.deepEqual(f.calls[0], ["post", "/tasks/daily/complete", { occurrenceDate: row.occurrenceDate,
    scheduleRevision: row.scheduleRevision, occurrenceTime: "12:00" }, { expectedUserId: "owner" }]);
});
