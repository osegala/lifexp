import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { taskFixture } from "../test-support/task-occurrence-fixture.mjs";
import { calendarRange, completionPrecondition } from "../functions/get-tasks/task-occurrences.mjs";
import { validateTaskCreate, validateTaskPatch } from "../layers/api-shared/nodejs/task-input.mjs";

const range = { from: "2026-12-01", to: "2026-12-07" };
const input = row => ({ occurrenceDate: row.occurrenceDate, scheduleRevision: row.scheduleRevision });
const transactions = f => f.calls.filter(c => c.name === "TransactWriteItemsCommand");
async function occurrence(f, taskId = "read", date = "2026-12-03") {
    const page = await f.read({ from: date, to: date });
    assert.equal(page.status, 200);
    const row = page.occurrences.find(row => row.taskId === taskId);
    assert.ok(row); return row;
}

test("calendar reads separate daily, weekly, monthly and one-off identities from series today's fields", async () => {
    const f = taskFixture();
    f.task(); f.task("week", { repeatType: { S: "WEEKLY" }, repeatDays: { SS: ["MON", "THU"] } });
    f.task("month", { repeatType: { S: "MONTHLY" }, startDate: { S: "2026-01-31" } });
    f.task("once", { repeatType: { S: "NONE" }, startDate: { S: "2026-12-02" } });
    const receipt = await f.complete(); assert.equal(receipt.status, 200);
    const page = await f.read(range); assert.equal(page.status, 200);
    const rows = page.occurrences.filter(row => row.taskId === "read");
    assert.equal(rows.length, 7);
    assert.equal(rows.find(row => row.occurrenceDate === "2026-12-03").completed, true);
    assert.equal(rows.find(row => row.occurrenceDate === "2026-12-04").completed, false);
    assert.equal(rows.find(row => row.occurrenceDate === "2026-12-04").canComplete, false);
    assert.equal(rows.find(row => row.occurrenceDate === "2026-12-02").completed, null);
    assert.deepEqual(page.occurrences.filter(row => row.taskId === "week").map(row => row.occurrenceDate), ["2026-12-03", "2026-12-07"]);
    assert.equal(page.occurrences.filter(row => row.taskId === "month").length, 0);
    assert.equal(page.occurrences.find(row => row.taskId === "once").occurrenceId, "once#ONCE");
    assert.equal(new Set(page.occurrences.map(row => row.occurrenceId)).size, page.occurrences.length);
    assert.equal(page.capabilities.newScheduleWrites, false);
    assert.equal(page.capabilities.recurringEndDates, true);
    assert.deepEqual((await f.read({ includeCapabilities: "true" })).capabilities, { recurringEndDates: true });
});

test("confirmed historical markers survive newer completions and schedule edits; absent legacy history stays unknown", async () => {
    const f = taskFixture();
    f.task("read", { lastCompletedDate: { S: "2026-12-02" }, lastCompletedAt: { S: "2026-12-02T15:00:00Z" },
        repeatType: { S: "WEEKLY" }, repeatDays: { L: [{ S: "THU" }] } });
    f.put("COMPLETION#read#2026-12-01", { taskId: { S: "read" }, completionDate: { S: "2026-12-01" },
        completedAt: { S: "2026-12-01T16:00:00Z" }, timeZone: { S: "Asia/Tokyo" } });
    const page = await f.read(range);
    const historic = page.occurrences.find(row => row.occurrenceDate === "2026-12-01");
    assert.equal(historic.completed, true); assert.equal(historic.scheduled, false);
    assert.equal(historic.completedTimeZone, "Asia/Tokyo"); assert.equal(historic.completionSource, "LEDGER");
    assert.equal(page.occurrences.find(row => row.occurrenceDate === "2026-12-02").completionSource, "LAST_COMPLETED_DATE");
    const allDays = taskFixture(); allDays.task("old", { createdAt: undefined });
    assert.equal((await allDays.read(range)).occurrences[0].completionSource, "UNKNOWN");
    allDays.get("TASK#old").createdAt = { S: "2026-12-03T12:00:00Z" };
    assert.equal((await allDays.read(range)).occurrences.some(row => row.occurrenceDate < "2026-12-03"), false);
});

