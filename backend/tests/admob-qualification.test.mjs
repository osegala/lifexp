import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { fixture } from "../test-support/ad-reward-fixture.mjs";

// Fixed, synthetic fixture identities/key only. No AWS connection or real player/account data.
const user = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const now = Date.parse("2026-10-08T16:00:00.000Z"), unit = "ca-app-pub-9453537141674066/3668257544";
const arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:fixture/claim-key-AbCd12";
const key = Buffer.alloc(32, 12).toString("base64");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const env = { ADMOB_SSV_ENABLED: "true", ADMOB_LIVE_ENABLED: "false", ADMOB_IOS_REWARDED_UNIT_ID: unit,
  ADMOB_CLAIM_SECRET_ARN: arn, ADMOB_CLAIM_SECRET: "", ADMOB_CONTROLLED_TEST_ENABLED: "true",
  ADMOB_CONTROLLED_TEST_SESSION_ID: sessionId, ADMOB_CONTROLLED_TEST_USER_ID: user };
const sessionKey = `USER#${user}/AD_TEST_SESSION#${sessionId}`;
const receipt = (f, ticket) => [...f.items.values()].find(item => item.providerEventId?.S === ticket.providerEventId);
const coins = f => f.items.get(`USER#${user}/PROFILE`).coins.N;
const secretValue = () => ({ ARN: arn, SecretString: JSON.stringify({ claimKey: key }) });
function setup(overrides = {}, options = {}) {
  const f = fixture({ env: "prod", enabled: "false", envVars: { ...env, ...overrides }, secretRequest: async () => secretValue(),
    request: async () => ({ ok: true, json: async () => ({ keys: [{ keyId: 123, pem: publicKey.export({ type: "spki", format: "pem" }) }] }) }), ...options });
  f.addProfile(user); f.addProfile(other);
  const control = { PK: { S: `USER#${user}` }, SK: { S: `AD_TEST_SESSION#${sessionId}` }, sessionId: { S: sessionId },
    subject: { S: user }, adUnitId: { S: unit }, enabled: { BOOL: true }, remainingGrants: { N: "1" },
    startsAt: { S: new Date(now).toISOString() }, expiresAt: { S: new Date(now + 15 * 60_000).toISOString() } };
  f.items.set(sessionKey, control); f.control = () => f.items.get(sessionKey);
  f.prepareNative = (id = user, platform = "IOS") => f.call("POST", { provider: "ADMOB", platform }, id, "/ads/reward/prepare");
  f.statusNative = (claimId, id = user) => f.call("GET", undefined, id, "/ads/reward", { provider: "ADMOB", ...(claimId ? { claimId } : {}) });
  f.query = (ticket, overrides = {}) => {
    const fields = { ad_network: "5450213213286189855", ad_unit: unit.split("/")[1], custom_data: ticket.providerEventId,
      reward_amount: "10", reward_item: "coins", timestamp: String(now), transaction_id: `fixture:${ticket.binding}`, user_id: ticket.binding, ...overrides };
    const content = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    return `${content}&signature=${sign("sha256", Buffer.from(decodeURIComponent(content)), { key: privateKey, dsaEncoding: "der" }).toString("base64url")}&key_id=123`;
  };
  f.callback = raw => f.call("GET", undefined, null, "/webhooks/admob/reward", undefined, raw);
  return f;
}

test("qualification defaults off and disabled production never reads the secret or prepares/grants a reward", async () => {
  const f = setup({ ADMOB_CONTROLLED_TEST_ENABLED: undefined });
  const before = structuredClone([...f.items]);
  assert.equal((await f.statusNative()).data.available, false);
  assert.equal((await f.prepareNative()).status, 503);
  assert.equal((await f.callback(f.query({ providerEventId: "adm:invalid", binding: "fixture" }))).status, 503);
  assert.deepEqual([...f.items], before); assert.equal(f.secretCalls.length, 0); assert.equal(f.writes.length, 0);
});

