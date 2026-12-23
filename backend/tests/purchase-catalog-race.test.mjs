import assert from "node:assert/strict";
import test from "node:test";
import { taskFixture } from "../test-support/task-occurrence-fixture.mjs";
import { attributeValue, loadSeedItems } from "../seeds/seed-catalogs.mjs";

function fixture(coins = 200) {
    const f = taskFixture();
    f.profile.coins.N = String(coins);
    f.controls.queryPageSize = 1000;
    for (const row of loadSeedItems()) {
        f.items.set(`${row.PK}|${row.SK}`, Object.fromEntries(Object.entries(row).map(([k, v]) => [k, attributeValue(v)])));
    }
    return { ...f,
        catalog: (id = "guild_boots") => f.items.get(`CATALOG#COSMETICS|ITEM#${id}`),
        buy: (id = "guild_boots", user) => f.call("purchase-item", { body: { itemId: id }, user }),
        balance: (user = "owner") => Number(f.get("PROFILE", user).coins.N),
        writes: () => f.calls.filter(c => c.name === "TransactWriteItemsCommand") };
}

function assertNoPurchase(f, balance = 200, id = "guild_boots", user = "owner") {
    assert.equal(f.balance(user), balance);
    assert.equal(f.get(`ITEM#${id}`, user), undefined);
    assert.equal([...f.items.values()].filter(x => x.PK.S === `USER#${user}` && x.SK.S.startsWith("ACHIEVEMENT#")).length, 0);
}

for (const price of [40, 80]) {
    test(`catalog price 50 → ${price} before transaction rejects without debit, then manual retry uses ${price} exactly once`, async () => {
        const f = fixture();
        f.controls.beforeTransaction = () => { f.catalog().price.N = String(price); };
        const stale = await f.buy();
        assert.equal(stale.status, 409); assert.equal(stale.error.code, "PURCHASE_CONFLICT");
        assert.match(stale.error.message, /refresh/i); assertNoPurchase(f);
        assert.equal(f.writes().length, 1, "handler must not retry at a different price");
        f.controls.beforeTransaction = null;
        const fresh = await f.buy();
        assert.equal(fresh.status, 200); assert.equal(fresh.item.price, price);
        assert.equal(f.balance(), 200 - price); assert.equal(f.get("ITEM#guild_boots").purchasePrice.N, String(price));
        const receipt = structuredClone(f.get("ITEM#guild_boots"));
        assert.equal((await f.buy()).error.code, "ITEM_ALREADY_OWNED");
        assert.equal(f.balance(), 200 - price); assert.deepEqual(f.get("ITEM#guild_boots"), receipt);
    });
}