test("calendar expansion handles inclusive bounds, month/year transitions and Jan-31 leap-year clamping", async () => {
    const f = taskFixture(); f.task("day", { endDate: { S: "2027-01-01" } });
    let page = await f.read({ from: "2026-12-31", to: "2027-01-02" });
    assert.deepEqual(page.occurrences.map(row => row.occurrenceDate), ["2026-12-31", "2027-01-01"]);
    f.task("month", { repeatType: { S: "MONTHLY" }, startDate: { S: "2026-01-31" } });
    page = await f.read({ from: "2028-02-28", to: "2028-03-31" });
    assert.deepEqual(page.occurrences.filter(row => row.taskId === "month").map(row => row.occurrenceDate), ["2028-02-29", "2028-03-31"]);
});

test("DST gap/fold and UTC date boundaries use profile-local dates, not elapsed 24-hour buckets", async () => {
    for (const instants of [["2026-03-08T06:30:00Z", "2026-03-08T07:30:00Z", "2026-03-08"],
        ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z", "2026-11-01"]]) {
        const f = taskFixture(); f.task(); f.setNow(instants[0]);
        const row = await occurrence(f, "read", instants[2]);
        assert.equal(row.canComplete, true); assert.equal((await f.complete("read", input(row))).status, 200);
        f.setNow(instants[1]); assert.equal((await f.complete("read", input(row))).status, 409);
        assert.equal(f.get("PROFILE").coins.N, "5");
    }
    const f = taskFixture(); f.task(); f.setNow("2027-01-01T03:59:59Z");
    let page = await f.read({ from: "2026-12-31", to: "2027-01-01" });
    assert.equal(page.time.date, "2026-12-31");
    assert.equal(page.occurrences.find(row => row.occurrenceDate === "2027-01-01").canComplete, false);
    f.setNow("2027-01-01T05:00:00Z"); page = await f.read({ from: "2026-12-31", to: "2027-01-01" });
    assert.equal(page.occurrences.find(row => row.occurrenceDate === "2027-01-01").canComplete, true);
});

test("profile timezone changes invalidate preconditions but never move or rename the durable reward bucket", async () => {
    const f = taskFixture(); f.task();
    const row = await occurrence(f); f.get("PROFILE").timeZone.S = "Pacific/Kiritimati";
    assert.equal((await f.complete("read", input(row))).error.code, "TASK_SCHEDULE_CHANGED");
    const page = await f.read({ from: "2026-12-03", to: "2026-12-04" });
    assert.equal(page.time.date, "2026-12-04");
    assert.equal((await f.complete("read", input(page.occurrences.find(r => r.occurrenceDate === "2026-12-04")))).status, 200);
    f.get("PROFILE").timeZone.S = "Pacific/Honolulu";
    const back = await f.read({ from: "2026-12-03", to: "2026-12-04" });
    assert.equal(back.occurrences.find(r => r.occurrenceDate === "2026-12-04").completed, true);
    assert.equal(back.occurrences.find(r => r.occurrenceDate === "2026-12-04").completedTimeZone, "Pacific/Kiritimati");
    f.get("PROFILE").timeZone.S = "Pacific/Kiritimati";
    assert.equal((await f.complete("read", input(page.occurrences.find(r => r.occurrenceDate === "2026-12-04")))).status, 409);
    assert.equal(f.get("PROFILE").coins.N, "5");
});

test("range validation rejects impossible, noncanonical, reversed and oversized dates before task/ledger reads", async () => {
    const invalid = [ {}, { from: "2026-12-01" }, { to: "2026-12-03" }, { from: "2026-02-30", to: "2026-03-01" },
        { from: "2026-2-01", to: "2026-02-02" }, { from: "2026-12-01T00:00:00Z", to: "2026-12-02" },
        { from: "2026-12-07", to: "2026-12-01" }, { from: "2026-12-01", to: "2027-01-12" },
        { from: "0001-01-01", to: "0001-01-02" }, { ...range, limit: "51" }, { ...range, limit: "1e1" }, { cursor: "bad" } ];
    for (const query of invalid.slice(1)) {
        const f = taskFixture(); const result = await f.read(query);
        assert.equal(result.status, 400, JSON.stringify(query)); assert.equal(f.calls.length, 1);
    }
    assert.equal(calendarRange({ from: "2026-12-01", to: "2027-01-11" }).limit, 25);
    assert.equal(calendarRange(), null); assert.equal(completionPrecondition({}), null);
});

test("bounded task pagination binds cursors to account/range/timezone/day and never accepts foreign PKs", async () => {
    const f = taskFixture(); f.task("a"); f.task("b"); f.task("c");
    const query = { ...range, limit: "1" }, first = await f.read(query);
    assert.equal(first.tasks.length, 1); assert.equal(first.calendar.summaryScope, "PAGE");
    assert.ok(first.pagination.nextCursor);
    const second = await f.read({ ...query, cursor: first.pagination.nextCursor });
    assert.equal(second.tasks[0].taskId, "b");
    for (const change of [{ from: "2026-12-02" }, { limit: "2" }, { includeArchived: "true" }]) {
        assert.equal((await f.read({ ...query, ...change, cursor: first.pagination.nextCursor })).status, 400);
    }
    f.put("PROFILE", { timeZone: { S: "America/New_York" } }, "other");
    assert.equal((await f.call("get-tasks", { user: "other", query: { ...query, cursor: first.pagination.nextCursor } })).status, 400);
    const token = Buffer.from(JSON.stringify({ scope: "fake", sk: "PROFILE", PK: "USER#other" })).toString("base64url");
    assert.equal((await f.read({ ...query, cursor: token })).status, 400);
    f.get("PROFILE").timeZone.S = "UTC";
    assert.equal((await f.read({ ...query, cursor: first.pagination.nextCursor })).status, 400);
    f.get("PROFILE").timeZone.S = "America/New_York"; f.setNow("2026-12-04T05:00:00Z");
    assert.equal((await f.read({ ...query, cursor: first.pagination.nextCursor })).status, 400);
});

test("50 daily series over 42 dates stay bounded in queries, parallelism and payload; remaining series require another page", async () => {
    const f = taskFixture(); for (let n = 0; n < 51; n++) f.task(`task${String(n).padStart(2, "0")}`);
    const start = performance.now();
    const result = await f.read({ from: "2026-12-01", to: "2027-01-11", limit: "50" });
    const elapsedMs = performance.now() - start;
    assert.equal(result.status, 200); assert.equal(result.tasks.length, 50); assert.equal(result.occurrences.length, 2100);
    assert.ok(result.pagination.nextCursor); assert.ok(f.controls.maxLedgerConcurrency <= 5);
    assert.equal(f.calls.filter(c => c.name === "QueryCommand").length, 51);
    assert.ok(f.calls.filter(c => c.name === "QueryCommand").every(c => c.input.Limit <= 50 && c.input.ConsistentRead));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1_500_000);
    assert.ok(elapsedMs < 2000, `local projection took ${elapsedMs}ms`);
});

