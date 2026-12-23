import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readBannerPolicy, bannerPolicyKey, disabledBannerPolicy, bannerQualificationMaxDurationMs } from "../test-support/qualification-banner-policy.mjs";
import * as entitlements from "../layers/api-shared/nodejs/entitlements.mjs";
import * as http from "../layers/api-shared/nodejs/http.mjs";

const resolvedSource = readFileSync(new URL("../functions/get-entitlements/resolved-entitlement.mjs", import.meta.url), "utf8")
  .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, (_, fields, path) => `const {${fields}}=imports[${JSON.stringify(path)}];`)
  .replace("export async function", "async function");
const readResolvedEntitlement = new Function("imports", `${resolvedSource}\nreturn readResolvedEntitlement;`)({
  "/opt/nodejs/entitlements.mjs": entitlements, "/opt/nodejs/http.mjs": http,
});

const free = entitlements.freeEntitlement();
const now = 1_800_000_000_000;
const configured = {
  ...bannerPolicyKey, schemaVersion: { N: "2" }, enabled: { BOOL: true },
  qualification: { M: {
    enabled: { BOOL: true }, closed: { BOOL: false }, sessionId: { S: "00000000-0000-4000-8000-000000000001" },
    userIds: { SS: ["owner"] }, issuedAtEpochMs: { N: String(now) },
    expiresAtEpochMs: { N: String(now + bannerQualificationMaxDurationMs) },
  } },
};
class GetItemCommand { constructor(input) { this.input = input; } }
const read = (item, userId = "owner", entitlement = free, clock = () => now) =>
  readBannerPolicy({ send: async () => ({ Item: item }) }, "fixture", GetItemCommand, entitlement, userId, clock);
function changedSession(fields) {
  return { ...configured, qualification: { M: { ...configured.qualification.M, ...fields } } };
}

test("only one exact authenticated Free identity gets the unchanged Build 19 wire permission", async () => {
  const calls = [], client = { send: async (command, options) => {
    calls.push(command.input); assert.ok(options.abortSignal instanceof AbortSignal); return { Item: configured };
  } };
  assert.deepEqual(await readBannerPolicy(client, "fixture", GetItemCommand, free, "owner", () => now),
    { version: 1, enabled: true, maxAgeSeconds: 30 });
  assert.deepEqual(calls, [{ TableName: "fixture", Key: bannerPolicyKey, ConsistentRead: true }]);
  assert.deepEqual(await read(configured, "other"), disabledBannerPolicy());
  assert.deepEqual(await read(configured, "Owner"), disabledBannerPolicy(), "identity comparison is exact");
  assert.equal((await read(configured, "owner", { ...free, subscriptionStatus: "EXPIRED" })).enabled, true);
  for (const userId of [undefined, null, "", " owner", "owner\n", "a".repeat(129)]) {
    await readBannerPolicy({ send: () => assert.fail("invalid identity must not read configuration") },
      "fixture", GetItemCommand, free, userId);
  }
});

test("Premium, unknown and inconsistent entitlement states never read the banner configuration", async () => {
  for (const entitlement of [null, {}, { ...free, plan: "PREMIUM", premium: true, adsEnabled: false },
    { ...free, premium: true }, { ...free, adsEnabled: false }, { ...free, subscriptionStatus: "UNKNOWN" }]) {
    assert.deepEqual(await readBannerPolicy({ send: () => assert.fail("ineligible entitlement must not read configuration") },
      "fixture", GetItemCommand, entitlement, "owner"), disabledBannerPolicy());
  }
});

test("master OFF and session kill independently override an otherwise valid qualification", async () => {
  assert.deepEqual(await read({ ...configured, enabled: { BOOL: false } }), disabledBannerPolicy());
  assert.deepEqual(await read(changedSession({ enabled: { BOOL: false } })), disabledBannerPolicy());
  assert.deepEqual(await read(changedSession({ closed: { BOOL: true } })), disabledBannerPolicy());
});

