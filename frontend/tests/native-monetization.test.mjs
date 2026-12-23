import { noticeJsxRuntime, noticeImport } from "./notice-test-support.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { BillingClient } from "../src/billing/client.ts";
import { resolveAdMode } from "../src/ads/model.ts";
import { apiError } from "../src/api/errors.ts";
import { apiRoutes } from "../src/api/routes.ts";
import * as theme from "../src/theme/theme.ts";
import * as adDiagnostics from "../src/ads/debug.ts";

const require = createRequire(import.meta.url);
const adBuild = require("../config/ad-build.js");
function load(path, imports) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  new Function("require", "exports", code)(id => { if (id === "react/jsx-runtime") return noticeJsxRuntime; const notice = noticeImport(id, imports); if (notice !== undefined) return notice; return id in imports ? imports[id] : id === "./debug" ? adDiagnostics : id === "../../config/ad-build" ? adBuild : (() => { throw new Error(`Missing ${id}`); })(); }, exports);
  return exports;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const savedEnvironments = new WeakMap();
function setEnv(t, name, value) {
  if (!savedEnvironments.has(t)) {
    const saved = new Map(); savedEnvironments.set(t, saved);
    t.after(() => { for (const [key, previous] of saved) { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; } });
  }
  const saved = savedEnvironments.get(t);
  if (!saved.has(name)) saved.set(name, process.env[name]);
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const options = [{ id: "monthly", label: "Monthly", price: "€4,99" }, { id: "annual", label: "Yearly", price: "$49.99" }];
function billingFixture(overrides = {}) {
  const calls = [];
  const provider = { available: true, identify: async id => { calls.push(["identify", id]); }, offerings: async () => options,
    purchase: async id => { calls.push(["purchase", id]); }, restore: async () => { calls.push(["restore"]); },
    manage: async () => { calls.push(["manage"]); }, ...overrides };
  const client = new BillingClient(provider, async id => { calls.push(["sync", id]); return false; });
  return { client, provider, calls };
}

test("offerings retain localized prices; purchase waits for backend confirmation and same-tick taps buy once", async () => {
  const purchase = deferred(), confirmation = deferred(), calls = [];
  const f = billingFixture({ purchase: async id => { calls.push(id); return purchase.promise; } });
  const client = new BillingClient(f.provider, async id => { calls.push(id); return confirmation.promise; });
  await client.identify("sub-1"); await client.load(); assert.equal(client.getSnapshot().options[0].price, "€4,99");
  const a = client.purchase("monthly"), b = client.purchase("monthly"); await tick();
  assert.deepEqual(calls, ["monthly"]); assert.equal(client.getSnapshot().busy, true);
  purchase.resolve({ customerInfo: { entitlements: { premium: true } } }); await tick();
  assert.deepEqual(calls, ["monthly", "sub-1"]); assert.equal(client.getSnapshot().verificationPending, true);
  assert.doesNotMatch(client.getSnapshot().message, /Premium confirmed/);
  confirmation.resolve(true); await Promise.all([a, b]); assert.match(client.getSnapshot().message, /Premium confirmed by Evrenthia/);
  assert.equal(client.getSnapshot().premium, undefined); // No second local entitlement model.
});

test("cancellation/pending/store error grant nothing; backend failure retries verification without another purchase", async () => {
  for (const code of ["1", "20", "2"]) {
    const f = billingFixture({ purchase: async () => { throw { code }; } }); await f.client.identify("sub"); await f.client.load(); await f.client.purchase("monthly");
    assert.equal(f.calls.some(c => c[0] === "sync"), false);
    if (code === "1") { assert.equal(f.client.getSnapshot().error, null); assert.equal(f.client.getSnapshot().message, "Purchase canceled."); }
    else assert.ok(f.client.getSnapshot().error);
    if (code === "20") assert.equal(f.client.getSnapshot().verificationPending, true);
  }
  let syncs = 0; const f = billingFixture();
  const client = new BillingClient(f.provider, async () => { if (!syncs++) throw new Error("unavailable"); return true; });
  await client.identify("sub"); await client.load(); await client.purchase("monthly");
  assert.equal(client.getSnapshot().verificationPending, true); assert.match(client.getSnapshot().error, /do not buy again/);
  await client.purchase("monthly"); // Even programmatic retries must not repeat the store charge.
  assert.equal(f.calls.filter(c => c[0] === "purchase").length, 1);
  await client.sync(); assert.equal(client.getSnapshot().verificationPending, false);
  assert.equal(f.calls.filter(c => c[0] === "purchase").length, 1);
});

test("restore always syncs, management only opens store, unavailable packages cannot buy", async () => {
  const f = billingFixture(); await f.client.identify("sub"); await f.client.load(); await f.client.purchase("fake");
  assert.equal(f.calls.some(c => c[0] === "purchase"), false);
  await f.client.restore(); assert.deepEqual(f.calls.slice(-2), [["restore"], ["sync", "sub"]]);
  assert.match(f.client.getSnapshot().message, /No active Premium/);
  await f.client.manage(); assert.deepEqual(f.calls.at(-1), ["manage"]);
});

test("account switches/logout serialize behind native operation and discard stale purchase before any backend sync", async () => {
  const pending = deferred(), f = billingFixture({ purchase: () => pending.promise });
  await f.client.identify("old"); await f.client.load(); const purchase = f.client.purchase("monthly"); await tick();
  const logout = f.client.identify(null), login = f.client.identify("new");
  assert.equal(f.client.getSnapshot().ready, false); pending.resolve(); await Promise.all([purchase, logout, login]);
  assert.equal(f.calls.some(c => c[0] === "sync"), false); assert.deepEqual(f.calls.filter(c => c[0] === "identify"), [["identify", "old"], ["identify", null], ["identify", "new"]]);
  assert.equal(f.client.getSnapshot().options.length, 0);
});

test("web provider imports no native SDK and unavailable store remains functional; connection can be retried", async () => {
  const { billingProvider } = load("../src/billing/provider.ts", {});
  assert.equal(billingProvider.available, false); await billingProvider.identify("sub"); assert.deepEqual(await billingProvider.offerings(), []);
  let attempts = 0; const f = billingFixture({ identify: async () => { if (!attempts++) throw new Error("offline"); } });
  await f.client.identify("sub"); assert.equal(f.client.getSnapshot().ready, false);
  await f.client.load(); assert.equal(f.client.getSnapshot().ready, true); assert.equal(f.client.getSnapshot().options.length, 2);
});

test("native RevenueCat config uses stable sub, public platform key, cleans logout and returns no CustomerInfo", async t => {
  setEnv(t, "EXPO_PUBLIC_BILLING_ENABLED", "true"); setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  const calls = [], sdk = { setLogHandler() {}, configure: x => calls.push(["configure", x]), logIn: async id => calls.push(["login", id]),
    logOut: async () => calls.push(["logout"]), getOfferings: async () => ({ current: { monthly: { identifier: "monthly", packageType: "MONTHLY", product: { priceString: "€4,99" } } } }),
    purchasePackage: async () => ({ premium: true }), restorePurchases: async () => ({ premium: true }), showManageSubscriptions: async () => calls.push(["manage"]) };
  const { billingProvider: provider } = load("../src/billing/provider.native.ts", {
    "expo-constants": { default: { executionEnvironment: "standalone" }, ExecutionEnvironment: { StoreClient: "storeClient" }, __esModule: true },
    "react-native": { Platform: { OS: "ios" }, Linking: { openURL: async () => {} } }, "react-native-purchases": { default: sdk, __esModule: true },
  });
  assert.equal(provider.available, true); await provider.identify("cognito-sub-1");
  assert.equal(calls[0][1].appUserID, "cognito-sub-1"); assert.equal(calls[0][1].apiKey, "appl_fixture_public_key");
  assert.equal((await provider.offerings())[0].price, "€4,99"); assert.equal(await provider.purchase("monthly"), undefined);
  assert.equal(await provider.restore(), undefined); await provider.manage(); await provider.identify(null); await provider.identify("sub2");
  assert.deepEqual(calls.slice(-3), [["manage"], ["logout"], ["login", "sub2"]]);
});

test("ad modes require native DEV for test, explicit complete production config for live; ordinary web stays disabled", () => {
  assert.equal(resolveAdMode("test", "dev", true, true), "test");
  assert.equal(resolveAdMode("test", "dev", true, false), "disabled");
  assert.equal(resolveAdMode("placeholder", "dev", true), "placeholder");
  for (const args of [["live", "dev", true, true, true, true], ["live", "prod", false, true, false, true],
    ["live", "prod", false, true, true, false], ["live", "prod", false, false, true, true]]) assert.equal(resolveAdMode(...args), "disabled");
  assert.equal(resolveAdMode("live", "prod", false, true, true, true), "live");
});

test("the public profile enables banners only and a release binary cannot opt into DEV test ads", () => {
  const env = require("../eas.json").build.production.env;
  assert.equal(resolveAdMode(env.EXPO_PUBLIC_ADS_MODE, env.EXPO_PUBLIC_APP_ENV, false, true,
    env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true", true), "banners");
  for (const appEnv of ["dev", "prod"]) {
    assert.equal(resolveAdMode("test", appEnv, false, true, false, true), "disabled");
    assert.equal(resolveAdMode("placeholder", appEnv, false, true, false, true), "disabled");
  }
});

test("missing, secret, wrong-platform or disabled RevenueCat configuration never loads the native SDK", async t => {
  for (const [enabled, key, execution] of [["true", undefined, "standalone"], ["true", "sk_fixture_private", "standalone"],
    ["true", "goog_fixture_other_platform", "standalone"], ["false", "appl_fixture_public", "standalone"],
    ["true", "appl_fixture_public", "storeClient"]]) {
    setEnv(t, "EXPO_PUBLIC_BILLING_ENABLED", enabled); setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", key);
    const { billingProvider } = load("../src/billing/provider.native.ts", {
      "expo-constants": { default: { executionEnvironment: execution }, ExecutionEnvironment: { StoreClient: "storeClient" }, __esModule: true },
      "react-native": { Platform: { OS: "ios" }, Linking: {} },
      "react-native-purchases": new Proxy({}, { get() { assert.fail("Unavailable billing must not import the SDK"); } }),
    });
    assert.equal(billingProvider.available, false); await billingProvider.identify("sub");
    const client = new BillingClient(billingProvider, () => assert.fail("No backend grant when billing is unavailable"));
    await client.identify("sub"); await client.load(); await client.purchase("monthly"); await client.restore();
    assert.equal(client.getSnapshot().ready, false); assert.deepEqual(client.getSnapshot().options, []);
  }
});

function adFixture(t, preparedUnit = "official-test-rewarded", platform = "android", mode = "test", manifestVariant, manifestAds, manifestQualification, version = "1.2.2", buildNumber = "37") {
  if (mode === "live") {
    // Existing full-live adapter security fixtures are not this release's public profile.
    const ownUnits = Object.fromEntries(Object.entries(require("../eas.json").build.development.env).filter(([k]) => k.startsWith("EXPO_PUBLIC_ADMOB_")));
    const defaults = { ...require("../eas.json").build.production.env, ...ownUnits,
      EXPO_PUBLIC_LIVE_ADS_ENABLED: "true", EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_fixture_public_key" };
    for (const [key, value] of Object.entries(defaults)) if (process.env[key] === undefined) setEnv(t, key, value);
  }
  setEnv(t, "EXPO_PUBLIC_ADS_MODE", mode); const calls = [], traces = [], events = new Map(), effects = [];
  const componentStates = { banner: [], privacy: [] };
  let states = componentStates.banner, allowedConsent = true, hook = 0, layoutRender = false;
  const imports = {
    "./debug": { ...adDiagnostics, adDebug: (event, details) => traces.push([event, details]) },
    react: { useEffect: fn => { if (!layoutRender) effects.push(fn); }, useState: x => { const bucket = states, index = hook++; if (!(index in bucket)) bucket[index] = x;
      return [bucket[index], update => { bucket[index] = typeof update === "function" ? update(bucket[index]) : update; }]; } }, "react-native": { Platform: { OS: platform }, View: "View" },
    "expo-constants": { default: { executionEnvironment: "standalone", platform: { ios: { buildNumber } }, extra: {}, expoConfig: {
      version, updates: { enabled: false }, ios: { bundleIdentifier: "com.osegssteam.evrenthia" },
      extra: { adBuildVariant: manifestVariant ?? process.env.EXPO_PUBLIC_AD_BUILD_VARIANT,
        rewardQualification: manifestQualification,
        releaseAds: manifestAds ?? { enabled: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true", ios: {
          home: process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
          shop: process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID,
          rewarded: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
        }, mode, rewardedEnabled: process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "true",
          testDevicesEnabled: process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS !== "disabled", remoteBannerPolicyRequired: mode === "banners", limitedAdsRequired: mode === "banners" } } } }, ExecutionEnvironment: { StoreClient: "storeClient" }, __esModule: true },
    "../components/LifeButton": "Button", "../api/routes": { apiRoutes },
    "../api/client": { api: {
      get: async url => { calls.push(["GET", url]); return { data: { dailyLimit: 3, rewardCoins: 10, coins: 100, rewardedAdsUsedToday: 0, rewardedAdsRemainingToday: 3, date: "2026-10-08", timeZone: "UTC", available: true } }; },
      post: async (url, body) => { calls.push(["POST", url, body]); return { status: 200, data: { providerEventId: "adm:opaque", binding: "opaque-binding", rewardCoins: 10, adUnitId: preparedUnit } }; },
    } },
    "react-native-google-mobile-ads": { __esModule: true, default: () => ({ setRequestConfiguration: async config => calls.push(["request-config", config]), initialize: async () => calls.push(["initialize"]) }),
      AdsConsent: { gatherConsent: async () => { calls.push(["consent"]); return { canRequestAds: allowedConsent }; },
        requestInfoUpdate: async () => { calls.push(["consent-update"]); }, getConsentInfo: async () => ({ canRequestAds: allowedConsent }) },
      TestIds: { REWARDED: "official-test-rewarded", ADAPTIVE_BANNER: "official-adaptive-banner" }, BannerAd: "Banner", BannerAdSize: { ANCHORED_ADAPTIVE_BANNER: "ADAPTIVE" },
      RewardedAdEventType: { LOADED: "loaded", EARNED_REWARD: "earned" }, AdEventType: { CLOSED: "closed", ERROR: "error" },
      RewardedAd: { createForAdRequest: (unit, opts) => { calls.push(["create", unit, opts]); return { addAdEventListener: (type, fn) => { events.set(type, fn); return () => events.delete(type); },
        load: () => calls.push(["load"]), show: async () => calls.push(["show"]) }; } },
    },
  };
  imports["./rewarded"] = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const native = load("../src/ads/native.native.tsx", imports);
  return { ...native, calls, traces, events, effects, api: imports["../api/client"].api, sdk: imports["react-native-google-mobile-ads"],
    render: (placement = "HOME", width = 320) => {
      states = componentStates.banner; hook = 0; const tree = native.NativeBanner({ placement });
      if (!tree?.props.onLayout) return tree;
      tree.props.onLayout({ nativeEvent: { layout: { width } } });
      layoutRender = true;
      try { hook = 0; return native.NativeBanner({ placement }); } finally { layoutRender = false; }
    },
    renderPrivacy: (enabled = true) => { states = componentStates.privacy; hook = 0; return native.NativeAdPrivacyOptions({ enabled }); },
    denyConsent: () => { allowedConsent = false; } };
}

function demoProfile(t) {
  for (const [key, value] of Object.entries(require("../eas.json").build["testflight-ads"].env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
}

function qualificationProfile(t) {
  for (const [key, value] of Object.entries(require("../eas.json").build["reward-qualification"].env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "a".repeat(32));
  return { rewardedUnit: "ca-app-pub-9453537141674066/3668257544", testDeviceId: "a".repeat(32) };
}

test("qualification uses only the registered-device real rewarded unit, one prepared SSV binding, and server confirmation", async t => {
  const config = qualificationProfile(t), f = adFixture(t, config.rewardedUnit, "ios", "qualification", undefined, undefined, config);
  f.setNativeAdScope("free", true);
  assert.equal(f.qualificationAdsConfigured, true); assert.equal(f.liveAdsConfigured, false); assert.equal(f.demoAdsConfigured, false);
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const flow = new RewardedAds(f.adMobAdapter); flow.setScope("free", true); await flow.refresh();
  const initial = flow.getSnapshot().status, confirmation = deferred();
  f.api.get = async () => confirmation.promise;
  const showing = flow.request(); await tick();
  assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1], { testDeviceIdentifiers: [config.testDeviceId] });
  assert.deepEqual(f.calls.find(c => c[0] === "create").slice(1), [config.rewardedUnit, {
    requestNonPersonalizedAdsOnly: true, serverSideVerificationOptions: { userId: "opaque-binding", customData: "adm:opaque" },
  }]);
  assert.ok(f.calls.findIndex(c => c[0] === "consent") < f.calls.findIndex(c => c[0] === "initialize"));
  f.events.get("loaded")(); await tick(); f.events.get("earned")(); f.events.get("closed")(); await tick();
  assert.equal(flow.getSnapshot().status.coins, initial.coins); // Earned is not a credit.
  confirmation.resolve({ data: { ...initial, coins: initial.coins + 10, rewardedAdsUsedToday: 1,
    rewardedAdsRemainingToday: 2, claimStatus: "GRANTED", duplicate: false } });
  assert.equal((await showing).coins, initial.coins + 10);
  assert.equal(f.calls.filter(c => c[0] === "POST").length, 1);
  assert.equal(f.calls.some(c => c[0] === "POST" && c[1] === apiRoutes.adReward), false);
  assert.equal(f.traces.find(([event]) => event === "sdk.initialize")[1].mode, "qualification");
});

test("qualification rejects denial, disabled server, manifest/device mismatch and other platforms before ad load", async t => {
  const config = qualificationProfile(t);
  const denied = adFixture(t, config.rewardedUnit, "ios", "qualification", undefined, undefined, config);
  denied.setNativeAdScope("free", true); denied.denyConsent();
  await assert.rejects(denied.adMobAdapter.showRewarded(), /Consent/); assert.deepEqual(denied.calls, [["consent"]]);
  const disabled = adFixture(t, config.rewardedUnit, "ios", "qualification", undefined, undefined, config);
  disabled.setNativeAdScope("free", true); disabled.api.post = async () => { throw new Error("Server qualification disabled"); };
  await assert.rejects(disabled.adMobAdapter.showRewarded(), /disabled/);
  assert.equal(disabled.calls.some(c => c[0] === "create" || c[0] === "load"), false);
  for (const [platform, manifest] of [["android", config], ["ios", undefined], ["ios", { ...config, testDeviceId: "b".repeat(32) }]]) {
    const f = adFixture(t, config.rewardedUnit, platform, "qualification", undefined, undefined, manifest);
    f.setNativeAdScope("free", true); assert.equal(f.qualificationAdsConfigured, false);
    await assert.rejects(f.adMobAdapter.showRewarded(), /configuration|Configured/); assert.deepEqual(f.calls, []);
  }
  const f = adFixture(t, config.rewardedUnit, "ios", "qualification", undefined, undefined, config);f.setNativeAdScope("free", true);
  f.render("HOME"); f.effects[0](); await tick(); assert.deepEqual(f.calls, []);
});

test("TestFlight demo rewarded loads the official iOS unit with no device registration, SSV data or reward API calls", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  assert.equal(f.demoAdsConfigured, true); assert.equal(f.liveAdsConfigured, false);
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const flow = new RewardedAds(f.adMobAdapter); flow.setScope("free", true);
  await flow.refresh(); assert.equal(f.calls.length, 0); assert.equal(flow.getSnapshot().status, null);
  const showing = flow.request(); await tick();
  assert.deepEqual(f.calls.find(c => c[0] === "create").slice(1), [adBuild.demoRewarded, { requestNonPersonalizedAdsOnly: true }]);
  assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1], { testDeviceIdentifiers: [] });
  assert.equal(flow.getSnapshot().phase, "preparing");
  f.events.get("loaded")(); await tick(); f.events.get("earned")(); f.events.get("closed")();
  assert.equal(await showing, null); assert.equal(await flow.complete(), null);
  assert.equal(flow.getSnapshot().status, null); assert.match(flow.getSnapshot().message, /No coins are awarded/);
  await assert.rejects(f.adMobAdapter.verifyRewardedCompletion("adm:forged-demo"), /cannot credit coins/);
  await assert.rejects(f.adMobAdapter.getRewardStatus(), /do not use reward accounts/);
  assert.equal(f.calls.some(c => c[0] === "GET" || c[0] === "POST"), false);
  assert.deepEqual(f.traces.find(([event]) => event === "rewarded.ssv_options")[1], {
    mode: "demo", ssv_options_attached: false, custom_data_present: false, custom_data_length: 0,
  });
});

test("demo banners use the official iOS adaptive unit at Home and Shop and obey consent and load failures", async t => {
  demoProfile(t);
  for (const placement of ["HOME", "SHOP"]) {
    const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
    f.render(placement); f.effects[0](); await tick();
    const banner = f.render(placement).props.children[0]; assert.equal(banner.props.unitId, adBuild.demoBanner);
    assert.deepEqual(banner.props.requestOptions, { requestNonPersonalizedAdsOnly: true });
    banner.props.onAdFailedToLoad({ code: "googleMobileAds/no-fill", message: "private-sdk-message" });
    assert.equal(f.render(placement).props.children[0], null);
    assert.doesNotMatch(JSON.stringify(f.traces), /private-sdk-message/);
    f.setNativeAdScope("premium", false); assert.equal(f.render(placement), null);
  }
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true); f.denyConsent();
  await assert.rejects(f.adMobAdapter.showRewarded(), /Consent/);
  assert.deepEqual(f.calls, [["consent"]]);
});

