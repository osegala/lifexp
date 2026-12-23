import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { fixture } from "../test-support/ad-reward-fixture.mjs";

const reviewer = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const control = "SYSTEM#ADS/APPLE_REVIEW#REWARDS";
const start = Date.parse("2026-10-08T16:00:00.000Z"), day = 86400000;
const iso = ms => new Date(start + ms).toISOString();
const unit = "ca-app-pub-9453537141674066/3668257544";
const arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:fixture/claim-key-AbCd12";
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const env = { ADMOB_CONTROLLED_TEST_ENABLED: "false", ADMOB_LIVE_ENABLED: "false", ADMOB_SSV_ENABLED: "true",
  ADMOB_SECRET_DIAGNOSTIC_ENABLED: "false", ADMOB_CLAIM_SECRET_ARN: arn, ADMOB_IOS_REWARDED_UNIT_ID: unit };
const key = suffix => `USER#${reviewer}/${suffix}`;
function setup(overrides = {}, options = {}) {
  const f = fixture({ fixtureReviewer: reviewer, env: "prod", enabled: "false", envVars: { ...env, ...overrides },
    secretRequest: async () => ({ ARN: arn, SecretString: JSON.stringify({ claimKey: Buffer.alloc(32, 7).toString("base64") }) }),
    request: async () => ({ ok: true, json: async () => ({ keys: [{ keyId: 123, pem: publicKey.export({ type: "spki", format: "pem" }) }] }) }),
    ...options });
  f.addProfile(reviewer); f.addProfile(other);
  f.profile = f.items.get(key("PROFILE"));
  f.items.set(key("ENTITLEMENTS"), { PK: f.profile.PK, SK: { S: "ENTITLEMENTS" }, plan: { S: "FREE" }, subscriptionStatus: { S: "FREE" } });
  f.row = { PK: { S: "SYSTEM#ADS" }, SK: { S: "APPLE_REVIEW#REWARDS" }, subject: { S: reviewer },
    authorizationId: { S: "33333333-3333-4333-8333-333333333333" }, startsAt: { S: iso(0) },
    expiresAt: { S: iso(14 * day) }, enabled: { BOOL: true } };
  f.items.set(control, f.row);
  f.items.set("SYSTEM#ADS/BANNERS", { enabled: { BOOL: true } });
  f.status = (id = reviewer, claimId) => f.call("GET", undefined, id, "/ads/reward", { provider: "ADMOB", claimId });
  f.issue = (id = reviewer, platform = "IOS") => f.call("POST", { provider: "ADMOB", platform }, id, "/ads/reward/prepare");
  f.ticket = async () => { const result = await f.issue(); assert.equal(result.status, 201); return result.data; };
  let elapsed = 0;
  f.advance = ms => { elapsed = ms; f.setNow(iso(ms)); };
  f.signed = (ticket, extra = {}) => {
    const fields = { ad_network: "fixture", ad_unit: unit.split("/")[1], custom_data: ticket.providerEventId,
      reward_amount: "10", reward_item: "coins", timestamp: String(start + elapsed), transaction_id: ticket.binding, user_id: ticket.binding, ...extra };
    const raw = new URLSearchParams(fields).toString();
    return raw + "&signature=" + sign("sha256", Buffer.from(decodeURIComponent(raw)), privateKey).toString("base64url") + "&key_id=123";
  };
  f.callback = raw => f.call("GET", undefined, null, "/webhooks/admob/reward", undefined, raw);
  return f;
}

test("reviewer is independently pinned; other accounts get unavailable without looking up the authorization", async () => {
  const f = setup();
  assert.equal((await f.status(other)).data.available, false);
  assert.equal((await f.issue(other)).status, 503);
  assert.equal(f.calls.some(c => c.Key?.SK.S === f.row.SK.S), false);
  assert.equal((await f.issue(null)).status, 401);
  assert.equal((await f.issue(reviewer, "ANDROID")).status, 503);
  assert.equal((await f.call("POST", { provider: "ADMOB", platform: "IOS", reviewer: true }, other, "/ads/reward/prepare")).status, 400);
  f.row.subject.S = other;
  for (const id of [other, reviewer]) assert.equal((await f.status(id)).data.available, false);
  assert.equal(f.secretCalls.length, 0);
  assert.equal(f.writes.length, 0);
});

