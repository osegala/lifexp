import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import axios from "axios";
import { apiRoutes } from "../src/api/routes.ts";
import { apiError } from "../src/api/errors.ts";
import { supportedBannerClient } from "../../backend/functions/get-entitlements/banner-policy.mjs";
import { BannerPolicy } from "../src/ads/banner-policy.ts";
import { FREE_ENTITLEMENTS } from "../src/entitlements/model.ts";

const config = { version: "1.2.1", ios: { bundleIdentifier: "com.osegssteam.evrenthia", buildNumber: "7" },
  extra: { adBuildVariant: "production" }, updates: { enabled: false } };
function headers(constants) {
  const source = ts.transpileModule(readFileSync(new URL("../src/ads/banner-client.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const exports = {};
  new Function("require", "exports", source)(name => {
    assert.equal(name, "expo-constants");
    return { __esModule: true, default: constants, ExecutionEnvironment: { StoreClient: "storeClient" } };
  }, exports);
  return exports.bannerClientHeaders();
}
const native = { expoConfig: config, platform: { ios: { buildNumber: "33" } }, executionEnvironment: "standalone" };
test("production banner requests report native CFBundleVersion, not stale manifest build 7", () => {
  const value = headers(native);
  assert.deepEqual(value, { "X-Evrenthia-Banner-Client": "ios/1.2.1/33/banners-v1" });
  assert.equal(supportedBannerClient(value), true);
  for (const buildNumber of ["19", "20", "32"]) assert.equal(supportedBannerClient(headers({ ...native, platform: { ios: { buildNumber } } })), false);
});
test("Expo Go, Android/web, demo/qualification and malformed metadata cannot opt into public banners", () => {
  for (const value of [{}, { ...native, platform: null }, { ...native, platform: { android: {} } },
    { ...native, executionEnvironment: "storeClient" },
    ...[undefined, {}, { enabled: true }].map(updates => ({ ...native, expoConfig: { ...config, updates } })),
    { ...native, expoConfig: { ...config, ios: { bundleIdentifier: "other" } } },
    ...["testflight-ads", "admob-reward-qualification", undefined].map(adBuildVariant => ({ ...native, expoConfig: { ...config, extra: { adBuildVariant } } })),
    ...[null, "", "033", "33\n", "33.1"].map(buildNumber => ({ ...native, platform: { ios: { buildNumber } } })),
    ...[null, "1.2.0\n", "1.2.0-beta", "01.2.0"].map(version => ({ ...native, expoConfig: { ...config, version } }))]) assert.deepEqual(headers(value), {});
});
test("the shared API client attaches native compatibility to every entitlement GET and overwrites caller metadata", async () => {
  const source = ts.transpileModule(readFileSync(new URL("../src/api/client.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const calls = [], exports = {}; let current = native;
  const imports = { axios: { create: config => axios.create({ ...config, adapter: async request => {
    calls.push(request);
    return { config: request, status: 200, statusText: "OK", headers: {}, data: {} };
  } }) }, "../config/environment": { environment: { apiUrl: "https://fixture.invalid" } },
    "../ads/banner-client": { bannerClientHeaders: () => headers(current) }, "./routes": { apiRoutes }, "./errors": { apiError } };
  new Function("require", "exports", source)(name => { assert.ok(name in imports, name); return imports[name]; }, exports);
  for (let i = 0; i < 3; i++) await exports.api.get(apiRoutes.entitlements, {
    headers: { "x-evrenthia-banner-client": "ios/999.0.0/999/banners-v1", Authorization: "Bearer fixture-only" },
  });
  for (const call of calls) {
    assert.equal(call.headers.get("X-Evrenthia-Banner-Client"), "ios/1.2.1/33/banners-v1");
    assert.equal(call.headers.get("Authorization"), "Bearer fixture-only");
  }
  current = { ...native, platform: null };
  await exports.api.get(apiRoutes.entitlements, { headers: { "X-Evrenthia-Banner-Client": "ios/9.0.0/999/banners-v1" } });
  assert.equal(calls.at(-1).headers.has("X-Evrenthia-Banner-Client"), false);
  current = native;
  for (const url of ["/me", "/tasks", "https://unrelated.invalid/entitlements"]) {
    await exports.api.get(url); assert.equal(calls.at(-1).headers.has("X-Evrenthia-Banner-Client"), false);
  }
});
test("compatible header does not bypass OFF, consent/account scope, offline denial or 30-second memory-only lease", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); let clock = 0, permission = false, failure = false;
  const policy = new BannerPolicy(async () => {
    assert.equal(supportedBannerClient(headers(native)), true);
    if (failure) throw new Error("offline");
    return { ...FREE_ENTITLEMENTS, bannerAds: { version: 1, enabled: permission, maxAgeSeconds: 30 } };
  }, () => clock);
  t.after(() => policy.setScope(null, false));
  const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  policy.setScope("fixture", true); await tick(); assert.equal(policy.permits("fixture"), false);
  permission = true; clock += 15_000; t.mock.timers.tick(15_000); await tick();
  assert.equal(policy.permits("fixture"), true); assert.equal(policy.permits("other"), false);
  failure = true; clock += 15_000; t.mock.timers.tick(15_000); await tick(); assert.equal(policy.permits("fixture"), false);
  clock += 30_000; t.mock.timers.tick(30_000); await tick(); assert.equal(policy.getSnapshot(), false);
  policy.setScope(null, false); assert.equal(policy.getSnapshot(), false);
});