test("adaptive banners use measured safe-area width and keep stable request options across layout changes", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  f.render(); f.effects[0](); await tick();
  assert.equal(f.render("HOME", 0).props.children[0], null);
  const portrait = f.render("HOME", 279.8).props.children[0];
  assert.equal(portrait.props.width, 279);
  const landscape = f.render("HOME", 620).props.children[0];
  assert.equal(landscape.props.width, 620);
  assert.equal(portrait.props.requestOptions, landscape.props.requestOptions);
  assert.equal(f.calls.filter(c => c[0] === "initialize").length, 1);
  assert.equal(f.calls.filter(c => c[0] === "consent").length, 1);
});

test("a failed consent update offers a manual banner retry without initializing or requesting ads", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  f.sdk.AdsConsent.gatherConsent = async () => { throw new Error("private consent failure"); };
  f.render(); f.effects[0](); await tick();
  const tree = f.render();
  assert.equal(tree.props.children[0], null);
  assert.equal(tree.props.children.find(n => n?.props?.title === "Retry ad").props.title, "Retry ad");
  assert.equal(f.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(f.traces), /private consent failure/);
  f.setNativeAdScope("free", false); assert.equal(f.render(), null);
});

test("demo consent denial keeps privacy options on Profile without a floating banner button or ad initialization", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: false, privacyOptionsRequirementStatus: "REQUIRED" });
  f.sdk.AdsConsent.showPrivacyOptionsForm = async () => f.calls.push(["privacy-form"]);
  f.render(); f.effects[0](); await tick();
  const tree = f.render();
  assert.equal(tree.props.children[0], null);
  assert.equal(tree.props.children.some(n => n?.props?.title === "Ad privacy options"), false);
  f.renderPrivacy(); f.effects.at(-1)(); await tick();
  const privacy = f.renderPrivacy(); assert.equal(privacy.props.title, "Ad privacy options");
  privacy.props.onPress(); await tick();
  await assert.rejects(f.adMobAdapter.showRewarded(), /Consent does not permit/);
  assert.ok(f.calls.some(c => c[0] === "privacy-form"));
  assert.equal(f.calls.some(c => ["initialize", "request-config", "create", "load", "GET", "POST"].includes(c[0])), false);
});

