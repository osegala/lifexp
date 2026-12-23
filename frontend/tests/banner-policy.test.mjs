import test from "node:test";
import assert from "node:assert/strict";
import { BannerPolicy, permitsBanners, BANNER_POLICY_MAX_AGE_MS, BANNER_POLICY_REFRESH_MS, BANNER_POLICY_TIMEOUT_MS } from "../src/ads/banner-policy.ts";
import { FREE_ENTITLEMENTS, normalizeEntitlements } from "../src/entitlements/model.ts";
import { readBannerPolicy, bannerPolicyKey, bannerQualificationMaxDurationMs } from "../../backend/test-support/qualification-banner-policy.mjs";

const enabled = { ...FREE_ENTITLEMENTS, bannerAds: { version: 1, enabled: true, maxAgeSeconds: 30 } };
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test("banner permission is independent of Premium and old-client entitlement normalization", () => {
  assert.equal(permitsBanners(enabled), true);
  assert.deepEqual(normalizeEntitlements(enabled), FREE_ENTITLEMENTS);
  for (const value of [FREE_ENTITLEMENTS, { ...enabled, bannerAds: {} },
    { ...enabled, plan: "PREMIUM" }, { ...enabled, premium: undefined },
    { ...enabled, bannerAds: { ...enabled.bannerAds, enabled: "true" } },
    { ...enabled, bannerAds: { ...enabled.bannerAds, enabled: false } },
    { ...enabled, bannerAds: { ...enabled.bannerAds, version: 2 } },
    { ...enabled, bannerAds: { ...enabled.bannerAds, maxAgeSeconds: 999999 } },
    { ...enabled, plan: "PREMIUM", premium: true, subscriptionStatus: "ACTIVE", adsEnabled: false }]) {
    assert.equal(Boolean(permitsBanners(value)), false);
  }
  for (const value of [null, { ...enabled, premium: true }]) assert.throws(() => permitsBanners(value));
});

function fixture(t, fetchPolicy) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 100;
  const p = new BannerPolicy(fetchPolicy, () => clock);
  t.after(() => p.setScope(null, false));
  return { p, advance(ms) { clock += ms; t.mock.timers.tick(ms); }, setClock(value) { clock = value; } };
}

test("missing/error permission stays off; successful refreshes do not persist or remount an unchanged grant", async t => {
  let value = FREE_ENTITLEMENTS, fail = false;
  const f = fixture(t, async () => { if (fail) throw new Error("private response"); return value; }), events = [];
  f.p.subscribe(() => events.push(f.p.getSnapshot()));
  assert.equal(f.p.getSnapshot(), false); f.p.setScope("owner", true); await tick(); assert.equal(f.p.getSnapshot(), false);
  value = enabled; f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), true);
  f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), true);
  fail = true; f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), false);
  assert.ok(events.includes(true));
});

test("kill switch disables at refresh; leases expire even with a hanging request and no offline grant", async t => {
  let value = enabled, hanging = false;
  const f = fixture(t, () => hanging ? new Promise(() => {}) : Promise.resolve(value));
  f.p.setScope("owner", true); await tick(); assert.equal(f.p.getSnapshot(), true);
  value = { ...enabled, bannerAds: { ...enabled.bannerAds, enabled: false } };
  f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), false);
  value = enabled; f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), true);
  hanging = true; f.advance(BANNER_POLICY_REFRESH_MS); await tick();
  f.advance(BANNER_POLICY_TIMEOUT_MS); await tick(); assert.equal(f.p.getSnapshot(), false);
  f.advance(BANNER_POLICY_MAX_AGE_MS); await tick(); assert.equal(f.p.getSnapshot(), false);
});

test("backgrounding, route exit and account change immediately revoke; delayed old responses cannot reenable", async t => {
  const requests = [];
  const f = fixture(t, (user, signal) => { const request = deferred(); requests.push({ user, signal, ...request }); return request.promise; });
  f.p.setScope("owner", true); f.p.setScope(null, false); assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve(enabled); await tick(); assert.equal(f.p.getSnapshot(), false);
  f.p.setScope("owner", true); requests[1].resolve(enabled); await tick(); assert.equal(f.p.getSnapshot(), true);
  assert.equal(f.p.permits("owner"), true); assert.equal(f.p.permits("other"), false);
  assert.equal(f.p.permits(null), false, "rendering a different account must deny before passive scope effects run");
  f.p.setScope("other", true); assert.equal(f.p.getSnapshot(), false); requests[2].resolve(FREE_ENTITLEMENTS); await tick();
  assert.equal(f.p.getSnapshot(), false);
  f.p.setScope(null, false); f.advance(90_000); await tick(); assert.equal(requests.length, 3);
});

test("expired, malformed, nonfinite or backwards-clock responses never grant a new permission", async t => {
  const request = deferred(), f = fixture(t, () => request.promise);
  f.p.setScope("owner", true); f.setClock(100 + BANNER_POLICY_MAX_AGE_MS);
  request.resolve(enabled); await tick(); assert.equal(f.p.getSnapshot(), false);
  f.setClock(NaN); f.p.setScope("other", true); await tick(); assert.equal(f.p.getSnapshot(), false);
  f.setClock(100); f.p.setScope("third", true); await tick(); assert.equal(f.p.getSnapshot(), true);
  f.setClock(99); assert.equal(f.p.getSnapshot(), false);
});

test("Build 19 consumes qualification grants without a new wire format; final leases cannot cross session expiry", async t => {
  const issuedAt = 1_800_000_000_000, expiresAt = issuedAt + bannerQualificationMaxDurationMs;
  let serverTime = expiresAt - BANNER_POLICY_MAX_AGE_MS;
  let item = { ...bannerPolicyKey, schemaVersion: { N: "2" }, enabled: { BOOL: true }, qualification: { M: {
    enabled: { BOOL: true }, closed: { BOOL: false }, sessionId: { S: "00000000-0000-4000-8000-000000000001" },
    userIds: { SS: ["owner"] }, issuedAtEpochMs: { N: String(issuedAt) }, expiresAtEpochMs: { N: String(expiresAt) },
  } } };
  const f = fixture(t, async userId => ({ ...FREE_ENTITLEMENTS, bannerAds: await readBannerPolicy(
    { send: async () => ({ Item: item }) }, "fixture", class {}, FREE_ENTITLEMENTS, userId, () => serverTime) }));
  f.p.setScope("owner", true); await tick(); assert.equal(f.p.getSnapshot(), true);
  // A refresh in the final 30 seconds is denied; the last possible old grant also expires in time.
  serverTime += BANNER_POLICY_REFRESH_MS; f.advance(BANNER_POLICY_REFRESH_MS); await tick();
  assert.equal(f.p.getSnapshot(), false);
  serverTime = expiresAt; f.advance(BANNER_POLICY_REFRESH_MS); await tick(); assert.equal(f.p.getSnapshot(), false);
  // A new instance never restores permission from stored entitlements, and other identities cannot qualify.
  f.p.setScope("other", true); await tick(); assert.equal(f.p.getSnapshot(), false);
  item = { ...item, enabled: { BOOL: false } }; serverTime = issuedAt;
  f.p.setScope("owner", true); await tick(); assert.equal(f.p.getSnapshot(), false);
});