test("missing, disabled, revoked, malformed, oversized and out-of-window policies fail closed", async () => {
  for (const mutate of [f => f.items.delete(control), f => f.row.enabled.BOOL = false, f => f.row.revokedAt = { S: iso(0) },
    f => f.row.authorizationId.S = "bad", f => f.row.startsAt.S = iso(1), f => f.row.startsAt.S = "invalid",
    f => f.row.expiresAt.S = iso(14 * day + 1), f => f.row.expiresAt.S = iso(0), f => f.advance(14 * day)]) {
    const f = setup(); mutate(f);
    assert.equal((await f.status()).data.available, false);
    assert.equal((await f.issue()).status, 503);
    assert.equal(f.writes.length, 0);
  }
  for (const flags of [{ ADMOB_SECRET_DIAGNOSTIC_ENABLED: "true" }, { DEV_REWARDED_ADS_ENABLED: "true" },
    { ADMOB_SSV_ENABLED: "false" }, { ADMOB_CONTROLLED_TEST_USER_ID: reviewer }, { ADMOB_CLAIM_SECRET_ARN: "" }]) {
    assert.equal((await setup(flags).status()).data.available, false);
  }
});

test("review window clips ten-minute claims and never reopens them under another authorization or public mode", async () => {
  const f = setup(); f.advance(14 * day - 60000);
  const ticket = await f.ticket();
  assert.equal(f.items.get(key("AD_REWARD#CURRENT")).expiresAt.S, iso(14 * day));
  const raw = f.signed(ticket);
  f.row.authorizationId.S = other;
  assert.equal((await f.callback(raw)).status, 403);
  assert.equal((await f.status(reviewer, ticket.providerEventId)).status, 403);
  const live = setup({ ADMOB_LIVE_ENABLED: "true" }); live.advance(14 * day - 60000);
  for (const [k,v] of f.items) live.items.set(k, structuredClone(v));
  assert.equal((await live.callback(raw)).status, 403);
  f.advance(14 * day);
  assert.notEqual((await f.callback(raw)).status, 200);
  assert.equal(f.profile.coins.N, "100");
});

test("transaction conditions prevent stale authorization at issuance or settlement", async () => {
  for (const mutate of [row => row.enabled.BOOL = false, row => row.revokedAt = { S: iso(0) },
    row => row.subject.S = other, row => row.authorizationId.S = other, row => row.expiresAt.S = iso(day)]) {
    for (const issue of [true, false]) {
      const f = setup(), raw = issue ? null : f.signed(await f.ticket());
      f.beforeCommit(() => mutate(f.row));
      assert.ok((await (issue ? f.issue() : f.callback(raw))).status >= 400);
      assert.equal(f.profile.coins.N, "100"); assert.equal(f.writes.length, issue ? 0 : 1);
    }
  }
});