test("missing, legacy global and malformed configuration always deny", async t => {
  const invalid = [undefined, {}, { ...configured, schemaVersion: { N: "1" } },
    { ...bannerPolicyKey, schemaVersion: { N: "1" }, enabled: { BOOL: true } },
    { ...configured, schemaVersion: undefined }, { ...configured, enabled: { S: "true" } },
    { ...configured, PK: { S: "USER#attacker" } }, { ...configured, SK: { S: "PROFILE" } },
    { ...configured, qualification: undefined }, changedSession({ enabled: { S: "true" } }),
    changedSession({ closed: undefined }), changedSession({ closed: { S: "false" } }),
    changedSession({ sessionId: undefined }), changedSession({ sessionId: { S: "bad-session" } }),
    changedSession({ userIds: undefined }), changedSession({ userIds: { SS: [] } }),
    changedSession({ userIds: { SS: ["owner", "other"] } }), changedSession({ userIds: { S: "owner" } }),
    changedSession({ issuedAtEpochMs: undefined }), changedSession({ expiresAtEpochMs: undefined }),
    changedSession({ issuedAtEpochMs: { N: String(now + 1) } }),
    changedSession({ expiresAtEpochMs: { N: String(now + bannerQualificationMaxDurationMs + 1) } }),
    changedSession({ expiresAtEpochMs: { N: String(now) } }),
  ];
  for (const field of ["issuedAtEpochMs", "expiresAtEpochMs"]) {
    for (const N of ["NaN", "Infinity", "-Infinity", "1e12", "1.5", "-1", "0", " 1800000000000", "9007199254740992"]) {
      invalid.push(changedSession({ [field]: { N } }));
    }
  }
  const before = structuredClone(free);
  for (const item of invalid) assert.deepEqual(await read(item), disabledBannerPolicy());
  const logs = []; t.mock.method(console, "info", value => logs.push(value));
  assert.deepEqual(await readBannerPolicy({ send: async () => { throw new Error("private subject and AWS details"); } },
    "fixture", GetItemCommand, free, "owner"), disabledBannerPolicy());
  assert.deepEqual(logs, ['{"event":"banner_policy","code":"BANNER_POLICY_UNAVAILABLE"}']);
  assert.deepEqual(free, before);
});

test("a full 30-second lease fits before expiry; delayed reads and bad clocks cannot extend the session", async () => {
  const expires = now + bannerQualificationMaxDurationMs;
  assert.equal((await read(configured, "owner", free, () => expires - 30_000)).enabled, true);
  for (const clock of [expires - 29_999, expires, expires + 1, NaN, Infinity, now - 1]) {
    assert.deepEqual(await read(configured, "owner", free, () => clock), disabledBannerPolicy());
  }
  let time = expires - 30_001;
  const client = { send: async () => { time += 2; return { Item: configured }; } };
  assert.equal((await readBannerPolicy(client, "fixture", GetItemCommand, free, "owner", () => time)).enabled, false,
    "eligibility is checked after a delayed consistent read, not before it");
});

test("concurrent requests use independent complete snapshots; no server grant or allowlist is cached", async () => {
  let current = structuredClone(configured), release, reads = 0;
  const client = { send: async command => {
    assert.equal(command.input.ConsistentRead, true); reads++;
    const snapshot = structuredClone(current);
    if (reads === 1) await new Promise(resolve => { release = resolve; });
    return { Item: snapshot };
  } };
  const request = id => readBannerPolicy(client, "fixture", GetItemCommand, free, id, () => now);
  const inFlight = request("owner");
  current = { ...configured, enabled: { BOOL: false } };
  assert.equal((await request("owner")).enabled, false);
  release(); assert.equal((await inFlight).enabled, true, "a pre-kill read can complete; its client lease is still bounded");
  assert.equal((await request("owner")).enabled, false);
  current = changedSession({ enabled: { BOOL: false }, userIds: { SS: ["other"] } });
  const results = await Promise.all([request("owner"), request("other")]);
  assert.ok(results.every(p => !p.enabled), "cannot combine old enabled state with a new allowlist");
  assert.equal(reads, 5);
});

function fixture({ config = configured, premium = false, active = true, entitlementItem } = {}) {
  const reads = [];
  class DynamoDBClient { async send({ input }) {
    reads.push(input); assert.equal(input.ConsistentRead, true);
    if (input.Key.SK.S === "PROFILE") return { Item: active ? { ...input.Key, onboardingCompleted: { BOOL: true } } : undefined };
    if (input.Key.SK.S === "ENTITLEMENTS") return { Item: entitlementItem !== undefined ? { ...input.Key, ...entitlementItem }
      : premium ? { ...input.Key, plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, source: { S: "APPLE" } } : undefined };
    assert.deepEqual(input.Key, bannerPolicyKey); return { Item: config };
  } }
  const imports = { "@aws-sdk/client-dynamodb": { DynamoDBClient, GetItemCommand }, "./resolved-entitlement.mjs": { readResolvedEntitlement },
    "/opt/nodejs/http.mjs": http, "./banner-policy.mjs": { readBannerPolicy: (...args) => readBannerPolicy(...args.slice(0, 5), () => now) } };
  const code = readFileSync(new URL("../functions/get-entitlements/index.mjs", import.meta.url), "utf8")
    .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, (_, fields, path) => `const {${fields.replace(/\bas\b/g, ":")}}=imports[${JSON.stringify(path)}];`)
    .replace("export const handler", "const handler");
  return { reads, handler: new Function("imports", "process", `${code}\nreturn handler;`)(imports, { env: { TABLE_NAME: "fixture" } }) };
}
const authenticated = { requestContext: { authorizer: { jwt: { claims: { sub: "owner" } } } },
  queryStringParameters: { enabled: "true", userId: "owner" }, body: '{"bannerAds":{"enabled":true},"userId":"owner"}' };