test("exact private allowlist denies other/missing subjects before secret or player reads, including signed claims", async () => {
  const f = setup();
  for (const id of [other, "", null, user.toUpperCase().replace("11111111", "AAAAAAAA")]) {
    const before = f.calls.length;
    for (const result of [await f.statusNative(undefined, id), await f.prepareNative(id)]) assert.ok([401, 403].includes(result.status));
    assert.equal(f.calls.length, before);
  }
  const foreign = setup({ ADMOB_CONTROLLED_TEST_USER_ID: other });
  foreign.items.delete(sessionKey);
  const row = { ...structuredClone(f.control()), PK: { S: `USER#${other}` }, subject: { S: other } };
  foreign.items.set(`USER#${other}/AD_TEST_SESSION#${sessionId}`, row);
  const ticket = (await foreign.prepareNative(other)).data;
  const before = structuredClone([...f.items]);
  assert.equal((await f.callback(f.query(ticket))).status, 403);
  assert.deepEqual([...f.items], before); assert.equal(f.writes.length, 0);
});

test("missing/malformed/empty configuration and mixed live/test state deny without secret or database access", async () => {
  for (const invalid of [{ ADMOB_CONTROLLED_TEST_USER_ID: "" }, { ADMOB_CONTROLLED_TEST_SESSION_ID: "" },
    { ADMOB_CONTROLLED_TEST_USER_ID: `${user},${other}` }, { ADMOB_CONTROLLED_TEST_SESSION_ID: "not-a-uuid" },
    { ADMOB_LIVE_ENABLED: "true" }, { ADMOB_LIVE_ENABLED: undefined }, { ADMOB_CONTROLLED_TEST_ENABLED: "TRUE" },
    { ADMOB_SSV_ENABLED: "false" }, { ADMOB_CLAIM_SECRET_ARN: "" }, { ADMOB_IOS_REWARDED_UNIT_ID: "ca-app-pub-3940256099942544/1712485313" }]) {
    const f = setup(invalid);
    assert.equal((await f.prepareNative()).status, 403); assert.equal(f.writes.length, 0);
    assert.equal(f.secretCalls.length, 0); assert.equal(f.calls.length, 0);
  }
});

test("missing, inactive, expired, future, oversized and malformed sessions fail closed without consuming a budget", async () => {
  const mutations = [f => f.items.delete(sessionKey), f => { f.control().enabled.BOOL = false; }, f => { f.control().closed = { BOOL: true }; },
    f => { f.control().expiresAt.S = new Date(now).toISOString(); }, f => { f.control().startsAt.S = new Date(now + 1).toISOString(); },
    f => { f.control().expiresAt.S = new Date(now + 16 * 60_000).toISOString(); }, f => { f.control().expiresAt.S = "Infinity"; },
    f => { f.control().startsAt.S = "not-a-date"; }, f => { f.control().remainingGrants.N = "NaN"; },
    f => { f.control().remainingGrants.N = "2"; }, f => { f.control().issuedClaimHash = { S: "invalid" }; },
    f => { f.control().subject.S = other; }, f => { f.control().sessionId.S = other; }, f => { f.control().adUnitId.S += "wrong"; }];
  for (const mutate of mutations) {
    const f = setup(); mutate(f); const before = structuredClone([...f.items]);
    assert.equal((await f.prepareNative()).status, 403); assert.equal((await f.statusNative()).status, 403);
    assert.deepEqual([...f.items], before); assert.equal(f.secretCalls.length, 0); assert.equal(f.writes.length, 0);
  }
});