test("incomplete/failed/malformed completion reads never return a false confirmed calendar", async t => {
    t.mock.method(console, "error", () => {});
    for (const control of ["incompleteLedger", "failLedger"]) {
        const f = taskFixture(); f.task(); f.controls[control] = true;
        const response = await f.read(range);
        assert.equal(response.status, control === "incompleteLedger" ? 503 : 500);
        assert.equal(response.occurrences, undefined); assert.equal(transactions(f).length, 0);
    }
    const f = taskFixture(); f.task();
    f.put("COMPLETION#read#2026-12-02", { taskId: { S: "someone-else" }, completionDate: { S: "2026-12-02" } });
    assert.equal((await f.read(range)).status, 503);
});

test("date/revision preconditions reject future, past, forged reward inputs and stale schedules with zero transaction attempts", async () => {
    const f = taskFixture(); f.task(); const row = await occurrence(f);
    for (const [date, code] of [["2026-12-04", "FUTURE_OCCURRENCE"], ["2026-12-02", "OCCURRENCE_NOT_TODAY"], [null, "OCCURRENCE_NOT_TODAY"]]) {
        assert.equal((await f.complete("read", { ...input(row), occurrenceDate: date })).error.code, code);
    }
    for (const body of [null, [], { occurrenceDate: row.occurrenceDate }, { scheduleRevision: row.scheduleRevision },
        { ...input(row), occurrenceDate: "2026-02-30" }, { ...input(row), xp: 900 }, { ...input(row), scheduleRevision: "bad" }]) {
        assert.equal((await f.complete("read", body)).status, 400);
    }
    f.get("TASK#read").repeatDays = { SS: ["FRI"] }; f.get("TASK#read").repeatType.S = "WEEKLY";
    assert.equal((await f.complete("read", input(row))).error.code, "TASK_SCHEDULE_CHANGED");
    assert.equal(transactions(f).length, 0); assert.equal(f.get("PROFILE").coins.N, "0");
});

