import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

// The same suite can run against the final ZIP and immutable deployed layer bytes.
const directory = process.env.EVRENTHIA_PUBLIC_PACKAGE_DIR ?? fileURLToPath(new URL("../functions/get-entitlements/", import.meta.url));
const layer = process.env.EVRENTHIA_SHARED_LAYER_DIR ?? fileURLToPath(new URL("../layers/api-shared/nodejs/", import.meta.url));
const model = await import(pathToFileURL(join(layer, "entitlements.mjs")));
const http = await import(pathToFileURL(join(layer, "http.mjs")));
const policy = await import(pathToFileURL(join(directory, "banner-policy.mjs")));
const read = name => readFileSync(join(directory, name), "utf8");
const rewrite = source => source.replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g,
  (_, fields, path) => `const {${fields.replace(/\bas\b/g, ":")}}=imports[${JSON.stringify(path)}];`);
const resolved = new Function("imports", rewrite(read("resolved-entitlement.mjs")).replace("export async function", "async function")
  + "\nreturn readResolvedEntitlement;")({ "/opt/nodejs/entitlements.mjs": model, "/opt/nodejs/http.mjs": http });
const header = { "X-Evrenthia-Banner-Client": "ios/1.2.0/33/banners-v1" };
const control = { ...policy.bannerPolicyKey, schemaVersion: { N: "1" }, enabled: { BOOL: true },
  qualification: { M: { enabled: { BOOL: false }, closed: { BOOL: true } } } };