test("one issuance and atomic one-credit budget retain user binding, global transaction replay protection and read-only polling", async () => {
  const f = setup(); assert.equal((await f.statusNative()).data.available, true);
  const prepared = await f.prepareNative(); assert.equal(prepared.status, 201); const ticket = prepared.data;
  assert.equal(f.control().remainingGrants.N, "1"); assert.equal(f.control().issuedClaimHash.S, receipt(f, ticket).SK.S);
  assert.equal(receipt(f, ticket).qualificationSessionId.S, sessionId); assert.equal(coins(f), "100");
  assert.equal((await f.statusNative()).data.available, false);
  assert.equal((await f.prepareNative()).status, 403);
  assert.equal((await f.statusNative(ticket.providerEventId)).data.claimStatus, "READY");
  assert.equal((await f.statusNative(ticket.providerEventId, other)).status, 403);
  assert.equal((await f.callback(f.query(ticket))).data.coins, 110);
  assert.equal(f.control().remainingGrants.N, "0"); assert.equal(coins(f), "110");
  const writes = f.writes.length;
  assert.equal((await f.callback(f.query(ticket))).data.duplicate, true);
  const status = (await f.statusNative(ticket.providerEventId)).data;
  assert.equal(status.claimStatus, "GRANTED"); assert.equal(status.available, false); assert.equal(status.coins, 110);
  assert.equal(f.writes.length, writes); assert.equal(writes, 2);
  assert.equal([...f.items.values()].filter(i => i.PK.S.startsWith("AD_TRANSACTION#")).length, 1);
  const grant = f.writes[1].TransactItems;
  assert.equal(grant.length, 6); assert.ok(grant.some(i => i.Update?.Key.SK.S.startsWith("AD_TEST_SESSION#")));
  assert.equal(f.items.get(`USER#${user}/PROFILE`).xp.N, "350"); assert.equal(f.items.get(`USER#${user}/PROFILE`).worldPoints.N, "412");
  assert.equal(f.items.get(`USER#${other}/PROFILE`).coins.N, "100");
});

test("incorrect reward, unit, attribution, tampering and signature failures leave the successful-credit budget untouched", async () => {
  const f = setup(), ticket = (await f.prepareNative()).data, before = structuredClone([...f.items]);
  for (const raw of [f.query(ticket, { reward_amount: "9" }), f.query(ticket, { reward_item: "COINS" }),
    f.query(ticket, { ad_unit: "1234567890" }), f.query(ticket, { user_id: other }),
    f.query(ticket).replace(/signature=[^&]+/, "signature=invalid"), f.query(ticket).replace("reward_amount=10", "reward_amount=99")]) {
    assert.equal((await f.callback(raw)).status, 403);
    assert.deepEqual([...f.items], before); assert.equal(f.control().remainingGrants.N, "1");
  }
  assert.equal((await f.callback(f.query(ticket))).status, 200); assert.equal(coins(f), "110");
});

test("concurrent prepare requests reserve once and concurrent callbacks grant once", async () => {
  const f = setup(), results = await Promise.all(Array.from({ length: 8 }, () => f.prepareNative()));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.ok(results.filter(r => r.status !== 201).every(r => [403, 409].includes(r.status)));
  const ticket = results.find(r => r.status === 201).data;
  const callbacks = await Promise.all(Array.from({ length: 8 }, () => f.callback(f.query(ticket))));
  assert.ok(callbacks.every(r => r.status === 200)); assert.equal(coins(f), "110");
  assert.equal(f.control().remainingGrants.N, "0"); assert.equal(f.writes.length, 2);
});

test("budget exhaustion prevents a distinct valid receipt even if its issuance hash is adversarially substituted", async () => {
  const f = setup(), g = setup(), first = (await f.prepareNative()).data, second = (await g.prepareNative()).data;
  await f.callback(f.query(first));
  const secondReceipt = structuredClone(receipt(g, second));
  f.items.set(`${secondReceipt.PK.S}/${secondReceipt.SK.S}`, secondReceipt); f.control().issuedClaimHash.S = secondReceipt.SK.S;
  const before = structuredClone([...f.items]);
  assert.equal((await f.callback(f.query(second))).status, 403);
  assert.deepEqual([...f.items], before); assert.equal(coins(f), "110"); assert.equal(f.control().remainingGrants.N, "0");
});

test("session kill prevents prepare and delayed callbacks, including an in-flight grant that already read active state", async () => {
  const f = setup(), ticket = (await f.prepareNative()).data;
  f.beforeCommit(() => { f.control().enabled.BOOL = false; f.control().closed = { BOOL: true }; });
  assert.equal((await f.callback(f.query(ticket))).status, 403);
  assert.equal(coins(f), "100"); assert.equal(f.control().remainingGrants.N, "1"); assert.equal(f.writes.length, 1);
  assert.equal(receipt(f, ticket).status.S, "READY");
  assert.equal((await f.callback(f.query(ticket))).status, 403);
  assert.equal((await f.prepareNative()).status, 403);
  f.control().enabled.BOOL = true; // A closed tombstone cannot be revived by toggling enabled alone.
  assert.equal((await f.callback(f.query(ticket))).status, 403); assert.equal(coins(f), "100");
  const g = setup(); g.beforeCommit(() => { g.control().enabled.BOOL = false; });
  assert.equal((await g.prepareNative()).status, 409); assert.equal(g.writes.length, 0); assert.equal(g.control().issuedClaimHash, undefined);
});