test("Profile UMP options remain available for Premium and denied consent without initializing/requesting advertisements", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("premium", false);
  f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: false, privacyOptionsRequirementStatus: "REQUIRED" });
  f.sdk.AdsConsent.showPrivacyOptionsForm = async () => f.calls.push(["privacy-form"]);
  assert.equal(f.renderPrivacy(), null); f.effects[0](); await tick();
  const button = f.renderPrivacy(); assert.equal(button.props.title, "Ad privacy options");
  button.props.onPress(); button.props.onPress(); await tick();
  assert.equal(f.calls.filter(c => c[0] === "privacy-form").length, 1);
  assert.deepEqual(f.calls, [["consent-update"], ["privacy-form"]]);
  assert.equal(f.renderPrivacy(false), null);
});

test("public Profile privacy options stay reachable for Free/Premium and denied consent while remote banners are OFF", async t => {
  for (const [key, value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  for (const premium of [false, true]) for (const canRequestAds of [false, true]) {
    const f = adFixture(t, undefined, "ios", "banners");
    f.setNativeAdScope(premium ? "premium" : "free", !premium, () => false);
    f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds, privacyOptionsRequirementStatus: "REQUIRED" });
    f.sdk.AdsConsent.showPrivacyOptionsForm = async () => f.calls.push(["privacy-form"]);
    for (const placement of ["HOME", "SHOP"]) assert.equal(f.render(placement), null);
    f.renderPrivacy(); f.effects.at(-1)(); await tick();
    const privacy = f.renderPrivacy(); assert.equal(privacy.props.title, "Ad privacy options");
    privacy.props.onPress(); await tick();
    assert.deepEqual(f.calls, [["consent-update"], ["privacy-form"]]);
    for (const placement of ["HOME", "SHOP"]) assert.equal(f.render(placement), null);
  }
});