test("endpoint uses only JWT identity; preserves subscription fields and denies unauthenticated/inactive/Premium users", async () => {
  const f = fixture();
  assert.equal((await f.handler({})).statusCode, 401); assert.equal(f.reads.length, 0);
  const response = await f.handler(authenticated), { bannerAds, ...legacy } = JSON.parse(response.body);
  assert.equal(response.statusCode, 200); assert.deepEqual(legacy, free);
  assert.deepEqual(bannerAds, { version: 1, enabled: true, maxAgeSeconds: 30 });
  assert.match(response.headers["Cache-Control"], /no-store/);
  assert.equal(response.body.includes("sessionId"), false); assert.equal(response.body.includes("userIds"), false);
  const forged = { ...authenticated, requestContext: { authorizer: { jwt: { claims: { sub: "other" } } } } };
  assert.equal(JSON.parse((await f.handler(forged)).body).bannerAds.enabled, false, "query/body cannot impersonate the allowlisted sub");
  const denied = await fixture({ config: { ...configured, enabled: { BOOL: false } } }).handler(authenticated);
  assert.equal(JSON.parse(denied.body).bannerAds.enabled, false);
  const p = fixture({ premium: true }), result = await p.handler(authenticated);
  assert.equal(JSON.parse(result.body).premium, true); assert.equal(JSON.parse(result.body).bannerAds.enabled, false);
  assert.equal(p.reads.some(i => i.Key.PK.S === "SYSTEM#ADS"), false);
  const inactive = fixture({ active: false }); assert.equal((await inactive.handler(authenticated)).statusCode, 403);
  assert.equal(inactive.reads.length, 1);
});

test("unresolved stored subscriptions cannot become Free banner grants or leak stored fields", async () => {
  for (const entitlementItem of [
    {}, { plan: { S: "UNKNOWN" }, subscriptionStatus: { S: "FREE" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "UNKNOWN" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, expiresAt: { S: "private-invalid-expiry" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, expiresAt: { N: "42" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, expiresAt: { S: "0" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, expiresAt: { S: "2020-02-31T00:00:00Z" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "CANCELED" } },
    { plan: { S: "FREE" }, subscriptionStatus: { S: "ACTIVE" } },
  ]) {
    const f = fixture({ entitlementItem });
    const result = await f.handler(authenticated);
    assert.equal(result.statusCode, 503);
    assert.equal(JSON.parse(result.body).error.code, "ENTITLEMENTS_UNAVAILABLE");
    assert.equal(result.body.includes("private-invalid-expiry"), false);
    assert.equal(f.reads.some(i => i.Key.PK.S === "SYSTEM#ADS"), false, "never reach either public or qualification policy");
  }
});

test("resolved Free and expired subscriptions retain legacy responses; unexpired cancellation and grace suppress banners", async () => {
  for (const entitlementItem of [
    { plan: { S: "FREE" }, subscriptionStatus: { S: "FREE" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "ACTIVE" }, expiresAt: { S: "2020-01-01T00:00:00Z" } },
    { plan: { S: "PREMIUM" }, subscriptionStatus: { S: "EXPIRED" } },
  ]) {
    const result = await fixture({ entitlementItem }).handler(authenticated);
    assert.equal(result.statusCode, 200); assert.equal(JSON.parse(result.body).bannerAds.enabled, true);
  }
  for (const status of ["CANCELED", "GRACE_PERIOD"]) {
    for (const expiry of ["2099-01-01T00:00:00Z", "2099-01-01T00:00:00.123Z", "2099-01-01T00:00:00-05:00"]) {
      const f = fixture({ entitlementItem: { plan: { S: "PREMIUM" }, subscriptionStatus: { S: status }, expiresAt: { S: expiry } } });
      const result = JSON.parse((await f.handler(authenticated)).body);
      assert.equal(result.premium, true); assert.equal(result.bannerAds.enabled, false);
      assert.equal(f.reads.some(i => i.Key.PK.S === "SYSTEM#ADS"), false);
    }
  }
});