test("interruption, concurrency, abandonment and replay use the production attempt and receipt ledger", async () => {
  const f = setup();
  const results = await Promise.all([f.issue(), f.issue()]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const old = results.find(r => r.status === 201).data;
  assert.equal((await f.status()).data.pendingClaimId, old.providerEventId);
  f.advance(600000);
  assert.equal((await f.status()).data.pendingClaimId, undefined);
  const ticket = await f.ticket(), raw = f.signed(ticket);
  assert.equal((await f.callback(f.signed(old))).status, 403);
  const responses = await Promise.all([f.callback(raw), f.callback(raw)]);
  assert.ok(responses.every(r => r.status === 200));
  assert.equal((await f.status()).data.lastGrantId, ticket.providerEventId);
  assert.equal((await f.status(reviewer, ticket.providerEventId)).data.coins, 110);
  assert.equal((await f.callback(raw)).data.duplicate, true);
  const next = await f.ticket();
  assert.equal((await f.callback(f.signed(next, { transaction_id: ticket.binding }))).status, 403);
  assert.equal(f.profile.coins.N, "110");
});

test("three verified grants per UTC day, zero XP, no banner changes, next day resets allowance", async () => {
  const f = setup();
  for (let i = 0; i < 3; i++) {
    const t = await f.ticket(); assert.equal(t.rewardCoins, 10);
    assert.equal((await f.callback(f.signed(t))).status, 200);
    assert.equal((await f.status()).data.rewardedAdsRemainingToday, 2 - i);
  }
  assert.equal((await f.issue()).status, 429);
  assert.equal(f.profile.coins.N, "130"); assert.equal(f.profile.xp.N, "350");
  assert.deepEqual(f.items.get("SYSTEM#ADS/BANNERS"), { enabled: { BOOL: true } });
  f.advance(8 * 3600000);
  assert.equal((await f.status()).data.rewardedAdsRemainingToday, 3);
  assert.equal((await f.issue()).status, 201);
});

test("signature, user binding, unit, reward contract and signed claim are mandatory", async () => {
  const f = setup(), t = await f.ticket();
  for (const extra of [{ reward_amount: "2" }, { reward_item: "xp" }, { ad_unit: "123" }, { user_id: other }, { custom_data: "adm:bogus" }]) {
    assert.equal((await f.callback(f.signed(t, extra))).status, 403);
  }
  assert.equal((await f.callback(f.signed(t).replace("fixture", "changed"))).status, 403);
  assert.equal((await f.callback(f.signed(t).replace("key_id=123", "key_id=999"))).status, 403);
  assert.ok((await f.reward(t.providerEventId, reviewer)).status >= 400);
  assert.equal(f.profile.coins.N, "100");
});

test("reviewer eligibility rechecked on status, prepare and callback including Premium and onboarding races", async () => {
  for (const deny of [f => f.setPremium(reviewer), f => f.items.delete(key("ENTITLEMENTS")),
    f => f.items.get(key("ENTITLEMENTS")).plan.S = "UNKNOWN", f => f.profile.onboardingCompleted.BOOL = false]) {
    const f = setup(), t = await f.ticket(); deny(f);
    for (const result of [await f.status(), await f.issue(), await f.callback(f.signed(t))]) assert.ok(result.status >= 400);
    assert.equal(f.profile.coins.N, "100");
    const race = setup(), ticket = await race.ticket();
    race.beforeCommit(() => deny(race));
    assert.ok((await race.callback(race.signed(ticket))).status >= 400);
    assert.equal(race.profile.coins.N, "100");
  }
});

test("lost settlement response, app restart and poll recovery never pay twice", async () => {
  const f = setup(), ticket = await f.ticket(), raw = f.signed(ticket);
  f.loseResponse();
  assert.equal((await f.callback(raw)).status, 500);
  const recovered = (await f.status()).data;
  assert.equal(recovered.lastGrantId, ticket.providerEventId);
  assert.equal(recovered.coins, 110);
  assert.equal((await f.status(reviewer, recovered.lastGrantId)).data.claimStatus, "GRANTED");
  assert.equal((await f.callback(raw)).data.duplicate, true);
  assert.equal(f.profile.coins.N, "110");
});

test("a closed review blocks signed callbacks and polling; a signed probe cannot credit", async () => {
  const f = setup(), ticket = await f.ticket();
  assert.equal((await f.callback(f.signed(ticket, { custom_data: "" }))).status, 200);
  assert.equal(f.profile.coins.N, "100");
  f.row.enabled.BOOL = false; f.row.revokedAt = { S: iso(0) };
  assert.equal((await f.status()).data.available, false);
  assert.equal((await f.status(reviewer, ticket.providerEventId)).status, 503);
  assert.equal((await f.callback(f.signed(ticket))).status, 503);
  assert.equal(f.profile.coins.N, "100");
});

test("review authorization expiry during secret retrieval blocks a new attempt", async () => {
  const f = setup({}, { secretRequest: async () => {
    f.advance(14 * day);
    return { ARN: arn, SecretString: JSON.stringify({ claimKey: Buffer.alloc(32, 7).toString("base64") }) };
  } });
  assert.equal((await f.issue()).status, 503);
  assert.equal(f.writes.length, 0);
});

test("the public checkout cannot authorize even a matching synthetic review record without a private pin", async () => {
  const f = setup({}, { fixtureReviewer: undefined });
  assert.equal((await f.status()).data.available, false);
  assert.equal((await f.issue()).status, 503);
  assert.equal(f.calls.some(c => c.Key?.SK.S === f.row.SK.S), false);
  assert.equal(f.writes.length, 0);
});