const event = { headers: header, requestContext: { authorizer: { jwt: { claims: { sub: "fixture-only" } } } } };
const record = (plan, status, expiry) => ({ plan: { S: plan }, subscriptionStatus: { S: status }, ...(expiry ? { expiresAt: { S: expiry } } : {}) });
function fixture(item, config = control, { active = true, failure } = {}) {
  const reads = [];
  class GetItemCommand { constructor(input) { this.input = input; } }
  class DynamoDBClient { async send({ input }, options) {
    reads.push(input); assert.equal(input.ConsistentRead, true);
    if (input.Key.SK.S === "PROFILE") return { Item: active ? { ...input.Key, onboardingCompleted: { BOOL: true } } : undefined };
    if (input.Key.SK.S === "ENTITLEMENTS") {
      if (failure === "entitlement") throw new Error("fictional read failure");
      return { Item: item === undefined || item === null ? item : { ...input.Key, ...item } };
    }
    assert.deepEqual(input.Key, policy.bannerPolicyKey); assert.ok(options.abortSignal instanceof AbortSignal);
    if (failure === "control") throw new Error("fictional private request details");
    return { Item: config };
  } }
  const imports = { "@aws-sdk/client-dynamodb": { DynamoDBClient, GetItemCommand },
    "./resolved-entitlement.mjs": { readResolvedEntitlement: resolved }, "./banner-policy.mjs": policy, "/opt/nodejs/http.mjs": http };
  return { reads, handler: new Function("imports", "process", rewrite(read("index.mjs")).replace("export const handler", "const handler")
    + "\nreturn handler;")(imports, { env: { TABLE_NAME: "fixture-only" } }) };
}
const cases = [
  ["verified absent legacy row", undefined, 200, true], ["Free", record("FREE", "FREE"), 200, true],
  ["expired Premium", record("PREMIUM", "ACTIVE", "2020-01-01T00:00:00Z"), 200, true],
  ["explicitly expired", record("PREMIUM", "EXPIRED"), 200, true],
  ["active Premium", record("PREMIUM", "ACTIVE"), 200, false],
  ["canceled paid period", record("PREMIUM", "CANCELED", "2099-01-01T00:00:00Z"), 200, false],
  ["grace", record("PREMIUM", "GRACE_PERIOD", "2099-01-01T00:00:00Z"), 200, false],
  ["unknown plan", record("UNKNOWN", "FREE"), 503, false], ["unknown status", record("PREMIUM", "UNKNOWN"), 503, false],
  ["unresolved cancellation", record("PREMIUM", "CANCELED"), 503, false],
  ["malformed expiry", record("PREMIUM", "ACTIVE", "invalid"), 503, false],
  ["malformed row", {}, 503, false], ["null row", null, 503, false],
];
for (const [name, item, status, allowed] of cases) test(`public safeguard: ${name}`, async () => {
  const f = fixture(item), response = await f.handler(event), result = JSON.parse(response.body);
  assert.equal(response.statusCode, status); assert.equal(result.bannerAds?.enabled ?? false, allowed);
  if (status === 503) { assert.equal(result.error.code, "ENTITLEMENTS_UNAVAILABLE"); assert.equal(f.reads.length, 2); }
  else {
    assert.deepEqual(result.bannerAds, { version: 1, enabled: allowed, maxAgeSeconds: 30 });
    assert.match(response.headers["Cache-Control"], /no-store/);
    assert.equal(result.premium, !allowed); assert.equal(f.reads.length, allowed ? 3 : 2);
  }
});
test("public version floor denies missing, old, malformed, duplicate, Android and wrong-contract headers", async () => {
  assert.deepEqual(policy.minimumBannerClient, { version: "1.2.0", build: 33 });
  const rejected = [undefined, null, {}, [], { "User-Agent": "Evrenthia/33" }, ...[
    "ios/1.1.0/99/banners-v1", "ios/1.2.0/32/banners-v1", "ios/1.2.0/19/banners-v1", "ios/1.2.0/20/banners-v1",
    "ios/1.2.0/033/banners-v1", "ios/1.2.0/33/banners-v2", "android/1.2.0/33/banners-v1", "ios/1.2.0/33/banners-v1,ios/1.2.0/34/banners-v1",
    " ios/1.2.0/33/banners-v1", "ios/1.2.0/33/banners-v1\n", "ios/1.2.0-beta/33/banners-v1", "ios/01.2.0/33/banners-v1",
  ].map(value => ({ "X-Evrenthia-Banner-Client": value })), { ...header, "x-evrenthia-banner-client": header["X-Evrenthia-Banner-Client"] }];
  for (const headers of rejected) {
    const f = fixture(); assert.equal(policy.supportedBannerClient(headers), false);
    const r = await f.handler({ ...event, headers }); assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).bannerAds.enabled, false); assert.equal(f.reads.length, 2);
  }
  for (const value of ["ios/1.2.0/33/banners-v1", "ios/1.2.0/34/banners-v1", "ios/1.2.1/35/banners-v1", "ios/2.0.0/40/banners-v1"]) {
    assert.equal(policy.supportedBannerClient({ "x-evrenthia-banner-client": value }), true);
  }
});
test("master OFF, qualification config, missing and malformed public config all deny", async () => {
  for (const config of [null, {}, { ...control, enabled: { BOOL: false } }, { ...control, enabled: { S: "true" } },
    { ...control, schemaVersion: { N: "2" } }, { ...control, qualification: undefined },
    { ...control, qualification: { M: { enabled: { BOOL: true }, closed: { BOOL: false } } } },
    { ...control, qualification: { M: { ...control.qualification.M, sessionId: { S: "fixture-closed" } } } },
    { ...control, PK: { S: "USER#fixture-only" } }, { ...control, SK: { S: "PROFILE" } }]) {
    const f = fixture(undefined, config), r = await f.handler(event); assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).bannerAds.enabled, false);
  }
});
test("authorization and active-player checks cannot be replaced by a version or client-supplied plan", async () => {
  const f = fixture(); assert.equal((await f.handler({ headers: header })).statusCode, 401); assert.equal(f.reads.length, 0);
  assert.equal((await fixture(undefined, control, { active: false }).handler(event)).statusCode, 403);
  const premium = await fixture(record("PREMIUM", "ACTIVE")).handler({ ...event, body: '{"plan":"FREE","bannerAds":{"enabled":true}}', queryStringParameters: { plan: "FREE" } });
  assert.equal(JSON.parse(premium.body).bannerAds.enabled, false);
  for (const userId of ["", " fixture", "fixture\n", "a".repeat(129)]) {
    assert.equal((await policy.readBannerPolicy({ send: () => assert.fail("invalid identity read") }, "fixture", class {}, model.freeEntitlement(), userId, header)).enabled, false);
  }
});
test("offline/timeout reads fail closed, never leak private error contents and never use cached server grants", async t => {
  const info = []; t.mock.method(console, "info", x => info.push(x)); t.mock.method(console, "error", () => {});
  assert.equal((await fixture(undefined, control, { failure: "entitlement" }).handler(event)).statusCode, 500);
  const f = fixture(undefined, control, { failure: "control" });
  assert.equal(JSON.parse((await f.handler(event)).body).bannerAds.enabled, false);
  assert.deepEqual(info, ['{"event":"banner_policy","code":"BANNER_POLICY_UNAVAILABLE"}']);
  const closed = { ...control, enabled: { BOOL: false } };
  let item = control, release, count = 0;
  const client = { send: async () => { const snapshot = item; if (++count === 1) await new Promise(r => { release = r; }); return { Item: snapshot }; } };
  const request = () => policy.readBannerPolicy(client, "fixture", class {}, model.freeEntitlement(), "fixture-only", header);
  const inFlight = request(); item = closed; assert.equal((await request()).enabled, false);
  release(); assert.equal((await inFlight).enabled, true, "pre-OFF consistent read remains subject to client lease");
  assert.equal((await request()).enabled, false);
});