test("weekly/monthly completion still requires a scheduled current date and future starts/end bounds cannot be bypassed", async () => {
    const f = taskFixture();
    f.task("weekly", { repeatType: { S: "WEEKLY" }, repeatDays: { SS: ["THU"] } });
    f.task("wrong-weekday", { repeatType: { S: "WEEKLY" }, repeatDays: { SS: ["FRI"] } });
    f.task("monthly", { repeatType: { S: "MONTHLY" }, startDate: { S: "2026-01-31" } });
    f.task("future", { startDate: { S: "2026-12-04" } });
    f.task("ended", { endDate: { S: "2026-12-02" } });
    const page = await f.read(range);
    for (const id of ["wrong-weekday", "monthly", "future", "ended"]) {
        const task = page.tasks.find(task => task.taskId === id);
        assert.equal((await f.complete(id, { occurrenceDate: "2026-12-03", scheduleRevision: task.scheduleRevision })).error.code, "TASK_NOT_DUE");
        assert.equal((await f.complete(id, {})).error.code, "TASK_NOT_DUE", "legacy body cannot bypass the same rule");
    }
    assert.equal(transactions(f).length, 0);
    assert.equal((await f.complete("weekly", input(page.occurrences.find(row => row.taskId === "weekly")))).status, 200);
    f.setNow("2027-02-28T17:00:00Z"); const month = await occurrence(f, "monthly", "2027-02-28");
    assert.equal((await f.complete("monthly", input(month))).status, 200);
    assert.equal(f.get("PROFILE").coins.N, "10");
});

test("one-off date preconditions preserve overdue availability, undated tasks and one lifetime award", async () => {
    for (const startDate of [null, "2026-12-01"]) {
        const f = taskFixture(); f.task("once", { repeatType: { S: "NONE" }, ...(startDate ? { startDate: { S: startDate } } : {}) });
        const row = (await f.read(range)).occurrences[0];
        assert.equal(row.occurrenceId, "once#ONCE"); assert.equal(row.canComplete, true);
        const done = await f.complete("once", input(row));
        assert.equal(done.status, 200); assert.equal(done.occurrence.completedLocalDate, "2026-12-03");
        assert.equal(f.get("TASK#once").completedLocalDate.S, "2026-12-03");
        assert.equal(f.get("TASK#once").completedTimeZone.S, "America/New_York");
        f.get("PROFILE").timeZone.S = "Asia/Tokyo";
        assert.equal((await f.complete("once")).status, 409); assert.equal(f.get("PROFILE").coins.N, "5");
    }
    const f = taskFixture(); f.task("once", { repeatType: { S: "NONE" }, startDate: { S: "2026-12-04" } });
    const future = (await f.read(range)).occurrences[0];
    assert.equal(future.scheduled, true); assert.equal(future.canComplete, false);
    assert.equal((await f.complete("once", input(future))).error.code, "FUTURE_OCCURRENCE");
    assert.equal((await f.complete("once", { ...input(future), occurrenceDate: "2026-12-03" })).status, 409);
    assert.equal((await f.complete("once", {})).status, 400); assert.equal(transactions(f).length, 0);
});

test("concurrent distinct tasks preserve profile totals and one-time daily goal awards", async () => {
    const f = taskFixture(); f.task("a"); f.task("b");
    f.put("STATS#DAY#2026-12-03", { tasksCompleted: { N: "2" }, goalRewarded: { BOOL: false } });
    const page = await f.read(range);
    const results = await Promise.all(["a", "b"].map(id => f.complete(id,
        input(page.occurrences.find(row => row.taskId === id && row.occurrenceDate === "2026-12-03")))));
    assert.ok(results.every(result => result.status === 200));
    assert.equal(f.get("PROFILE").xp.N, "70"); assert.equal(f.get("PROFILE").coins.N, "10");
    assert.equal(f.get("PROFILE").worldPoints.N, "25");
    assert.equal(results.filter(result => result.goalRewards.daily.awarded).length, 1);
});