test("expiry is rechecked after awaited key retrieval and session expiry rejects delayed signed callbacks", async () => {
  let f;
  f = setup({}, { secretRequest: async () => { f.setNow(new Date(now + 15 * 60_000).toISOString()); return secretValue(); } });
  assert.equal((await f.prepareNative()).status, 403); assert.equal(f.writes.length, 0); assert.equal(coins(f), "100");
  const g = setup(), ticket = (await g.prepareNative()).data;
  g.setNow(new Date(now + 15 * 60_000).toISOString());
  assert.equal((await g.callback(g.query(ticket, { timestamp: String(now + 15 * 60_000) }))).status, 403);
  assert.equal(coins(g), "100"); assert.equal(g.control().remainingGrants.N, "1");
});

test("secret-fetch failure and expired-cache failure grant nothing, preserve receipts/budget and never use a legacy fallback", async () => {
  const f = setup({ ADMOB_CLAIM_SECRET: key }, { secretRequest: async () => { throw new Error(key); } });
  assert.equal((await f.prepareNative()).status, 503); assert.equal(f.writes.length, 0); assert.equal(f.control().remainingGrants.N, "1");
  let fail = false;
  const g = setup({}, { secretRequest: async () => { if (fail) throw new Error(key); return secretValue(); } });
  const ticket = (await g.prepareNative()).data; fail = true; g.setNow(new Date(now + 6 * 60_000).toISOString());
  const before = structuredClone([...g.items]);
  assert.equal((await g.callback(g.query(ticket, { timestamp: String(now + 6 * 60_000) }))).status, 503);
  assert.deepEqual([...g.items], before); assert.equal(g.control().remainingGrants.N, "1");
});

test("Premium, purchase races, wrong platform, session mutation and lost responses preserve authoritative accounting", async () => {
  const premium = setup(); premium.setPremium(user);
  assert.equal((await premium.prepareNative()).status, 403); assert.equal(premium.secretCalls.length, 0);
  const f = setup(), ticket = (await f.prepareNative()).data;
  f.beforeCommit(() => f.setPremium(user)); assert.equal((await f.callback(f.query(ticket))).status, 403);
  assert.equal(coins(f), "100"); assert.equal(f.control().remainingGrants.N, "1");
  const g = setup(); assert.equal((await g.prepareNative(user, "ANDROID")).status, 403);
  const gt = (await g.prepareNative()).data; g.control().expiresAt.S = new Date(now + 14 * 60_000).toISOString();
  assert.equal((await g.callback(g.query(gt))).status, 403); assert.equal(coins(g), "100");
  const h = setup(), ht = (await h.prepareNative()).data;
  h.loseResponse(); assert.equal((await h.callback(h.query(ht))).status, 500);
  assert.equal((await h.callback(h.query(ht))).data.duplicate, true); assert.equal(coins(h), "110"); assert.equal(h.writes.length, 2);
});

test("disabled qualification rejects previously prepared test claims even if global rewards are later enabled", async () => {
  const f = setup(), ticket = (await f.prepareNative()).data;
  for (const live of ["false", "true"]) {
    const g = setup({ ADMOB_CONTROLLED_TEST_ENABLED: "false", ADMOB_LIVE_ENABLED: live });
    for (const [k, v] of f.items) g.items.set(k, structuredClone(v));
    assert.ok([403, 503].includes((await g.callback(g.query(ticket))).status));
    assert.equal(coins(g), "100"); assert.equal(g.writes.length, 0);
  }
});