test("Profile privacy-update errors allow a safe retry and no-options regions never initialize ads", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo");
  f.sdk.AdsConsent.requestInfoUpdate = async () => { throw { code: "consent-update-failed", message: "private-provider-details" }; };
  f.renderPrivacy(); f.effects[0](); await tick();
  assert.equal(f.renderPrivacy().props.title, "Retry ad privacy options");
  f.sdk.AdsConsent.requestInfoUpdate = async () => f.calls.push(["consent-update"]);
  f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: true, privacyOptionsRequirementStatus: "NOT_REQUIRED" });
  f.renderPrivacy().props.onPress(); f.renderPrivacy(); f.effects.at(-1)(); await tick();
  assert.equal(f.renderPrivacy(), null);
  assert.deepEqual(f.calls, [["consent-update"]]);
  assert.doesNotMatch(JSON.stringify(f.traces), /private-provider-details/);
});

test("opening privacy options cancels a pending demo video and blocks new ad loading until the form closes", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: true, privacyOptionsRequirementStatus: "REQUIRED" });
  const form = deferred(); f.sdk.AdsConsent.showPrivacyOptionsForm = () => form.promise;
  f.renderPrivacy(); f.effects[0](); await tick();
  const video = assert.rejects(f.adMobAdapter.showRewarded(), /no longer eligible/); await tick();
  f.renderPrivacy().props.onPress(); await tick(); await video;
  const loads = f.calls.filter(c => c[0] === "load").length;
  await assert.rejects(f.adMobAdapter.showRewarded(), /no longer eligible/);
  assert.equal(f.calls.filter(c => c[0] === "load").length, loads);
  form.resolve(); await tick();
  f.denyConsent(); f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: false, privacyOptionsRequirementStatus: "REQUIRED" });
  await assert.rejects(f.adMobAdapter.showRewarded(), /Consent/);
  assert.equal(f.calls.some(c => c[0] === "GET" || c[0] === "POST"), false);
});

test("failed demo rewarded loads leave no claim or balance and can be retried", async t => {
  demoProfile(t);
  const f = adFixture(t, undefined, "ios", "demo"); f.setNativeAdScope("free", true);
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const flow = new RewardedAds(f.adMobAdapter); flow.setScope("free", true);
  for (let i = 0; i < 2; i++) {
    const request = flow.request(); await tick();
    f.events.get("error")({ code: "googleMobileAds/no-fill", message: "private-ad-request" }); await request;
    assert.equal(flow.getSnapshot().phase, "idle"); assert.equal(flow.getSnapshot().status, null);
    assert.match(flow.getSnapshot().error, /No coins are awarded/); assert.equal(await flow.complete(), null);
  }
  assert.equal(f.calls.some(c => c[0] === "GET" || c[0] === "POST"), false);
  assert.doesNotMatch(JSON.stringify(f.traces), /private-ad-request/);
});