test("concurrent duplicate completion requests and replay after a lost response award once, including history and goal counters", async () => {
    const f = taskFixture(); f.task(); const row = await occurrence(f);
    const results = await Promise.all(Array.from({ length: 12 }, () => f.complete("read", input(row))));
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.equal(results.filter(r => r.status === 409).length, 11);
    assert.equal(f.get("PROFILE").coins.N, "5"); assert.equal(f.get("PROFILE").xp.N, "35");
    assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
    assert.equal([...f.items.values()].filter(i => i.SK.S.startsWith("COMPLETION_HISTORY#")).length, 1);
    assert.equal([...f.items.values()].filter(i => i.SK.S.startsWith("COMPLETION#")).length, 1);
    assert.equal((await f.complete("read", input(row))).status, 409);
    const write = transactions(f)[0].input.TransactItems;
    assert.ok(write.find(x => x.Put?.Item.SK.S === "COMPLETION#read#2026-12-03").Put.ConditionExpression.includes("attribute_not_exists"));
});

test("failed transactions cannot persist a marker or partial credit; a transient conflict retries safely", async t => {
    t.mock.method(console, "error", () => {});
    const f = taskFixture(); f.task(); const row = await occurrence(f);
    f.controls.beforeTransaction = () => { throw Object.assign(new Error("local conflict"), { name: "TransactionConflictException" }); };
    assert.equal((await f.complete("read", input(row))).status, 500);
    assert.equal(transactions(f).length, 3); assert.equal(f.get("PROFILE").coins.N, "0");
    assert.equal(f.get("COMPLETION#read#2026-12-03"), undefined);
    let failed = false;
    f.controls.beforeTransaction = () => { if (!failed) { failed = true; throw Object.assign(new Error("retry"), { name: "TransactionConflictException" }); } };
    assert.equal((await f.complete("read", input(row))).status, 200); assert.equal(f.get("PROFILE").coins.N, "5");
});

test("same-millisecond schedule edit and timezone races invalidate the read snapshot without awards", async () => {
    for (const change of [f => { f.get("TASK#read").startDate = { S: "2026-12-04" }; },
        f => { f.get("TASK#read").endDate = { S: "2026-12-02" }; },
        f => { f.get("PROFILE").timeZone.S = "Asia/Tokyo"; }]) {
        const f = taskFixture(); f.task(); const row = await occurrence(f); let changed = false;
        f.controls.beforeTransaction = () => { if (!changed) { changed = true; change(f); } };
        assert.equal((await f.complete("read", input(row))).error.code, "TASK_SCHEDULE_CHANGED");
        assert.equal(f.get("PROFILE").coins.N, "0"); assert.equal(f.get("COMPLETION#read#2026-12-03"), undefined);
    }
});

test("slow reads across midnight cannot complete yesterday under an explicit occurrence precondition", async () => {
    const f = taskFixture(); f.task(); f.setNow("2026-12-04T04:59:59Z"); const row = await occurrence(f);
    f.controls.afterQuery = request => { if (request.ExpressionAttributeValues[":prefix"]?.S === "BUILDING#") f.setNow("2026-12-04T05:00:00Z"); };
    assert.equal((await f.complete("read", input(row))).error.code, "OCCURRENCE_NOT_TODAY");
    assert.equal(transactions(f).length, 0); assert.equal(f.get("PROFILE").coins.N, "0");
});

test("archived/inactive/unsupported tasks and another user's records cannot become eligible", async () => {
    const f = taskFixture(); f.task("inactive", { active: { BOOL: false } }); f.task("archived", { archived: { BOOL: true } });
    f.task("v2", { scheduleSchemaVersion: { N: "2" } }); f.task("foreign", {}, "someone-else");
    const page = await f.read({ ...range, includeArchived: "true" });
    assert.ok(page.occurrences.every(row => !row.canComplete));
    for (const id of ["inactive", "archived", "v2"]) assert.notEqual((await f.complete(id)).status, 200);
    assert.equal((await f.complete("foreign")).status, 404);
    assert.equal((await f.complete("inactive", {}, null)).status, 401);
    assert.equal(transactions(f).length, 0);
});

