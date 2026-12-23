import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../layers/api-shared/nodejs/http.mjs";

const arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:fixture/claim-key-AbCd12";
const key = Buffer.alloc(32, 255).toString("base64"); // Synthetic fixture, never a production credential.
function reader(request, signals = AbortSignal) {
  const calls = [], configs = [];
  let clock = 1000;
  class GetSecretValueCommand { constructor(input) { this.input = input; } }
  class SecretsManagerClient {
    constructor(config) { configs.push(config); }
    async send(command, options) { calls.push({ input: command.input, options }); return request(command.input, options); }
  }
  const source = readFileSync(new URL("../functions/ad-rewards/claim-secret.mjs", import.meta.url), "utf8")
    .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, (_, members, path) => `const {${members}} = imports[${JSON.stringify(path)}];`)
    .replace(/export /g, "");
  const imports = { "@aws-sdk/client-secrets-manager": { GetSecretValueCommand, SecretsManagerClient }, "/opt/nodejs/http.mjs": { ApiError } };
  return { ...new Function("imports", "Date", "AbortSignal", `${source}; return {getAdMobClaimKey,validClaimKey,validClaimSecretArn};`)(imports, { now: () => clock }, signals),
    calls, configs, advance: milliseconds => { clock += milliseconds; } };
}
const value = id => ({ ARN: id, SecretString: JSON.stringify({ claimKey: key }) });
const safeFailure = error => error.statusCode === 503 && error.code === "AD_PROVIDER_UNAVAILABLE"
  && !JSON.stringify(error).includes(key) && error.message === "Rewarded ads are unavailable.";

test("claim keys require canonical standard Base64 of exactly 32 bytes", () => {
  const f = reader();
  assert.equal(f.validClaimKey(key), true);
  for (const invalid of [undefined, null, "", key.trimEnd() + "\n", key.slice(0, -1), key.replaceAll("/", "_"),
    key.slice(0, 42) + "9=", Buffer.alloc(31).toString("base64"), Buffer.alloc(33).toString("base64"), "0".repeat(64)]) {
    assert.equal(f.validClaimKey(invalid), false);
  }
});

test("secret fetches use exact ARN, AWSCURRENT, bounded timeout, single SDK attempt and warm cache", async () => {
  let timeout;
  const f = reader(async input => value(input.SecretId), { timeout: milliseconds => { timeout = milliseconds; return AbortSignal.timeout(milliseconds); }, any: AbortSignal.any });
  assert.equal(await f.getAdMobClaimKey(arn), key);
  assert.equal(await f.getAdMobClaimKey(arn), key);
  assert.deepEqual(f.configs, [{ maxAttempts: 1 }]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].input, { SecretId: arn, VersionStage: "AWSCURRENT" });
  assert.equal(timeout, 2000); assert.equal(f.calls[0].options.abortSignal.aborted, false);
  f.advance(300000);
  assert.equal(await f.getAdMobClaimKey(arn), key); assert.equal(f.calls.length, 2);
});

test("concurrent requests coalesce, different ARNs stay separate, expired cache cannot mask fetch failure", async () => {
  let release, fail = false;
  const f = reader(async input => { if (fail) throw new Error(key); await new Promise(resolve => { release = resolve; }); return value(input.SecretId); });
  const a = f.getAdMobClaimKey(arn), b = f.getAdMobClaimKey(arn);
  assert.equal(f.calls.length, 1); release();
  assert.deepEqual(await Promise.all([a, b]), [key, key]);
  f.advance(300000); fail = true;
  await assert.rejects(f.getAdMobClaimKey(arn), safeFailure);
  await assert.rejects(f.getAdMobClaimKey(arn.replace("AbCd12", "EfGh34")), safeFailure);
  assert.equal(f.calls.length, 3);
});

test("wrong ARN, binary, malformed/empty JSON and invalid key fail safely and are not cached", async () => {
  for (const invalid of [{ ...value(arn), ARN: arn + "wrong" }, { ...value(arn), SecretBinary: new Uint8Array([1]) }, {},
    { ARN: arn, SecretString: key }, ...[null, [], {}, { claimKey: key.slice(0, -1) }, { claimKey: 7 }]
      .map(secret => ({ ARN: arn, SecretString: JSON.stringify(secret) }))]) {
    const f = reader(async () => invalid);
    await assert.rejects(f.getAdMobClaimKey(arn), safeFailure);
    await assert.rejects(f.getAdMobClaimKey(arn), safeFailure);
    assert.equal(f.calls.length, 2);
  }
});

test("invalid ARN and pre-aborted callers never fetch; timed-out responses never enter cache", async () => {
  const f = reader(async input => value(input.SecretId));
  for (const invalid of [undefined, "", "fixture/claim-key", "arn:aws:secretsmanager:us-east-2:123456789012:secret:incomplete"]) {
    await assert.rejects(f.getAdMobClaimKey(invalid), safeFailure);
  }
  await assert.rejects(f.getAdMobClaimKey(arn, AbortSignal.abort()), safeFailure);
  assert.equal(f.calls.length, 0);
  const g = reader(async input => value(input.SecretId), { timeout: () => AbortSignal.abort() });
  await assert.rejects(g.getAdMobClaimKey(arn), safeFailure);
  await assert.rejects(g.getAdMobClaimKey(arn), safeFailure);
  assert.equal(g.calls.length, 2);
});

test("fresh diagnostic reads bypass both warm cache and in-flight coalescing without stale fallback", async () => {
  let fail = false;
  const f = reader(async input => { if (fail) throw new Error(key); return value(input.SecretId); });
  await f.getAdMobClaimKey(arn);
  await Promise.all([f.getAdMobClaimKey(arn, undefined, { fresh: true }), f.getAdMobClaimKey(arn, undefined, { fresh: true })]);
  assert.equal(f.calls.length, 3);
  fail = true;
  await assert.rejects(f.getAdMobClaimKey(arn, undefined, { fresh: true }), safeFailure);
  assert.equal(f.calls.length, 4);
  // A fresh diagnostic never replaces the normal validated cache or exposes a cached key on failure.
  assert.equal(await f.getAdMobClaimKey(arn), key); assert.equal(f.calls.length, 4);
});