test("older public binaries keep banners but block direct reward methods", async t => {
  for (const [key,value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  for (const [version, build] of [["1.2.1", "37"], ["1.2.2", "36"], ["1.2.2", "33"], ["1.2.2", "034"], ["1.2.2", null]]) {
    const f = adFixture(t, undefined, "ios", "banners", undefined, undefined, undefined, version, build); f.setNativeAdScope("free", true);
    assert.equal(f.liveAdsConfigured, true); assert.equal(f.demoAdsConfigured, false);
    assert.equal(resolveAdMode("live", "prod", false, true, false, f.liveAdsConfigured), "disabled");
    for (const call of [() => f.adMobAdapter.showRewarded(), () => f.adMobAdapter.getRewardStatus(), () => f.adMobAdapter.verifyRewardedCompletion("adm:forged")]) {
      await assert.rejects(call(), /disabled in this release/);
    }
    assert.deepEqual(f.calls, []);
  }
});

test("public Home/Shop banners use only real units without device registration, after consent, and fail without reward calls", async t => {
  for (const [key,value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  for (const placement of ["HOME", "SHOP"]) {
    const f=adFixture(t,undefined,"ios","banners");f.setNativeAdScope("free",true,()=>true);
    f.sdk.AdsConsent.getConsentInfo=async()=>({canRequestAds:true,privacyOptionsRequirementStatus:"REQUIRED"});
    assert.equal(f.liveAdsConfigured,true);f.render(placement);f.effects[0]();await tick();
    const tree=f.render(placement), banner=tree.props.children[0];
    assert.equal(tree.props.children.some(n=>n?.props?.title==="Ad privacy options"),false);
    assert.equal(banner.props.unitId,require("../eas.json").build.production.env[`EXPO_PUBLIC_ADMOB_IOS_${placement}_BANNER_UNIT_ID`]);
    assert.equal(banner.props.requestOptions.requestNonPersonalizedAdsOnly,true);
    assert.deepEqual(f.calls.find(c=>c[0]==="request-config")[1],{testDeviceIdentifiers:[]});
    assert.ok(f.calls.findIndex(c=>c[0]==="consent")<f.calls.findIndex(c=>c[0]==="initialize"));
    assert.equal(f.calls.some(c=>["GET","POST","create","load","show"].includes(c[0])),false);
    banner.props.onAdFailedToLoad({code:"googleMobileAds/no-fill",message:"private-provider"});
    assert.equal(f.render(placement).props.children[0],null);
    assert.ok(f.render(placement).props.children.some(n=>n?.props?.title==="Retry ad"));
    f.setNativeAdScope("premium",false);assert.equal(f.render(placement),null);
  }
  const denied=adFixture(t,undefined,"ios","banners");denied.setNativeAdScope("free",true,()=>true);denied.denyConsent();
  denied.render();denied.effects[0]();await tick();assert.deepEqual(denied.calls,[["consent"]]);
  denied.sdk.AdsConsent.getConsentInfo=async()=>({canRequestAds:false,privacyOptionsRequirementStatus:"REQUIRED"});
  denied.setNativeAdScope("premium",false);denied.renderPrivacy();denied.effects.at(-1)();await tick();
  assert.equal(denied.renderPrivacy().props.title,"Ad privacy options");
  assert.equal(denied.calls.some(c=>c[0]==="initialize"||c[0]==="POST"),false);
});

test("public banners require a fresh remote permission at every async boundary, including after UMP", async t => {
  for (const [key,value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  const f = adFixture(t, undefined, "ios", "banners");
  f.setNativeAdScope("free", true);
  f.render(); f.effects[0](); await tick(); assert.deepEqual(f.calls, []);
  const pendingConsent = deferred(); let permission = true;
  const g = adFixture(t, undefined, "ios", "banners");
  g.sdk.AdsConsent.gatherConsent = async () => { g.calls.push(["consent"]); await pendingConsent.promise; };
  g.setNativeAdScope("free", true, () => permission); g.render(); g.effects[0](); await tick();
  permission = false; pendingConsent.resolve(); await tick();
  assert.equal(g.render(), null); assert.deepEqual(g.calls, [["consent"]]);
});

test("LTD production banners still fail closed for denied/unavailable consent and disabled remote permission", async t => {
  for (const [key, value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  for (const reason of ["denied", "unavailable", "remote-off"]) {
    const f = adFixture(t, undefined, "ios", "banners");
    f.setNativeAdScope("free", true, () => reason !== "remote-off");
    if (reason === "denied") f.denyConsent();
    if (reason === "unavailable") f.sdk.AdsConsent.gatherConsent = async () => { f.calls.push(["consent"]); throw new Error("consent unavailable"); };
    f.render(); f.effects[0](); await tick();
    assert.deepEqual(f.calls, reason === "remote-off" ? [] : [["consent"]]);
    assert.equal(f.calls.some(c => ["initialize", "request-config", "POST", "create", "load"].includes(c[0])), false);
  }
});

test("production native adapter rejects an older artifact without the LTD requirement before SDK access", async t => {
  for (const [key, value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  const config = require("../app.config.js")({ config: require("../app.json").expo });
  const { limitedAdsRequired, ...oldManifest } = config.extra.releaseAds;
  assert.equal(limitedAdsRequired, true);
  const f = adFixture(t, undefined, "ios", "banners", "production", oldManifest);
  assert.equal(f.liveAdsConfigured, false); f.setNativeAdScope("free", true, () => true);
  f.render(); f.effects[0](); await tick();
  assert.deepEqual(f.calls, []);
});

test("production rejects a demo/mismatched embedded ad manifest before consent or ad SDK startup", async t => {
  const f = adFixture(t, undefined, "ios", "live", "production", {
    enabled: true, ios: { home: "ca-app-pub-3940256099942544/2435281174" },
  });
  assert.equal(f.liveAdsConfigured, false);
  f.setNativeAdScope("free", true);
  await assert.rejects(f.adMobAdapter.showRewarded(), /Configured ad units/);
  assert.deepEqual(f.calls, []);
});

test("a production banner load failure offers an explicit retry without granting rewards", async t => {
  const f = adFixture(t, undefined, "ios", "live"); f.setNativeAdScope("free", true);
  f.render("HOME"); await Promise.all(f.effects.map(fn => fn())); await tick();
  const banner = f.render("HOME").props.children.find(n => n?.type === "Banner");
  assert.ok(banner);
  banner.props.onAdFailedToLoad({ code: "no-fill" });
  assert.ok(f.render("HOME").props.children.some(n => n?.props.title === "Retry ad"));
  assert.ok(!f.calls.some(([kind]) => kind === "POST"));
});

test("a missing real prepared claim cannot fall through to demo handling or load an unbound real advertisement", async t => {
  const f = adFixture(t, undefined, "ios", "live"); f.setNativeAdScope("free", true);
  for (const data of [null, undefined, {}, { adUnitId: require("../eas.json").build.production.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID }]) {
    f.api.post = async () => ({ data });
    await assert.rejects(f.adMobAdapter.showRewarded(), /configuration mismatch/);
  }
  assert.equal(f.calls.some(c => c[0] === "create" || c[0] === "load"), false);
});

test("runtime demo guards reject a real unit, live flag, wrong binary marker/API, missing billing and Android", async t => {
  for (const invalid of [
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: require("../eas.json").build.production.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID },
    { EXPO_PUBLIC_LIVE_ADS_ENABLED: "true" }, { EXPO_PUBLIC_ADS_MODE: "live" },
    { EXPO_PUBLIC_API_URL: "https://example.com" }, { EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "" },
  ]) {
    demoProfile(t); for (const [key,value] of Object.entries(invalid)) setEnv(t, key, value);
    const f = adFixture(t, undefined, "ios", process.env.EXPO_PUBLIC_ADS_MODE); f.setNativeAdScope("free", true);
    assert.equal(f.demoAdsConfigured, false);
    await assert.rejects(f.adMobAdapter.showRewarded(), { code: "AD_CONFIGURATION_INVALID" }); assert.deepEqual(f.calls, []);
  }
  for (const [platform, marker] of [["android", "testflight-ads"], ["ios", "production"]]) {
    demoProfile(t); const f = adFixture(t, undefined, platform, "demo", marker); f.setNativeAdScope("free", true);
    assert.equal(f.demoAdsConfigured, false);
    await assert.rejects(f.adMobAdapter.showRewarded(), { code: "AD_CONFIGURATION_INVALID" }); assert.deepEqual(f.calls, []);
  }
});

test("demo controller refuses a claim-shaped completion and cannot invoke a coin verifier", async () => {
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  for (const demoOnly of [true, false]) {
    const flow = new RewardedAds({ demoOnly,
      getRewardStatus: async () => ({ dailyLimit: 3, rewardCoins: 10, coins: 100, rewardedAdsUsedToday: 0, rewardedAdsRemainingToday: 3,
        date: "2026-10-08", timeZone: "UTC", available: true }),
      showRewarded: async () => demoOnly ? { providerEventId: "adm:forged-demo", devSimulation: false } : { demo: true },
      verifyRewardedCompletion: () => assert.fail("Demo callbacks must never credit coins"),
    });
    flow.setScope("free", true); await flow.refresh(); await flow.request();
    assert.equal(await flow.complete(), null); assert.ok(flow.getSnapshot().error);
    assert.equal(flow.getSnapshot().status?.coins ?? 100, 100);
  }
});

test("native inventory is not initialized/requested when ineligible and denied consent fails closed", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", false); await assert.rejects(f.adMobAdapter.showRewarded()); assert.deepEqual(f.calls, []);
  f.setNativeAdScope("sub", true); f.denyConsent(); await assert.rejects(f.adMobAdapter.showRewarded()); assert.deepEqual(f.calls, [["consent"]]);
});

test("test rewarded ad sends only opaque SSV data; earned callback alone grants/posts nothing", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true);
  const showing = f.adMobAdapter.showRewarded(); await tick();
  assert.equal(f.calls.find(c => c[0] === "create")[1], "official-test-rewarded");
  assert.deepEqual(f.calls.find(c => c[0] === "create")[2].serverSideVerificationOptions, { userId: "opaque-binding", customData: "adm:opaque" });
  f.events.get("loaded")(); await tick(); f.events.get("earned")();
  assert.equal(f.calls.filter(c => c[0] === "POST").length, 1); assert.equal(f.calls.some(c => c[1] === apiRoutes.adReward), false);
  f.events.get("closed")(); assert.deepEqual(await showing, { providerEventId: "adm:opaque", devSimulation: false });
});

test("Android/iOS attach the unmodified prepared SSV claim before load/show and log only presence/length", async t => {
  const env = require("../eas.json").build.development.env;
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "A".repeat(32)); // Synthetic fixture, not app configuration.
  for (const platform of ["android", "ios"]) {
    const unit = env[`EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`];
    setEnv(t, `EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`, unit);
    const prepared = { providerEventId: `adm:${"opaque_claim-".repeat(20)}`, binding: "private-prepared-binding", rewardCoins: 10, adUnitId: unit };
    const response = deferred(), f = adFixture(t, unit, platform); f.setNativeAdScope("sub", true);
    f.api.post = async (url, body) => { f.calls.push(["POST", url, body]); return response.promise; };
    const showing = f.adMobAdapter.showRewarded(); await tick();
    assert.equal(f.calls.some(c => c[0] === "create" || c[0] === "load" || c[0] === "show"), false);
    response.resolve({ status: 201, data: prepared }); await tick();
    const createIndex = f.calls.findIndex(c => c[0] === "create"), loadIndex = f.calls.findIndex(c => c[0] === "load");
    assert.ok(createIndex >= 0 && createIndex < loadIndex);
    assert.deepEqual(f.calls[createIndex].slice(1), [unit, { requestNonPersonalizedAdsOnly: true,
      serverSideVerificationOptions: { userId: prepared.binding, customData: prepared.providerEventId } }]);
    assert.deepEqual(f.traces.find(([event]) => event === "rewarded.ssv_options")[1], {
      mode: "test", ssv_options_attached: true, custom_data_present: true, custom_data_length: prepared.providerEventId.length,
    });
    assert.deepEqual(f.traces.map(([event]) => event), ["sdk.prepare", "consent.check", "consent.result", "sdk.initialize", "sdk.ready", "rewarded.ssv_options", "rewarded.request.load"]);
    assert.equal(f.calls.some(c => c[0] === "show"), false);
    f.events.get("loaded")(); await tick();
    assert.ok(loadIndex < f.calls.findIndex(c => c[0] === "show"));
    f.events.get("earned")(); f.events.get("closed")();
    assert.deepEqual(await showing, { providerEventId: prepared.providerEventId, devSimulation: false });
    for (const sensitive of [prepared.providerEventId, prepared.binding]) assert.equal(JSON.stringify(f.traces).includes(sensitive), false);
    assert.deepEqual(f.calls.filter(c => c[0] === "POST").map(c => c[1]), [apiRoutes.prepareAdReward]);
  }
});

test("native earned/closed callbacks only start server polling; coins and allowance wait for confirmation", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true);
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const flow = new RewardedAds(f.adMobAdapter), confirmation = deferred();
  flow.setScope("sub", true); await flow.refresh();
  const initial = flow.getSnapshot().status;
  f.api.get = async url => { f.calls.push(["GET", url]); return { data: await confirmation.promise }; };
  const request = flow.request(); await tick();
  f.events.get("loaded")(); await tick(); f.events.get("earned")();
  assert.equal(flow.getSnapshot().status.coins, 100);
  assert.equal(flow.getSnapshot().status.rewardedAdsRemainingToday, 3);
  assert.equal(f.calls.filter(c => c[0] === "GET").length, 1); // Initial status only; ad has not closed yet.
  f.events.get("closed")(); await tick();
  assert.equal(flow.getSnapshot().phase, "claiming");
  assert.ok(f.calls.some(c => c[0] === "GET" && c[1] === `${apiRoutes.adReward}?provider=ADMOB&claimId=adm%3Aopaque`));
  assert.deepEqual(flow.getSnapshot().status, initial);
  assert.deepEqual(f.calls.filter(c => c[0] === "POST").map(c => c[1]), [apiRoutes.prepareAdReward]);
  confirmation.resolve({ ...initial, claimStatus: "GRANTED", coins: 110,
    rewardedAdsUsedToday: 1, rewardedAdsRemainingToday: 2, duplicate: false });
  assert.equal((await request).coins, 110);
  assert.equal(flow.getSnapshot().status.rewardedAdsRemainingToday, 2);
  f.api.get = async () => ({ data: { ...initial, claimStatus: "READY", rewardedAdsUsedToday: 3, rewardedAdsRemainingToday: 0 } });
  await assert.rejects(f.adMobAdapter.verifyRewardedCompletion("adm:opaque"), error => {
    const failure = apiError(error, "unavailable");
    assert.equal(failure.code, "AD_DAILY_LIMIT"); assert.equal(failure.details.rewardedAdsRemainingToday, 0);
    return true;
  });
});

test("missing, blank and whitespace-only test-device IDs select demo rewarded inventory", async t => {
  const env = require("../eas.json").build.development.env;
  for (const platform of ["android", "ios"]) {
    setEnv(t, `EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`, env[`EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`]);
    for (const devices of [undefined, "", " ,  , "]) {
      setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", devices);
      const f = adFixture(t, "official-test-rewarded", platform); f.setNativeAdScope("sub", true);
      const showing = f.adMobAdapter.showRewarded(); await tick();
      assert.equal(f.calls.find(c => c[0] === "create")[1], "official-test-rewarded");
      f.events.get("earned")(); f.events.get("closed")(); await showing;
    }
  }
});

test("registered test devices use the configured Android/iOS rewarded unit, while both banners stay demo", async t => {
  const env = require("../eas.json").build.development.env, device = "A".repeat(32), secondDevice = "b".repeat(32); // Synthetic fixtures, never app configuration.
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
  setEnv(t, "EXPO_PUBLIC_LIVE_ADS_ENABLED", "false");
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", ` ${device}, ,${secondDevice} `);
  for (const platform of ["android", "ios"]) {
    const unit = env[`EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`];
    const f = adFixture(t, unit, platform); f.setNativeAdScope("sub", true);
    assert.equal(f.render(), null); f.effects[0](); await tick();
    for (const placement of ["HOME", "SHOP"]) assert.equal(f.render(placement).props.children[0].props.unitId, "official-adaptive-banner");
    const showing = f.adMobAdapter.showRewarded(); await tick();
    assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1].testDeviceIdentifiers, ["EMULATOR", device, secondDevice]);
    assert.ok(f.calls.findIndex(c => c[0] === "request-config") < f.calls.findIndex(c => c[0] === "initialize"));
    assert.ok(f.calls.findIndex(c => c[0] === "initialize") < f.calls.findIndex(c => c[0] === "load"));
    assert.equal(f.calls.find(c => c[0] === "create")[1], unit);
    assert.equal(f.calls.find(c => c[0] === "POST")[2].platform, platform.toUpperCase());
    assert.deepEqual(f.calls.find(c => c[0] === "create")[2].serverSideVerificationOptions, { userId: "opaque-binding", customData: "adm:opaque" });
    f.events.get("earned")(); f.events.get("closed")(); await showing;
    assert.equal(f.calls.filter(c => c[0] === "POST").length, 1); // Prepare only; no client reward grant.
    assert.equal(process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, "false");
    assert.equal(resolveAdMode("live", "dev", true, true, false, true), "disabled");
  }
});

test("an explicitly configured Android EMULATOR alias opts into the real test-only rewarded unit", async t => {
  const unit = require("../eas.json").build.development.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID;
  setEnv(t, "EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID", unit);
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "EMULATOR");
  const f = adFixture(t, unit); f.setNativeAdScope("sub", true);
  const configured = deferred();
  f.sdk.default = () => ({
    setRequestConfiguration: config => { f.calls.push(["request-config", config]); return configured.promise; },
    initialize: async () => f.calls.push(["initialize"]),
  });
  const showing = f.adMobAdapter.showRewarded(); await tick();
  assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1].testDeviceIdentifiers, ["EMULATOR"]);
  assert.equal(f.calls.some(c => ["initialize", "POST", "create", "load"].includes(c[0])), false);
  configured.resolve(); await tick();
  assert.equal(f.calls.find(c => c[0] === "create")[1], unit);
  f.events.get("earned")(); f.events.get("closed")(); await showing;
});