test("transaction checks the catalog without writing it and retains balance/ownership conditions and the legacy response", async () => {
    const f = fixture(), before = structuredClone(f.catalog());
    const result = await f.buy();
    assert.equal(result.status, 200); assert.equal(result.item.price, 50); assert.equal(f.balance(), 150);
    assert.deepEqual(Object.keys(result).sort(), ["status", "purchased", "item", "player", "newAchievements"].sort());
    const entries = f.writes()[0].input.TransactItems;
    assert.equal(entries.filter(x => x.ConditionCheck).length, 1);
    const check = entries.find(x => x.ConditionCheck).ConditionCheck;
    assert.deepEqual(check.Key, { PK: { S: "CATALOG#COSMETICS" }, SK: { S: "ITEM#guild_boots" } });
    assert.equal(check.ReturnValuesOnConditionCheckFailure, undefined, "never return a catalog snapshot in cancellation details");
    assert.ok(entries.every(x => !(x.Update ?? x.Put)?.Key?.PK?.S?.startsWith("CATALOG#")));
    assert.match(entries[0].Update.ConditionExpression, /#coins = :expectedCoins AND #coins >= :price/);
    assert.match(entries[1].Put.ConditionExpression, /attribute_not_exists/);
    assert.deepEqual(f.catalog(), before);
});

test("Shop refresh reads the cosmetic catalog consistently and displays the newly committed price", async () => {
    const f = fixture(); f.catalog().price.N = "40";
    const result = await f.call("get-shop");
    assert.equal(result.status, 200); assert.equal(result.items.find(x => x.itemId === "guild_boots").effectivePrice, 40);
    const queries = f.calls.filter(x => x.name === "QueryCommand");
    assert.ok(queries.some(x => x.input.ExpressionAttributeValues[":pk"].S === "CATALOG#COSMETICS"));
    for (const { input } of queries) assert.equal(input.ConsistentRead, input.ExpressionAttributeValues[":pk"].S === "CATALOG#COSMETICS");
});

for (const change of ["remove", "disable", "gate", "premium", "receipt", "missing_price", "add_optional", "remove_optional"]) {
    test(`catalog ${change} during purchase cannot commit a stale authorization or receipt`, async () => {
        const f = fixture();
        const mutations = {
            remove: () => f.items.delete("CATALOG#COSMETICS|ITEM#guild_boots"),
            disable: () => { f.catalog().active.BOOL = false; },
            gate: () => { f.catalog().requiredLevel.N = "99"; },
            premium: () => { f.catalog().requiresPremium = { BOOL: true }; },
            receipt: () => { f.catalog().assetKey = { S: "different-asset" }; },
            missing_price: () => { delete f.catalog().price; },
            add_optional: () => { f.catalog().requiredAchievement = { S: "COMPLETE_100_TASKS" }; },
            remove_optional: () => { delete f.catalog().name; }
        };
        f.controls.beforeTransaction = mutations[change];
        assert.equal((await f.buy()).status, 409); assertNoPurchase(f);
        f.controls.beforeTransaction = null;
        if (change === "remove") assert.equal((await f.buy()).error.code, "ITEM_NOT_FOUND");
        if (["disable", "gate", "add_optional"].includes(change)) assert.equal((await f.buy()).error.code, "ITEM_LOCKED");
        if (change === "premium") assert.equal((await f.buy()).error.code, "PREMIUM_REQUIRED");
        if (change === "missing_price") assert.equal((await f.buy()).error.code, "ITEM_PRICE_INVALID");
        assertNoPurchase(f);
    });
}

test("legacy items missing optional catalog fields remain purchasable; unrelated sort order changes are harmless", async () => {
    const f = fixture();
    for (const field of ["name", "category", "assetKey", "active", "requiredLevel", "requiredAchievement", "requiresPremium"]) delete f.catalog()[field];
    f.controls.beforeTransaction = () => { f.catalog().sortOrder.N = "999"; };
    const result = await f.buy(); assert.equal(result.status, 200); assert.equal(result.item.price, 50);
    assert.equal(result.item.name, "guild_boots"); assert.equal(result.item.category, "unknown");
    assert.equal(f.get("ITEM#guild_boots").assetKey, undefined);
});

test("concurrent purchases crossing a catalog update all reject old snapshots and one fresh retry wins per item", async () => {
    const f = fixture(); f.put("PROFILE", { xp: { N: "0" }, coins: { N: "200" } }, "other");
    let waiting = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    f.controls.beforeTransaction = async () => {
        if (++waiting === 3) { f.catalog().price.N = "40"; release(); }
        await barrier;
    };
    const results = await Promise.all([f.buy(), f.buy(), f.buy("guild_boots", "other")]);
    assert.ok(results.every(x => x.status === 409)); assertNoPurchase(f); assertNoPurchase(f, 200, "guild_boots", "other");
    f.controls.beforeTransaction = null;
    const retry = await Promise.all([f.buy(), f.buy(), f.buy("guild_boots", "other")]);
    assert.equal(retry.filter(x => x.status === 200).length, 2);
    assert.equal(f.balance(), 160); assert.equal(f.balance("other"), 160);
    for (const user of ["owner", "other"]) assert.equal(f.get("ITEM#guild_boots", user).purchasePrice.N, "40");
});

test("insufficient funds and previously owned receipts still fail before a transaction", async () => {
    const f = fixture(49); assert.equal((await f.buy()).error.code, "INSUFFICIENT_COINS");
    assertNoPurchase(f, 49); assert.equal(f.writes().length, 0);
    const owned = fixture(); owned.put("ITEM#guild_boots", { itemId: { S: "guild_boots" }, purchasePrice: { N: "60" }, purchasedAt: { S: "2026-10-01T00:00:00Z" } });
    const before = structuredClone(owned.get("ITEM#guild_boots"));
    assert.equal((await owned.buy()).error.code, "ITEM_ALREADY_OWNED");
    assert.equal(owned.balance(), 200); assert.equal(owned.writes().length, 0); assert.deepEqual(owned.get("ITEM#guild_boots"), before);
});

test("transaction cancellation is recoverable without automatic retry or partial award", async () => {
    const f = fixture();
    f.controls.beforeTransaction = () => { throw Object.assign(new Error("Local cancellation"), { name: "TransactionCanceledException" }); };
    const result = await f.buy(); assert.equal(result.status, 409); assert.equal(result.error.code, "PURCHASE_CONFLICT");
    assertNoPurchase(f); assert.equal(f.writes().length, 1);
    f.controls.beforeTransaction = null; assert.equal((await f.buy()).status, 200); assert.equal(f.balance(), 150);
});

test("an increase above available coins conflicts first and fails the manual retry without a debit", async () => {
    const f = fixture(60); f.controls.beforeTransaction = () => { f.catalog().price.N = "80"; };
    assert.equal((await f.buy()).status, 409); assertNoPurchase(f, 60);
    f.controls.beforeTransaction = null;
    assert.equal((await f.buy()).error.code, "INSUFFICIENT_COINS"); assertNoPurchase(f, 60);
    assert.equal(f.writes().length, 1);
});

test("a catalog conflict rolls back a planned achievement alongside balance and ownership", async () => {
    const f = fixture();
    const achievement = { PK: { S: "CATALOG#ACHIEVEMENTS" }, SK: { S: "ACHIEVEMENT#LOCAL_FIRST_COSMETIC" },
        achievementId: { S: "LOCAL_FIRST_COSMETIC" }, type: { S: "COSMETICS_OWNED" }, requiredValue: { N: "1" }, active: { BOOL: true } };
    f.items.set(`${achievement.PK.S}|${achievement.SK.S}`, achievement);
    f.controls.beforeTransaction = () => { f.catalog().price.N = "40"; };
    assert.equal((await f.buy()).status, 409);
    assert.ok(f.writes()[0].input.TransactItems.some(x => x.Put?.Item?.SK?.S === "ACHIEVEMENT#LOCAL_FIRST_COSMETIC"));
    assertNoPurchase(f);
});

test("a lost successful response followed by duplicate retries cannot deduct twice or replace the receipt", async () => {
    const f = fixture(); await f.buy(); // Treat the first response as lost at the client.
    const receipt = structuredClone(f.get("ITEM#guild_boots"));
    const duplicates = await Promise.all([f.buy(), f.buy()]);
    assert.ok(duplicates.every(x => x.status === 409 && x.error.code === "ITEM_ALREADY_OWNED"));
    assert.equal(f.balance(), 150); assert.equal(f.writes().length, 1);
    assert.deepEqual(f.get("ITEM#guild_boots"), receipt);
});

test("denied catalog-check permissions fail closed without a debit", async t => {
    t.mock.method(console, "error", () => {});
    const f = fixture(); f.controls.beforeTransaction = () => { throw Object.assign(new Error("Local denied check"), { name: "AccessDeniedException" }); };
    assert.equal((await f.buy()).status, 500); assertNoPurchase(f); assert.equal(f.writes().length, 1);
});