test("legacy no-query response keys, empty completion requests, missing fields and server reward values remain compatible", async () => {
    const f = taskFixture(); f.task("old", { startDate: undefined, createdAt: undefined, updatedAt: undefined,
        repeatDays: undefined, taskSize: undefined, xpReward: { N: "35" }, coinReward: { N: "999" } });
    const legacy = await f.read();
    assert.deepEqual(Object.keys(legacy), ["status", "time", "summary", "tasks"]);
    assert.equal(legacy.tasks[0].scheduleRevision, undefined);
    assert.equal(legacy.tasks[0].startDate, null); assert.equal(legacy.tasks[0].coinReward, 5);
    const done = await f.complete("old", {});
    assert.equal(done.status, 200); assert.equal(done.occurrence, undefined);
    assert.equal(done.rewards.xp, 35); assert.equal(done.rewards.coins, 5);
    assert.equal((await f.read()).tasks[0].completedToday, true);
    assert.equal((await f.read()).tasks[0].nextScheduledDate, "2026-12-04");
    for (const dateFields of [{ dueDate: "2026-12-05" }, { recurrenceEndDate: "2026-12-05" }, { scheduleTimeZone: "UTC" },
        { completedLocalDate: "2026-12-03" }, { completedTimeZone: "UTC" }, { scheduleSchemaVersion: 2 }]) {
        assert.throws(() => validateTaskCreate({ title: "Read", ...dateFields }), { code: "VALIDATION_ERROR" });
        assert.throws(() => validateTaskPatch(dateFields, {}), { code: "VALIDATION_ERROR" });
    }
    const worker = readFileSync(new URL("../functions/notification-worker/index.mjs", import.meta.url), "utf8");
    assert.doesNotMatch(worker, /task-occurrences/);
});

test("changing a bound invalidates stale completion requests and reopening cannot replay a credit", async () => {
    const f = taskFixture(); f.task();
    const original = await occurrence(f);
    const task = f.get("TASK#read");
    task.endDate = { S: "2026-12-03" };
    assert.equal((await f.complete("read", input(original))).error.code, "TASK_SCHEDULE_CHANGED");
    assert.equal(transactions(f).length, 0);
    const finalDay = await occurrence(f);
    const done = await f.complete("read", input(finalDay));
    assert.equal(done.status, 200);
    assert.equal(done.rewards.coins, 5);
    assert.equal(done.rewards.xp, 35);
    const balance = structuredClone(f.get("PROFILE"));
    f.get("TASK#read").endDate = { S: "2026-12-02" };
    const history = await occurrence(f);
    assert.equal(history.scheduled, false);
    assert.equal(history.completionSource, "LEDGER");
    assert.equal(history.canComplete, false);
    delete f.get("TASK#read").endDate;
    assert.equal((await f.complete("read", {})).error.code, "TASK_ALREADY_COMPLETED");
    assert.deepEqual(f.get("PROFILE"), balance);
    assert.equal(transactions(f).length, 1);
});

const times = (...values) => ({ L: values.map(S => ({ S })) });
const timedInput = (row, occurrenceTime) => ({ ...input(row), occurrenceTime });

test("independent check-ins share exactly one daily reward even under concurrent requests", async () => {
    const f = taskFixture({ environment: "dev" });
    f.task("read", { dailyTimes: times("09:00", "12:00", "18:00") });
    const row = await occurrence(f);
    assert.deepEqual(row.checkIns.map(x => [x.time, x.canComplete]), [["09:00", true], ["12:00", true], ["18:00", true]]);
    assert.equal(row.canComplete, false);
    assert.equal((await f.complete("read", {})).status, 409);
    const results = await Promise.all(["09:00", "12:00", "09:00"].map(time => f.complete("read", timedInput(row, time))));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 200, 409]);
    assert.equal(results.filter(r => r.rewards).length, 1);
    assert.equal(results.filter(r => r.checkInOnly).length, 1);
    assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
    assert.equal(f.get("STATS#DAY#2026-12-03").tasksCompleted.N, "1");
    assert.equal((await occurrence(f)).checkIns.filter(x => x.completedAt).length, 2);
});

test("edits preserve checked times, reject stale completion requests and cannot rearm the daily budget", async () => {
    const f = taskFixture({ environment: "dev" });
    f.task("read", { dailyTimes: times("09:00", "12:00") });
    const row = await occurrence(f);
    await f.complete("read", timedInput(row, "09:00"));
    f.get("TASK#read").dailyTimes = times("10:00", "12:00");
    assert.equal((await f.complete("read", timedInput(row, "12:00"))).error.code, "TASK_SCHEDULE_CHANGED");
    const edited = await occurrence(f);
    assert.equal(edited.checkIns[0].time, "09:00");
    assert.ok(edited.checkIns[0].completedAt);
    assert.equal((await f.complete("read", timedInput(edited, "10:00"))).checkInOnly, true);
    f.get("TASK#read").dailyTimes = times("09:00", "12:00");
    assert.equal((await f.complete("read", timedInput(await occurrence(f), "09:00"))).error.code, "TASK_ALREADY_COMPLETED");
    assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
    assert.equal(transactions(f).filter(t => t.input.TransactItems.some(w => w.Update?.Key.SK.S === "PROFILE")).length, 1);
});