test("diagnostic is exact-schema direct Invoke only, fresh on every call, fixed output and zero player access", async t => {
  const logs = []; for (const name of ["log", "info", "warn", "error"]) t.mock.method(console, name, (...args) => logs.push(args));
  const f = setup({ ADMOB_CONTROLLED_TEST_ENABLED: "false", ADMOB_SECRET_DIAGNOSTIC_ENABLED: "true" });
  const event = { operation: "admob-secret-read-check" }, before = structuredClone([...f.items]);
  assert.deepEqual(await f.invoke(event), { ok: true, code: "AD_SECRET_READ_OK" });
  assert.deepEqual(await f.invoke(event), { ok: true, code: "AD_SECRET_READ_OK" });
  assert.equal(f.secretCalls.length, 2); assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  assert.deepEqual([...f.items], before); assert.deepEqual(logs, []);
  for (const bad of [{ ...event, extra: true }, { ...event, requestContext: { http: { method: "POST" } } },
    { body: JSON.stringify(event) }, { headers: { operation: event.operation } }, { queryStringParameters: event }]) {
    const result = await f.invoke(bad); assert.equal(result.statusCode, 401);
  }
  assert.equal((await f.call("POST", event, user, "/ads/reward/prepare")).status, 400);
  assert.equal(f.secretCalls.length, 2);
});

test("diagnostics default disabled and fail safely for malformed secrets, denied reads and mixed activation", async t => {
  const logs = []; for (const name of ["log", "info", "warn", "error"]) t.mock.method(console, name, (...args) => logs.push(args));
  const event = { operation: "admob-secret-read-check" };
  for (const flags of [{}, { ADMOB_SECRET_DIAGNOSTIC_ENABLED: "true" },
    { ADMOB_SECRET_DIAGNOSTIC_ENABLED: "true", ADMOB_CONTROLLED_TEST_ENABLED: "false", ADMOB_LIVE_ENABLED: "true" }]) {
    const f = setup(flags); assert.deepEqual(await f.invoke(event), { ok: false, code: "AD_SECRET_DIAGNOSTIC_DISABLED" });
    assert.equal(f.secretCalls.length, 0); assert.equal(f.calls.length, 0);
  }
  for (const secretRequest of [async () => { throw new Error(key); }, async () => ({ ARN: arn, SecretString: key }), async () => ({ ...secretValue(), ARN: arn + "wrong" })]) {
    const f = setup({ ADMOB_SECRET_DIAGNOSTIC_ENABLED: "true", ADMOB_CONTROLLED_TEST_ENABLED: "false" }, { secretRequest });
    assert.deepEqual(await f.invoke(event), { ok: false, code: "AD_SECRET_READ_FAILED" });
    assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  }
  assert.equal(JSON.stringify(logs).includes(key), false);
});

test("production qualification logs only fixed outcomes, never identities, claims, keys or provider transaction values", async t => {
  const logs = []; for (const name of ["log", "info", "warn", "error"]) t.mock.method(console, name, (...args) => logs.push(args));
  const f = setup(), ticket = (await f.prepareNative()).data;
  await f.callback(f.query(ticket)); await f.callback(f.query(ticket)); await f.prepareNative(other);
  const records = logs.flat().filter(x => x?.event === "admob_qualification");
  assert.deepEqual(records.map(x => x.outcome), ["GRANTED", "DUPLICATE", "DENIED"]);
  assert.ok(records.every(x => Object.keys(x).sort().join() === "event,outcome"));
  const text = JSON.stringify(logs);
  for (const value of [user, other, sessionId, ticket.providerEventId, ticket.binding, key, `fixture:${ticket.binding}`]) assert.equal(text.includes(value), false);
});

test("SAM adds four disabled/private controls with no new public route, secret permission or live default", () => {
  const source = readFileSync(new URL("../template.yaml", import.meta.url), "utf8");
  const block = source.split("  AdRewardsFunction:\n")[1].split("  BillingFunction:\n")[0];
  assert.equal((block.match(/Path:/g) ?? []).length, 4);
  assert.equal((block.match(/Action: secretsmanager:GetSecretValue/g) ?? []).length, 1);
  assert.match(source, /AdMobControlledTestUserId:\n\s+Type: String\n\s+NoEcho: true\n\s+Default: ""/);
  for (const name of ["AdMobSecretDiagnosticEnabled", "AdMobControlledTestEnabled", "AdMobLiveEnabled"]) {
    assert.match(source, new RegExp(`${name}:\\n\\s+Type: String\\n\\s+Default: "false"`));
  }
  assert.doesNotMatch(block, /Path: .*diagnostic|Action:.*kms:|secretsmanager:\*/);
});
