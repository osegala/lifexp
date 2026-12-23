import assert from "node:assert/strict";
import test from "node:test";
import { TASK_REWARDS, resolveTaskReward } from "../functions/get-tasks/task-rewards.mjs";
import { taskFixture } from "../test-support/task-occurrence-fixture.mjs";

const tiers = [
    ["QUICK", 10, 1, 1], ["SMALL", 20, 2, 2], ["NORMAL", 35, 4, 5],
    ["CHALLENGING", 50, 6, 7], ["BIG", 75, 10, 12]
];
const history = f => [...f.items.values()].filter(row => row.SK.S.startsWith("COMPLETION_HISTORY#"));
const snapshot = f => structuredClone([...f.items]);
const precondition = row => ({ occurrenceDate: row.occurrenceDate, scheduleRevision: row.scheduleRevision });

for (const [size, xp, oldCoins, coins] of tiers) {
    test(`${size}: rounded 20% base increase preserves XP and never compounds stored coins`, () => {
        assert.equal(coins, Math.round(oldCoins * 1.20));
        assert.deepEqual(TASK_REWARDS[size], { xp, coins });
        for (const stored of [oldCoins, coins, 999]) {
            assert.deepEqual(resolveTaskReward({ taskSize: size, xpReward: 999, coinReward: stored }),
                { taskSize: size, xp, coins });
            assert.deepEqual(resolveTaskReward({ xpReward: String(xp), coinReward: stored }),
                { taskSize: size, xp, coins }, "legacy XP inference uses the same current base");
        }
    });

    test(`${size}: all recurrence types display and atomically award the same server base`, async () => {
        for (const repeatType of ["NONE", "DAILY", "WEEKLY", "MONTHLY"]) {
            const f = taskFixture();
            f.profile.coins.N = "100";
            f.task("quest", { taskSize: { S: size }, repeatType: { S: repeatType },
                repeatDays: { SS: ["THU"] }, startDate: { S: "2026-12-03" },
                xpReward: { N: String(xp) }, coinReward: { N: String(oldCoins) } });
            const oldHistory = structuredClone(f.put("COMPLETION_HISTORY#old", { coinsEarned: { N: "4" } }));
            const list = await f.read();
            assert.equal(list.tasks[0].coinReward, coins);
            assert.equal(list.tasks[0].xpReward, xp);
            assert.equal(f.get("PROFILE").coins.N, "100", "reading never changes balances");
            const page = await f.read({ from: "2026-12-03", to: "2026-12-04" });
            const row = page.occurrences.find(row => row.occurrenceDate === "2026-12-03");
            assert.ok(row?.canComplete, repeatType);
            assert.equal(page.tasks.find(task => task.taskId === row.taskId).coinReward, coins);
            const result = await f.complete("quest", precondition(row));
            assert.equal(result.status, 200, repeatType);
            assert.deepEqual(result.rewards.base, { xp, coins });
            assert.equal(result.rewards.coins, coins);
            assert.equal(result.rewards.xp, xp);
            assert.equal(result.rewards.worldPoints, 0);
            assert.equal(result.player.coins, 100 + coins);
            assert.equal(f.get("PROFILE").coins.N, String(100 + coins));
            assert.equal(f.get("TASK#quest").coinReward.N, String(oldCoins), "no task reward-field migration");
            assert.deepEqual(f.get(oldHistory.SK.S), oldHistory, "historical award is immutable");
            const earned = history(f).filter(row => row.SK.S !== oldHistory.SK.S);
            assert.equal(earned.length, 1);
            assert.equal(earned[0].coinsEarned.N, String(coins));
            const after = snapshot(f);
            assert.equal((await f.complete("quest", precondition(row))).status, 409);
            assert.deepEqual(snapshot(f), after, "duplicate cannot grant rewards or rewrite history");
        }
    });
}