test("malformed test devices or missing/demo rewarded configuration fail closed before any request", async t => {
  const unit = require("../eas.json").build.development.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID;
  for (const [devices, configuredUnit, platform] of [["not-an-admob-id", unit, "android"], ["EMULATOR", unit, "ios"],
    ["A".repeat(32), "", "android"], ["A".repeat(32), "ca-app-pub-3940256099942544/5224354917", "android"]]) {
    setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", devices);
    setEnv(t, `EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_REWARDED_UNIT_ID`, configuredUnit);
    const f = adFixture(t, unit, platform); f.setNativeAdScope("sub", true);
    await assert.rejects(f.adMobAdapter.showRewarded(), /registered test-device/);
    assert.deepEqual(f.calls, []);
  }
});

test("registered-device rewarded testing still rejects mismatched units and invalid prepared claims", async t => {
  const unit = require("../eas.json").build.development.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID;
  setEnv(t, "EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID", unit);
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "A".repeat(32));
  for (const invalid of [{ rewardCoins: undefined }, { rewardCoins: 2 }, { rewardCoins: 20 }, { adUnitId: "ca-app-pub-123456789/1234" }, { providerEventId: "invalid" }, { binding: "" }]) {
    const f = adFixture(t, unit); f.setNativeAdScope("sub", true);
    f.api.post = async () => ({ status: 201, data: { providerEventId: "adm:opaque", binding: "opaque-binding", rewardCoins: 10, adUnitId: unit, ...invalid } });
    await assert.rejects(f.adMobAdapter.showRewarded(), /configuration mismatch/);
    assert.equal(f.calls.some(c => c[0] === "create" || c[0] === "load"), false);
  }
});

test("native build configuration defaults to sample app IDs, never adds ATT, and rejects incomplete live config", t => {
  const configure = require("../app.config.js");
  setEnv(t, "APP_ENV", "dev"); setEnv(t, "EXPO_PUBLIC_APP_ENV", "dev"); setEnv(t, "EXPO_PUBLIC_ADS_MODE", "disabled");
  setEnv(t, "EXPO_PUBLIC_ADMOB_IOS_APP_ID", ""); setEnv(t, "EXPO_PUBLIC_ADMOB_ANDROID_APP_ID", "");
  const plugin = configure({ config: { plugins: [] } }).plugins[0][1];
  assert.equal(plugin.iosAppId, "ca-app-pub-3940256099942544~1458002511");
  assert.equal(plugin.delayAppMeasurementInit, true); assert.equal(plugin.userTrackingUsageDescription, undefined);
  setEnv(t, "EXPO_PUBLIC_APP_ENV", "prod"); setEnv(t, "EXPO_PUBLIC_ADS_MODE", "live"); setEnv(t, "EXPO_PUBLIC_LIVE_ADS_ENABLED", "true");
  setEnv(t, "EXPO_PUBLIC_ADMOB_IOS_APP_ID", ""); setEnv(t, "EXPO_PUBLIC_ADMOB_ANDROID_APP_ID", "");
  assert.throws(() => configure({ config: {} }), /both platform AdMob App IDs/);
});

