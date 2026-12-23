import assert from "node:assert/strict";
import test from "node:test";
import { adDebug, adDebugError } from "../src/ads/debug.ts";

test("ad diagnostics default off in release and require an explicit build-time opt-in", t => {
  const previous = globalThis.__DEV__, env = process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED, logs = [];
  t.after(() => {
    if (previous === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = previous;
    if (env === undefined) delete process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED; else process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED = env;
  });
  t.mock.method(console, "info", (...args) => logs.push(args));
  delete process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED;
  delete globalThis.__DEV__; adDebug("sdk.ready");
  globalThis.__DEV__ = false; adDebug("sdk.ready");
  assert.deepEqual(logs, []);
  process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED = "true";
  adDebug("consent.blocked", { placement: "banner:HOME", can_request_ads: false });
  assert.deepEqual(logs.pop(), ["[Evrenthia Ads]", "consent.blocked", { placement: "banner:HOME", can_request_ads: false }]);
  globalThis.__DEV__ = true; adDebug("rewarded.confirmation.success", { duplicate: false, remaining: 2 });
  assert.deepEqual(logs, [["[Evrenthia Ads]", "rewarded.confirmation.success", { duplicate: false, remaining: 2 }]]);
});

test("release diagnostics discard arbitrary events, identifiers, objects, credentials and SDK messages", t => {
  const previous = globalThis.__DEV__, logs = [];
  t.after(() => { if (previous === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = previous; });
  globalThis.__DEV__ = true;
  t.mock.method(console, "info", (...args) => logs.push(args));
  adDebug("private-user-event", { code: "ERR_NETWORK" });
  adDebug("banner.load.failed", { code: "googleMobileAds/no-fill", placement: "HOME", mode: "live",
    configured: true, userId: "private-user", unitId: "private-unit", testDeviceId: "private-device",
    binding: "private-binding", customData: "private-claim", message: "private-message", token: "private-token" });
  adDebug("provider.state", { mode: { toString: () => "live", token: "private-token" },
    placement: { toString: () => "HOME" }, configured: "private-string", remaining: 100, custom_data_length: -1, phase: "private-phase" });
  assert.deepEqual(logs, [
    ["[Evrenthia Ads]", "banner.load.failed", { code: "googleMobileAds/no-fill", placement: "HOME", mode: "live", configured: true }],
    ["[Evrenthia Ads]", "provider.state", {}],
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /private-/);
});

test("diagnostics retain only allowlisted error codes, never arbitrary names, messages or request data", () => {
  const jwt = `eyJ${"a".repeat(40)}.payload.signature`, claim = `adm:${"b".repeat(80)}`;
  const details = adDebugError(Object.assign(new Error(`Network failure Bearer short-token ${jwt} ${claim} binding=private-binding`), { code: "ERR_NETWORK" }));
  assert.deepEqual(details, { code: "ERR_NETWORK" });
  assert.doesNotMatch(JSON.stringify(details), new RegExp(`short-token|${jwt}|${claim}|private-binding`));
});

test("diagnostics allowlist API error codes and discard unknown codes or private bodies", () => {
  assert.deepEqual(adDebugError({ response: { data: { binding: "private-binding", providerEventId: "adm:private-claim",
    error: { code: "AD_DAILY_LIMIT", message: "private-user", details: { token: "private-token" } } } } }), { code: "AD_DAILY_LIMIT" });
  for (const error of [null, "private-server-body", { code: "private-transaction", name: "private-user", message: "private-claim" }])
    assert.deepEqual(adDebugError(error), { code: "UNKNOWN" });
});

test("diagnostics recognize both iOS and legacy Android banner no-fill codes", () => {
  for (const code of ["googleMobileAds/no-fill", "googleMobileAds/error-code-no-fill"])
    assert.deepEqual(adDebugError({ code, message: "private-sdk-message", responseInfo: { responseId: "private-response" } }), { code });
});