test("building percentages apply once to the new base; XP and daily/weekly World Points remain exact", async () => {
    for (const premium of [false, true]) {
        const f = taskFixture();
        f.profile.premiumActive = { BOOL: premium };
        f.task("big", { taskSize: { S: "BIG" } });
        f.put("STATS#DAY#2026-12-03", { tasksCompleted: { N: "2" } });
        f.put("STATS#WEEK#2026-W49", { tasksCompleted: { N: "14" } });
        const effects = [["TASK_COIN_BONUS_PERCENT", 20], ["TASK_XP_BONUS_PERCENT", 10],
            ["DAILY_WORLD_POINTS_BONUS", 7], ["WEEKLY_WORLD_POINTS_BONUS", 13]];
        f.items.set("CATALOG#BUILDINGS|BUILDING#garden", { PK: { S: "CATALOG#BUILDINGS" }, SK: { S: "BUILDING#garden" },
            buildingId: { S: "garden" }, effectsByLevel: { L: [{ M: { level: { N: "1" }, effects: { L:
                effects.map(([type, value]) => ({ M: { type: { S: type }, value: { N: String(value) } } })) } } }] } });
        const result = await f.complete("big");
        assert.equal(result.status, 200);
        assert.deepEqual(result.rewards.base, { xp: 75, coins: 12 });
        assert.deepEqual(result.rewards.bonuses, { xp: 7, coins: 2 });
        assert.deepEqual(result.rewards.total, { xp: 82, coins: 14 });
        assert.equal(result.rewards.worldPoints, 145, "25+7 daily and 100+13 weekly, unchanged");
        assert.equal(f.get("PROFILE").worldPoints.N, "145");
    }
});

test("concurrent increased-reward completions and lost-response replay credit exactly once", async () => {
    const f = taskFixture(); f.task("big", { taskSize: { S: "BIG" } });
    const results = await Promise.all([f.complete("big"), f.complete("big")]);
    assert.deepEqual(results.map(row => row.status).sort(), [200, 409]);
    assert.equal(f.get("PROFILE").coins.N, "12");
    assert.equal(f.get("PROFILE").xp.N, "75");
    assert.equal(f.get("PROFILE").tasksCompleted.N, "1");
    assert.equal(history(f).length, 1);
    const after = snapshot(f);
    assert.equal((await f.complete("big")).status, 409);
    assert.deepEqual(snapshot(f), after);
});

test("invalid, unauthorized, future and stale requests cannot credit increased coins", async () => {
    const f = taskFixture(); f.task();
    f.task("inactive", { active: { BOOL: false } });
    f.task("archived", { archived: { BOOL: true } });
    f.task("foreign", {}, "other");
    const rows = await f.read({ from: "2026-12-03", to: "2026-12-04" });
    const today = rows.occurrences.find(row => row.taskId === "read" && row.occurrenceDate === "2026-12-03");
    const future = rows.occurrences.find(row => row.taskId === "read" && row.occurrenceDate === "2026-12-04");
    const before = snapshot(f);
    for (const [id, body, user] of [["read", {}, null], ["missing"], ["foreign"], ["inactive"], ["archived"],
        ["read", { coinReward: 999 }], ["read", { ...precondition(today), coins: 999 }],
        ["read", precondition(future)], ["read", { ...precondition(today), occurrenceDate: "2026-12-02" }],
        ["read", { ...precondition(today), scheduleRevision: "bad" }]]) {
        assert.notEqual((await f.complete(id, body, user)).status, 200);
    }
    assert.deepEqual(snapshot(f), before);
    assert.equal(f.calls.some(call => call.name === "TransactWriteItemsCommand"), false);
});

test("transaction failure never persists increased coins, completion markers or history", async t => {
    const f = taskFixture(); f.task("big", { taskSize: { S: "BIG" } });
    f.controls.beforeTransaction = () => { throw Object.assign(new Error("Local failure"), { name: "TransactionCanceledException" }); };
    t.mock.method(console, "error", () => {});
    const before = snapshot(f);
    assert.notEqual((await f.complete("big")).status, 200);
    assert.deepEqual(snapshot(f), before);
});