test("DEV builds use configured AdMob app IDs without enabling live ads or changing native identity", t => {
  const env = require("../eas.json").build.development.env;
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_AD") || name === "EXPO_PUBLIC_LIVE_ADS_ENABLED") setEnv(t, name, value);
  setEnv(t, "EXPO_PUBLIC_APP_ENV", "dev");
  const app = require("../app.json").expo, config = require("../app.config.js")({ config: app });
  const plugin = config.plugins.find(p => Array.isArray(p) && p[0] === "react-native-google-mobile-ads")[1];
  assert.equal(plugin.iosAppId, env.EXPO_PUBLIC_ADMOB_IOS_APP_ID);
  assert.equal(plugin.androidAppId, env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID);
  assert.equal(plugin.androidSdk, "classic");
  const { setAndroidSdkGradleProperties } = require("react-native-google-mobile-ads/app.plugin");
  assert.deepEqual(setAndroidSdkGradleProperties([], plugin.androidSdk), [
    { type: "property", key: "RNGMA_ANDROID_BACKEND", value: "classic" },
  ]);
  assert.equal(plugin.delayAppMeasurementInit, true); assert.equal(plugin.userTrackingUsageDescription, undefined);
  assert.equal(config.ios.bundleIdentifier, "com.osegssteam.evrenthia");
  assert.equal(config.android.package, "com.osegssteam.evrenthia");
  assert.equal(process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, "false");
  assert.equal(resolveAdMode(process.env.EXPO_PUBLIC_ADS_MODE, "dev", true, true, false, true), "test");
});

test("configured real units and blank test-device IDs still use demo banners and never request a real rewarded unit", async t => {
  const env = require("../eas.json").build.development.env;
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "");
  const f = adFixture(t, env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID);
  assert.equal(f.liveAdsConfigured, true); f.setNativeAdScope("sub", true);
  assert.equal(f.render(), null); f.effects[0](); await tick();
  assert.equal(f.render().props.children[0].props.unitId, "official-adaptive-banner");
  assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1].testDeviceIdentifiers, ["EMULATOR"]);
  await assert.rejects(f.adMobAdapter.showRewarded(), /configuration mismatch/);
  assert.equal(f.calls.filter(c => c[0] === "POST" && c[1] === apiRoutes.prepareAdReward).length, 1);
  assert.ok(f.traces.some(([event]) => event === "sdk.ready"));
  assert.equal(f.traces.some(([event]) => event === "rewarded.request.load"), false);
  assert.equal(f.calls.some(c => c[0] === "create" || c[0] === "load"), false);
});

test("consent exceptions reproduce the generic Shop failure before prepare or native ad loading", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true);
  f.sdk.AdsConsent.gatherConsent = async () => { throw Object.assign(new Error("Consent configuration unavailable"), { code: "consent-update-failed" }); };
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const flow = new RewardedAds(f.adMobAdapter); flow.setScope("sub", true); await flow.refresh(); await flow.request();
  assert.match(flow.getSnapshot().error, /No Ad Available.*No reward confirmed/);
  assert.equal(flow.getSnapshot().status.coins, 100);
  assert.equal(f.calls.some(c => ["POST", "initialize", "create", "load"].includes(c[0])), false);
  assert.deepEqual(f.traces.at(-1), ["consent.failed", { placement: "rewarded", code: "consent-update-failed" }]);
});

test("prepare HTTP rejection propagates without response/URL traces or native loading", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true);
  f.api.post = async () => { throw Object.assign(new Error("Request failed with status code 403"), {
    response: { status: 403, data: { error: { code: "FORBIDDEN", message: "Not allowed", details: { token: "private-token" } }, binding: "private-binding" } },
  }); };
  await assert.rejects(f.adMobAdapter.showRewarded(), /403/);
  assert.ok(f.traces.some(([event]) => event === "sdk.ready"));
  assert.equal(f.traces.some(([event]) => event === "rewarded.request.load"), false);
  assert.doesNotMatch(JSON.stringify(f.traces), /private-token|private-binding/);
  assert.equal(f.calls.some(c => c[0] === "load"), false);
});

test("native rewarded errors are traced without granting or confirming a reward", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true);
  const showing = f.adMobAdapter.showRewarded(); const rejected = assert.rejects(showing, /Ad unavailable/); await tick();
  assert.ok(f.calls.some(([event]) => event === "load"));
  f.events.get("error")(Object.assign(new Error("No fill"), { code: "googleMobileAds/no-fill" }));
  await rejected;
  assert.deepEqual(f.traces.find(([event]) => event === "rewarded.load.failed")[1], { code: "googleMobileAds/no-fill" });
  assert.equal(f.calls.filter(c => c[0] === "POST").length, 1);
  assert.equal(f.calls.some(c => c[1] === apiRoutes.adReward), false);
});

test("confirmed Free banner waits for consent and SDK readiness, then uses an official adaptive test unit", async t => {
  const f = adFixture(t); f.setNativeAdScope("sub", true); assert.equal(f.render(), null);
  f.effects[0](); await tick();
  const tree = f.render(), banner = tree.props.children[0];
  assert.equal(banner.props.unitId, "official-adaptive-banner"); assert.equal(banner.props.size, "ADAPTIVE");
  assert.equal(banner.props.requestOptions.requestNonPersonalizedAdsOnly, true);
  f.setNativeAdScope("sub", false); assert.equal(f.render(), null);
});

test("production mode uses the same real units for registered testers and public devices on both platforms", async t => {
  const env = require("../eas.json").build.development.env;
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
  for (const platform of ["ios", "android"]) for (const registered of [true, false]) {
    const device = "A".repeat(32), prefix = `EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}`;
    setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", registered ? `${device},${device}` : "");
    const f = adFixture(t, env[`${prefix}_REWARDED_UNIT_ID`], platform, "live");
    assert.equal(f.liveAdsConfigured, true); f.setNativeAdScope("confirmed-free", true);
    f.render(); f.effects[0](); await tick();
    for (const placement of ["HOME", "SHOP"]) {
      const banner = f.render(placement).props.children[0];
      assert.equal(banner.props.unitId, env[`${prefix}_${placement}_BANNER_UNIT_ID`]);
      banner.props.onAdLoaded();
    }
    assert.deepEqual(f.calls.find(c => c[0] === "request-config")[1], { testDeviceIdentifiers: registered ? [device] : [] });
    const showing = f.adMobAdapter.showRewarded(); await tick();
    assert.equal(f.calls.find(c => c[0] === "create")[1], env[`${prefix}_REWARDED_UNIT_ID`]);
    f.events.get("loaded")(); await tick(); f.events.get("earned")(); f.events.get("closed")(); await showing;
    assert.deepEqual(f.calls.filter(c => c[0] === "POST").map(c => c[1]), [apiRoutes.prepareAdReward]);
    assert.ok(f.traces.some(([event]) => event === "rewarded.load.success"));
    assert.doesNotMatch(JSON.stringify(f.traces), /ca-app-pub|opaque-binding|adm:opaque|AAAAAAAA/);
    f.setNativeAdScope("confirmed-premium", false);
    assert.equal(f.render(), null);
    const before = f.calls.length;
    await assert.rejects(f.adMobAdapter.showRewarded(), /no longer eligible/);
    assert.equal(f.calls.length, before);
  }
});

test("production configuration fails closed for missing units, publisher mismatch, duplicates, demos and invalid test devices", async t => {
  const env = require("../eas.json").build.development.env;
  for (const invalid of [
    { EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: "" },
    { EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID: "ca-app-pub-1234567890123456/1234567890" },
    { EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID: env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID },
    { EXPO_PUBLIC_ADMOB_IOS_APP_ID: "ca-app-pub-3940256099942544~1458002511" },
    { EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "not-a-test-device" },
  ]) {
    for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
    setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "");
    for (const [name, value] of Object.entries(invalid)) setEnv(t, name, value);
    const f = adFixture(t, env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID, "ios", "live"); f.setNativeAdScope("free", true);
    f.render(); f.effects[0](); await tick(); assert.equal(f.render(), null);
    await assert.rejects(f.adMobAdapter.showRewarded(), { code: "AD_CONFIGURATION_INVALID" });
    assert.deepEqual(f.calls, []);
    assert.ok(f.traces.some(([event]) => event === "configuration.invalid"));
  }
});