test("check-ins observe the profile day, end date, active state and backend environment", async () => {
    const f = taskFixture({ environment: "dev" });
    f.task("read", { dailyTimes: times("09:00", "12:00"), endDate: { S: "2026-12-03" } });
    f.setNow("2026-12-04T04:59:00Z");
    const row = await occurrence(f);
    assert.equal((await f.complete("read", timedInput(row, "09:00"))).status, 200);
    f.setNow("2026-12-04T05:00:00Z");
    assert.equal((await f.complete("read", timedInput(row, "12:00"))).error.code, "OCCURRENCE_NOT_TODAY");
    f.setNow("2026-12-03T17:00:00Z");
    f.get("TASK#read").active = { BOOL: false };
    assert.equal((await f.complete("read", timedInput(await occurrence(f), "12:00"))).error.code, "TASK_NOT_DUE");
    const prod = taskFixture({ environment: "prod" });
    prod.task("read", { dailyTimes: times("09:00", "12:00") });
    assert.equal((await prod.complete("read", timedInput(await occurrence(prod), "09:00"))).status, 409);
    assert.equal((await prod.read({ includeCapabilities: "true" })).capabilities.multipleDailyOccurrences, undefined);
});

test("daily time writes validate, normalize, clear explicitly and reject legacy edits of timed schedules", () => {
    const input = { title: "Water", repeatType: "DAILY" };
    assert.deepEqual(validateTaskCreate({ ...input, dailyTimes: ["18:00", "09:00"] }).dailyTimes, ["09:00", "18:00"]);
    assert.equal(validateTaskCreate(input).dailyTimes, undefined);
    for (const dailyTimes of [[], ["09:00"], ["09:00", "09:00"], ["9:00", "24:00"], Array.from({ length: 9 }, (_, i) => `0${i}:00`)]) {
        assert.throws(() => validateTaskCreate({ ...input, dailyTimes }), { code: "INVALID_DAILY_TIMES" });
    }
    assert.throws(() => validateTaskCreate({ ...input, repeatType: "NONE", dailyTimes: ["09:00", "12:00"] }), { code: "INVALID_DAILY_TIMES" });
    assert.throws(() => validateTaskPatch({ title: "Edited" }, { repeatType: "DAILY", hasDailyTimes: true }), { code: "DAILY_TIMES_REQUIRED" });
    assert.equal(validateTaskPatch({ dailyTimes: null }, { repeatType: "DAILY", hasDailyTimes: true }).dailyTimes, null);
});

test("check-ins use the same access and daily economy for Free and Premium", async () => {
    for (const plan of ["FREE", "PREMIUM"]) {
        const f = taskFixture({ environment: "dev" });
        f.put("ENTITLEMENTS", { plan: { S: plan }, subscriptionStatus: { S: plan === "FREE" ? "FREE" : "ACTIVE" } });
        f.task("read", { dailyTimes: times("09:00", "12:00"), everHadDailyTimes: { BOOL: true }, scheduleSchemaVersion: { N: "3" } });
        const row = await occurrence(f);
        const first = await f.complete("read", timedInput(row, "09:00"));
        assert.equal(first.status, 200);
        assert.equal((await f.complete("read", timedInput(row, "12:00"))).checkInOnly, true);
        assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
    }
});

test("schedule edits cannot exceed the daily check-in bound or erase prior check-ins", async () => {
    const f = taskFixture({ environment: "dev" });
    const clocks = ["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00"];
    f.task("read", { dailyTimes: times(...clocks) });
    const row = await occurrence(f);
    for (const clock of clocks) assert.equal((await f.complete("read", timedInput(row, clock))).status, 200);
    f.get("TASK#read").dailyTimes = times("16:00", "17:00");
    const edited = await occurrence(f);
    assert.equal(edited.checkIns.length, 10);
    assert.equal(edited.checkIns.filter(check => check.canComplete).length, 0);
    assert.equal((await f.complete("read", timedInput(edited, "16:00"))).error.code, "DAILY_CHECK_IN_LIMIT");
    assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
});