test("required privacy options remain accessible when consent denies ads, SDK initialization fails or banners have no fill", async t => {
  const env = require("../eas.json").build.development.env;
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "");
  for (const reason of ["denied", "sdk-error", "no-fill"]) {
    const f = adFixture(t, env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID, "ios", "live"); f.setNativeAdScope("free", true);
    f.sdk.AdsConsent.getConsentInfo = async () => ({ canRequestAds: reason !== "denied", privacyOptionsRequirementStatus: "REQUIRED" });
    f.sdk.AdsConsent.showPrivacyOptionsForm = async () => f.calls.push(["privacy-form"]);
    if (reason === "sdk-error") f.sdk.default = () => ({ setRequestConfiguration: async () => {}, initialize: async () => { throw { code: "googleMobileAds/network-error" }; } });
    f.render(); f.effects[0](); await tick();
    if (reason === "no-fill") f.render().props.children[0].props.onAdFailedToLoad({ code: "googleMobileAds/no-fill", message: "private-provider-message" });
    const tree = f.render();
    assert.equal(tree.props.children[0], null);
    assert.equal(tree.props.children.some(n => n?.props?.title === "Ad privacy options"), false);
    assert.equal(f.calls.some(c => c[0] === "POST" || c[0] === "create" || c[0] === "load"), false);
    if (reason === "denied") {
      assert.deepEqual(f.calls, [["consent"]]);
      assert.ok(f.traces.some(([event]) => event === "consent.blocked"));
    }
    f.renderPrivacy(); f.effects.at(-1)(); await tick();
    const privacy = f.renderPrivacy(); assert.equal(privacy.props.title, "Ad privacy options");
    privacy.props.onPress(); await tick();
    assert.ok(f.calls.some(c => c[0] === "privacy-form"));
    assert.doesNotMatch(JSON.stringify(f.traces), /private-provider-message/);
  }
});

test("explicit live native configuration rejects unsafe IDs without choosing an ATT strategy", t => {
  const env = require("../eas.json").build.development.env, configure = require("../app.config.js");
  for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
  setEnv(t, "EXPO_PUBLIC_APP_ENV", "prod"); setEnv(t, "EXPO_PUBLIC_ADS_MODE", "live"); setEnv(t, "EXPO_PUBLIC_LIVE_ADS_ENABLED", "true");
  const plugin = configure({ config: {} }).plugins[0][1];
  assert.equal(plugin.iosAppId, env.EXPO_PUBLIC_ADMOB_IOS_APP_ID);
  assert.equal(plugin.delayAppMeasurementInit, true);
  assert.equal(plugin.userTrackingUsageDescription, undefined);
  for (const invalid of [
    { EXPO_PUBLIC_ADMOB_IOS_APP_ID: "ca-app-pub-3940256099942544~1458002511" },
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: "" },
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: "ca-app-pub-1234567890123456/1234567890" },
    { EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID: env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID },
  ]) {
    for (const [name, value] of Object.entries(env)) if (name.startsWith("EXPO_PUBLIC_ADMOB_")) setEnv(t, name, value);
    for (const [name, value] of Object.entries(invalid)) setEnv(t, name, value);
    assert.throws(() => configure({ config: {} }), /Live IOS ads require/);
  }
});

test("earned reward leaves verifying UI and unchanged balance until the authenticated server poll confirms", async () => {
  const confirmation = deferred();
  const { RewardedAds } = load("../src/ads/rewarded.ts", { "../api/errors": { apiError } });
  const status = { dailyLimit: 3, rewardCoins: 10, coins: 100, rewardedAdsUsedToday: 0, rewardedAdsRemainingToday: 3, date: "2026-10-08", timeZone: "UTC", available: true };
  const flow = new RewardedAds({ getRewardStatus: async () => status, showRewarded: async () => ({ providerEventId: "opaque", devSimulation: false }), verifyRewardedCompletion: () => confirmation.promise });
  flow.setScope("sub", true); await flow.refresh(); const request = flow.request(); await tick();
  assert.equal(flow.getSnapshot().phase, "claiming"); assert.equal(flow.getSnapshot().status.coins, 100);
  confirmation.resolve({ ...status, coins: 110, rewardedAdsUsedToday: 1, rewardedAdsRemainingToday: 2, duplicate: false });
  assert.equal((await request).coins, 110);
});

test("Premium UI uses localized package prices, disables purchase during verification, and retains restore/manage", () => {
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  let premium = false;
  const billingState = { ready: true, busy: false, options, verificationPending: false };
  const Screen = load("../app/premium.tsx", {
    react: { useCallback: fn => fn }, "expo-router": { useFocusEffect() {}, router: {} },
    "react-native": { ScrollView: "Scroll", Text: "Text", Platform: { select: value => value.default }, StyleSheet: { create: x => x } },
    "../src/context/AuthContext": { useAuth: () => ({ billing: { provider: { available: true } }, billingState }) },
    "../src/entitlements/useEntitlements": { useEntitlements: () => ({ premium, confirmed: true, loading: false, refresh() {} }) },
    "../src/components/ui/Primitives": { ScreenShell: "Scroll" },
    "../src/components/LifeCard": "Card", "../src/components/LifeButton": "Button", "../src/theme/theme": theme,
  }).default;
  assert.equal(nodes(Screen()).find(n => n.props.title === "Subscribe Monthly · €4,99").props.disabled, false);
  billingState.verificationPending = true;
  assert.equal(nodes(Screen()).find(n => n.props.title === "Subscribe Monthly · €4,99").props.disabled, true);
  assert.ok(nodes(Screen()).find(n => n.props.title === "Retry plan verification"));
  premium = true; assert.ok(nodes(Screen()).find(n => n.props.title === "Manage Subscription"));
  assert.ok(nodes(Screen()).find(n => n.props.title === "Restore Purchases"));
});

test("production Shop refuses a changed reward quote, cap or settlement zone", async t => {
  const env = require("../eas.json").build.production.env;
  for (const [key, value] of Object.entries(env)) setEnv(t, key, value);
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  const f = adFixture(t, env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID, "ios", "banners");
  f.setNativeAdScope("free", true, () => true);
  const offer = { rewardCoins: 10, dailyLimit: 3, timeZone: "UTC", available: true };
  for (const change of [{ rewardCoins: 2 }, { rewardCoins: 20 }, { dailyLimit: 4 }, { timeZone: "EST" }]) {
    f.api.get = async () => ({ data: { ...offer, ...change } });
    await assert.rejects(f.adMobAdapter.getRewardStatus(), /Unrecognized/);
    f.api.get = async () => ({ data: { ...offer, ...change, claimStatus: "GRANTED", duplicate: false } });
    await assert.rejects(f.adMobAdapter.verifyRewardedCompletion("adm:test"), /Unrecognized/);
  }
  f.api.get = async () => ({ data: offer });
  assert.deepEqual(await f.adMobAdapter.getRewardStatus(), offer);
  assert.deepEqual(f.calls, []);
});

test("production Shop opt-in preserves public permission, quoted coins, consent and route restrictions", async t => {
  for (const [key, value] of Object.entries(require("../eas.json").build.production.env)) setEnv(t, key, value);
  const unit = "ca-app-pub-9453537141674066/3668257544";
  setEnv(t, "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "appl_fixture_public_key");
  setEnv(t, "EXPO_PUBLIC_REWARDED_ADS_ENABLED", "true");
  setEnv(t, "EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID", unit);
  const f = adFixture(t, unit, "ios", "banners");
  assert.equal(f.liveAdsConfigured, true);
  f.setNativeAdScope("free", true, () => false);
  await assert.rejects(f.adMobAdapter.showRewarded(2));
  assert.equal(f.calls.length, 0);
  f.setNativeAdScope("free", true, () => true, true);
  await assert.rejects(f.adMobAdapter.showRewarded(2), /mismatch/);
  assert.equal(f.calls.some(([name]) => name === "load"), false);
  f.api.post = async () => ({ data: { providerEventId: "adm:test", binding: "opaque", adUnitId: unit, rewardCoins: 2 } });
  await assert.rejects(f.adMobAdapter.showRewarded(10), /mismatch/);
  assert.equal(f.calls.some(([name]) => name === "create"), false);
  f.api.post = async () => ({ data: { providerEventId: "adm:test", binding: "opaque", adUnitId: unit, rewardCoins: 10 } });
  const pending = f.adMobAdapter.showRewarded(10);
  await tick();
  assert.equal(f.calls.find(([name]) => name === "create")[1], unit);
  f.setNativeAdScope("free", true, () => true, false);
  await assert.rejects(pending, /eligible/);
  assert.equal(f.calls.some(([name]) => name === "show"), false);
});

test("development without a registered device plays demo inventory with no reward API or credit", async t => {
  setEnv(t, "EXPO_PUBLIC_APP_ENV", "dev");
  setEnv(t, "EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS", "");
  const f = adFixture(t);
  f.setNativeAdScope("free", true);
  assert.equal(f.adMobAdapter.demoOnly, true);
  const pending = f.adMobAdapter.showRewarded();
  await tick();
  assert.equal(f.calls.find(c => c[0] === "create")[1], "official-test-rewarded");
  f.events.get("loaded")();
  f.events.get("earned")();
  f.events.get("closed")();
  assert.deepEqual(await pending, { demo: true });
  assert.equal(f.calls.some(c => ["POST", "GET"].includes(c[0])), false);
});
