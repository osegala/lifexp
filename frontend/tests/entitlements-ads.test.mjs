import { noticeJsxRuntime, noticeImport } from "./notice-test-support.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import * as model from "../src/entitlements/model.ts";
import * as adsModel from "../src/ads/model.ts";
import * as theme from "../src/theme/theme.ts";
import * as adDiagnostics from "../src/ads/debug.ts";
// Use the real controller; transpilation resolves its extensionless imports without a runtime loader.
const require = createRequire(import.meta.url);
const premium = { ...model.FREE_ENTITLEMENTS, plan: "PREMIUM", premium: true, adsEnabled: false, subscriptionStatus: "ACTIVE", source: "TEST" };
function load(path, imports) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  new Function("require", "exports", code)(id => { if (id === "react/jsx-runtime") return noticeJsxRuntime; const notice = noticeImport(id, imports); if (notice !== undefined) return notice; return id in imports ? imports[id] : id === "./debug" ? adDiagnostics : (() => { throw new Error(`Missing ${id}`); })(); }, exports);
  return exports;
}
const react = { useCallback: fn => fn, useEffect() {}, useRef: value => ({ current: value }),
  useState: value => [typeof value === "function" ? value() : value, () => {}], useSyncExternalStore: (_, get) => get(),
  createContext: value => ({ value, Provider: "Provider" }), useContext: c => c.value };
const native = { ...Object.fromEntries(["View", "Text", "ScrollView", "Pressable"].map(name => [name, name])), Platform: { select: value => value.default }, StyleSheet: { create: x => x } };
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
const text = tree => typeof tree === "string" ? tree : Array.isArray(tree) ? tree.map(text).join("") : tree?.props ? text(typeof tree.type === "function" ? tree.type(tree.props) : tree.props.children) : "";

test("canonical UI normalization accepts existing server responses but never device time or unknown status as authority", () => {
  assert.deepEqual(model.normalizeEntitlements({ plan: "FREE", subscriptionStatus: "FREE" }), model.FREE_ENTITLEMENTS);
  assert.equal(model.isPremium(model.normalizeEntitlements(premium)), true);
  assert.equal(model.shouldShowAds(premium), false);
  assert.equal(model.shouldShowAds(model.FREE_ENTITLEMENTS), true);
  for (const v of [null, { ...premium, subscriptionStatus: "UNKNOWN" }, { ...premium, expiresAt: "invalid" }, { ...premium, adsEnabled: true }, { ...model.FREE_ENTITLEMENTS, premium: true }]) assert.throws(() => model.normalizeEntitlements(v));
  assert.equal(model.normalizeEntitlements({ plan: "FREE", subscriptionStatus: "EXPIRED", expiresAt: "2000-01-01" }).premium, false);
  // Expiry is interpreted by the server; a bad device clock must not turn on ads for Premium.
  assert.equal(model.normalizeEntitlements({ ...premium, expiresAt: "2000-01-01" }).premium, true);
});

test("default ad configuration cannot enable live ads or DEV placeholders in production", () => {
  assert.equal(adsModel.resolveAdMode(undefined, "dev", true), "disabled");
  assert.equal(adsModel.resolveAdMode("placeholder", "dev", true), "placeholder");
  for (const [value, env, dev] of [["live", "dev", true], ["placeholder", "prod", true], ["placeholder", "dev", false]]) assert.equal(adsModel.resolveAdMode(value, env, dev), "disabled");
});

function adFixture({ production = false, demo = false, qualification = false } = {}) {
  let context;
  const auth = { user: { id: "tester", onboardingCompleted: true }, loading: false, entitlements: model.FREE_ENTITLEMENTS,
    entitlementsLoading: false, entitlementsConfirmed: true, entitlementsError: null, refreshEntitlements: async () => true };
  const state = { route: "/dashboard", feedback: false, auth, bannerPermission: true, policyRequests: [],
    rewardStatus: { dailyLimit: 3, rewardCoins: 10, coins: 100, rewardedAdsUsedToday: 0, rewardedAdsRemainingToday: 3,
      date: "2026-11-12", timeZone: "UTC", available: false } };
  const hook = load("../src/entitlements/useEntitlements.ts", { "../context/AuthContext": { useAuth: () => auth }, "./model": model }).useEntitlements;
  globalThis.__DEV__ = !production;
  const ads = load("../src/ads/Ads.tsx", { react: { ...react, createContext: value => (context = react.createContext(value)),
    useState: initial => { const value = initial(); if (value instanceof BannerPolicyFixture) return [value, () => {}]; return [state.flow ??= value, () => {}]; } },
    "expo-router": { usePathname: () => state.route }, "react-native": native,
    "../context/AuthContext": { useAuth: () => auth }, "../context/CompletionFeedbackContext": { useFeedbackActive: () => state.feedback },
    "../entitlements/useEntitlements": { useEntitlements: hook }, "../entitlements/model": model,
    "../config/environment": { environment: { environment: production ? "prod" : "dev" } }, "../components/LifeCard": "Card", "../components/LifeButton": "Button",
    "../theme/theme": theme, "./model": adsModel, "./adapter": { devAdAdapter: {} },
    "./banner-policy": { BannerPolicy: BannerPolicyFixture, BANNER_POLICY_TIMEOUT_MS: 8000 },
    "../api/client": { api: { get: async (...args) => { state.policyRequests.push(args); return { data: model.FREE_ENTITLEMENTS }; } } },
    "../api/routes": { apiRoutes: { entitlements: "/entitlements" } },
    "./rewarded": load("../src/ads/rewarded.ts", { "../api/errors": load("../src/api/errors.ts", {}) }),
    "./native": production ? { publicRewards: !demo && !qualification, adMobAdapter: { demoOnly: demo, getRewardStatus: async () => state.rewardStatus }, NativeBanner: "NativeBanner", nativeAdsSupported: true, liveAdsConfigured: !demo && !qualification, demoAdsConfigured: demo, qualificationAdsConfigured: qualification,
      setNativeAdScope: (userId, allowed) => { state.nativeAllowed = allowed; } } : load("../src/ads/native.tsx", {}) });
  state.render = placement => { context.value = ads.AdProvider({ children: null }).props.value; return ads.BannerAdPlacement({ placement }); };
  state.ads = ads;
  return state;

  function BannerPolicyFixture(fetchPolicy) {
    state.fetchBannerPolicy = fetchPolicy;
    this.subscribe = () => () => {}; this.getSnapshot = () => state.bannerPermission; this.setScope = () => {};
    this.permits = userId => userId === "tester" && state.bannerPermission;
  }
}

test("the banner lease uses the shared entitlement client without changing authentication scope or timeout", async () => {
  const f = adFixture({ production: true }); f.render("HOME");
  const signal = new AbortController().signal;
  await f.fetchBannerPolicy("tester", signal);
  assert.deepEqual(f.policyRequests, [["/entitlements", { expectedUserId: "tester", signal, timeout: 8000 }]]);
});

test("qualification hides every banner and offers rewards only to confirmed eligible Free users with server availability", async t => {
  const previous = { mode: process.env.EXPO_PUBLIC_ADS_MODE, live: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED };
  process.env.EXPO_PUBLIC_ADS_MODE = "qualification";process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED = "false";
  t.after(() => { for (const [k,v] of [["EXPO_PUBLIC_ADS_MODE",previous.mode],["EXPO_PUBLIC_LIVE_ADS_ENABLED",previous.live]]) {
    if(v===undefined)delete process.env[k];else process.env[k]=v;
  } delete globalThis.__DEV__; });
  const f=adFixture({production:true,qualification:true});f.route="/shop";
  assert.equal(f.render("SHOP"),null);assert.equal(f.ads.RewardedAdButton({}),null);
  f.rewardStatus.available=true;f.flow.setScope("tester",true);await f.flow.refresh();f.render("SHOP");
  assert.match(text(f.ads.RewardedAdButton({})),/qualification/);
  f.route="/dashboard";assert.equal(f.render("HOME"),null);assert.equal(f.ads.RewardedAdButton({}),null);
  f.route="/shop";
  for(const field of ["loading","entitlementsLoading"]){f.auth[field]=true;f.render("SHOP");assert.equal(f.ads.RewardedAdButton({}),null);f.auth[field]=false;}
  f.auth.entitlementsConfirmed=false;f.render("SHOP");assert.equal(f.ads.RewardedAdButton({}),null);
  f.auth.entitlementsConfirmed=true;f.auth.entitlements=premium;f.render("SHOP");assert.equal(f.ads.RewardedAdButton({}),null);assert.equal(f.nativeAllowed,false);
});

test("actual provider and banner render only confirmed FREE at an allowed placement; Premium/loading/failure/onboarding are hidden", t => {
  const old = process.env.EXPO_PUBLIC_ADS_MODE; process.env.EXPO_PUBLIC_ADS_MODE = "placeholder";
  t.after(() => { if (old === undefined) delete process.env.EXPO_PUBLIC_ADS_MODE; else process.env.EXPO_PUBLIC_ADS_MODE = old; delete globalThis.__DEV__; });
  const f = adFixture(); assert.match(text(f.render("HOME")), /No ad network is connected/);
  assert.match(f.render("HOME").props.accessibilityLabel, /DEV only/);
  f.auth.entitlements = premium; assert.equal(f.render("HOME"), null);
  f.auth.entitlements = model.FREE_ENTITLEMENTS;
  for (const field of ["loading", "entitlementsLoading"]) { f.auth[field] = true; assert.equal(f.render("HOME"), null); f.auth[field] = false; }
  f.auth.entitlementsConfirmed = false; assert.equal(f.render("HOME"), null); f.auth.entitlementsConfirmed = true;
  f.auth.user.onboardingCompleted = false; assert.equal(f.render("HOME"), null); f.auth.user.onboardingCompleted = true;
  f.auth.user = null; assert.equal(f.render("HOME"), null);
  assert.equal(f.ads.InterstitialAdPlacement(), null);
});

test("the public production profile renders Free banners and suppresses all Premium/reward offers", t => {
  const keys = ["EXPO_PUBLIC_ADS_MODE", "EXPO_PUBLIC_LIVE_ADS_ENABLED"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    delete globalThis.__DEV__;
  });
  for (const key of keys) process.env[key] = require("../eas.json").build.production.env[key];
  const f = adFixture({ production: true });
  f.bannerPermission = false;
  assert.equal(f.render("HOME"), null); assert.equal(f.nativeAllowed, false);
  f.bannerPermission = true;
  for (const entitlements of [model.FREE_ENTITLEMENTS, premium]) {
    f.auth.entitlements = entitlements;
    for (const [placement, route] of [["HOME", "/dashboard"], ["SHOP", "/shop"]]) {
      f.route = route;
      const banner = f.render(placement);
      if (entitlements.premium) assert.equal(banner, null); else assert.equal(banner.type, "NativeBanner");
      assert.equal(f.ads.RewardedAdButton({}), null);
      assert.equal(f.nativeAllowed, !entitlements.premium);
    }
  }
  f.auth.entitlements = model.FREE_ENTITLEMENTS; f.auth.user.id = "other-account";
  assert.equal(f.render("SHOP"), null, "old account permission cannot render during the new account's first frame");
  assert.equal(f.nativeAllowed, false);
});

test("production banners can load while the reward gate is off; a coin promise appears only after server availability", async t => {
  const previous = { mode: process.env.EXPO_PUBLIC_ADS_MODE, live: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED };
  t.after(() => {
    for (const [key, value] of [["EXPO_PUBLIC_ADS_MODE", previous.mode], ["EXPO_PUBLIC_LIVE_ADS_ENABLED", previous.live]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    delete globalThis.__DEV__;
  });
  process.env.EXPO_PUBLIC_ADS_MODE = "banners"; process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED = "true";
  const f = adFixture({ production: true }); f.route = "/shop";
  assert.equal(f.render("SHOP").type, "NativeBanner"); assert.equal(f.ads.RewardedAdButton({}), null);
  f.flow.setScope("tester", true); await f.flow.refresh(); f.render("SHOP");
  assert.equal(f.ads.RewardedAdButton({}), null);
  f.rewardStatus.available = true; await f.flow.refresh(); f.render("SHOP");
  assert.match(text(f.ads.RewardedAdButton({})), /Guild Treasury/);
  assert.match(text(f.ads.RewardedAdButton({})), /3 rewards per UTC day · Up to 30 coins daily/);
  assert.ok(nodes(f.ads.RewardedAdButton({})).some(n => n.props.title === "Watch Ad → Earn 10 Coins" && !n.props.disabled));
  f.auth.entitlements = premium; f.render("SHOP"); assert.equal(f.ads.RewardedAdButton({}), null);
  f.auth.entitlements = model.FREE_ENTITLEMENTS;
  f.route = "/dashboard"; assert.equal(f.render("HOME").type, "NativeBanner"); assert.equal(f.ads.RewardedAdButton({}), null);
  f.route = "/shop"; f.rewardStatus.available = false; await f.flow.refresh();
  assert.equal(f.render("SHOP").type, "NativeBanner"); assert.equal(f.ads.RewardedAdButton({}), null);
  await f.flow.request(); assert.equal(f.flow.getSnapshot().phase, "idle");
  f.rewardStatus = null; await f.flow.refresh(); f.render("SHOP");
  const retry = f.ads.RewardedAdButton({});
  assert.ok(nodes(retry).some(n => n.props.title === "Retry ad reward status"));
  assert.equal(nodes(retry).some(n => /Earn.*Coins/.test(n.props.title ?? "")), false);
  f.auth.entitlements = premium; f.render("SHOP"); assert.equal(f.ads.RewardedAdButton({}), null);
});

test("release placements allow confirmed Free and remain ad-free for server-confirmed Premium including sandbox reviewers", t => {
  const saved = { mode: process.env.EXPO_PUBLIC_ADS_MODE, live: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, dev: globalThis.__DEV__ };
  t.after(() => {
    for (const [name, value] of [["EXPO_PUBLIC_ADS_MODE", saved.mode], ["EXPO_PUBLIC_LIVE_ADS_ENABLED", saved.live]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    if (saved.dev === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = saved.dev;
  });
  process.env.EXPO_PUBLIC_ADS_MODE = "live"; process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED = "true";
  const f = adFixture({ production: true });
  for (const [placement, route] of [["HOME", "/dashboard"], ["SHOP", "/shop"]]) {
    f.route = route; f.auth.entitlements = model.FREE_ENTITLEMENTS;
    assert.equal(f.render(placement).type, "NativeBanner"); assert.equal(f.nativeAllowed, true);
    for (const environment of ["production", "sandbox"]) {
      // Ads consume the server entitlement; transaction environment never controls eligibility.
      f.auth.entitlements = model.normalizeEntitlements({ ...premium, source: "APPLE", environment });
      assert.equal(f.render(placement), null); assert.equal(f.nativeAllowed, false);
      assert.equal(f.ads.RewardedAdButton({}), null);
    }
    f.auth.entitlements = model.FREE_ENTITLEMENTS;
    f.auth.billingState = { verificationPending: true }; assert.equal(f.render(placement), null);
    delete f.auth.billingState;
  }
  assert.equal(f.ads.InterstitialAdPlacement(), null);
});

test("DEV placeholders clearly identify Home and Shop slots without changing eligibility or live-ad safety", t => {
  const old = process.env.EXPO_PUBLIC_ADS_MODE; process.env.EXPO_PUBLIC_ADS_MODE = "placeholder";
  t.after(() => { if (old === undefined) delete process.env.EXPO_PUBLIC_ADS_MODE; else process.env.EXPO_PUBLIC_ADS_MODE = old; delete globalThis.__DEV__; });
  const f = adFixture();
  for (const [placement, route, label] of [["HOME", "/dashboard", "Home"], ["SHOP", "/shop", "Shop"]]) {
    f.route = route;
    const banner = f.render(placement);
    assert.match(text(banner), new RegExp(`Ad placement — DEV only${label} banner`));
    assert.match(banner.props.accessibilityLabel, new RegExp(`${label} banner`));
    assert.equal(banner.props.style.minHeight, 100); assert.equal(banner.props.style.borderWidth, 2);
    assert.equal(banner.props.style.backgroundColor, theme.colors.cardLight);
    f.auth.entitlements = premium; assert.equal(f.render(placement), null); f.auth.entitlements = model.FREE_ENTITLEMENTS;
    f.auth.entitlementsLoading = true; assert.equal(f.render(placement), null); f.auth.entitlementsLoading = false;
    f.auth.entitlementsConfirmed = false; assert.equal(f.render(placement), null); f.auth.entitlementsConfirmed = true;
    f.feedback = true; assert.equal(f.render(placement), null); f.feedback = false;
  }
  delete process.env.EXPO_PUBLIC_ADS_MODE; assert.equal(f.render("SHOP"), null);
  assert.equal(f.ads.InterstitialAdPlacement(), null);
});

test("public production has only Free banners while TestFlight retains banners and its no-credit demo button", t => {
  const profiles = require("../eas.json").build;
  const keys = ["EXPO_PUBLIC_ADS_MODE", "EXPO_PUBLIC_LIVE_ADS_ENABLED"];
  const before = keys.map(key => process.env[key]), dev = globalThis.__DEV__;
  t.after(() => {
    keys.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; });
    if (dev === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = dev;
  });
  for (const profile of ["production", "testflight-ads"]) {
    for (const key of keys) process.env[key] = profiles[profile].env[key];
    const f = adFixture({ production: true, demo: profile === "testflight-ads" });
    for (const [placement, route] of [["HOME", "/dashboard"], ["SHOP", "/shop"]]) {
      f.route = route;
      const banner = f.render(placement), button = f.ads.RewardedAdButton({});
      if (profile === "production") {
        assert.equal(banner.type, "NativeBanner"); assert.equal(button, null); assert.equal(f.nativeAllowed, true);
      } else {
        assert.equal(banner.type, "NativeBanner"); assert.equal(f.nativeAllowed, true);
        if (placement === "HOME") assert.equal(button, null);
        else {
          const watch = nodes(button).find(node => node.props.title === "Watch a demo ad");
          assert.ok(watch); assert.equal(watch.props.disabled, false);
          assert.match(text(button), /No coins are awarded/);
        }
      }
    }
  }
});

test("TestFlight demo Home/Shop placements show for confirmed Free and suppress Premium, pending billing and ineligible accounts", t => {
  const previous = { mode: process.env.EXPO_PUBLIC_ADS_MODE, live: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, dev: globalThis.__DEV__ };
  t.after(() => {
    for (const [key, value] of [["EXPO_PUBLIC_ADS_MODE", previous.mode], ["EXPO_PUBLIC_LIVE_ADS_ENABLED", previous.live]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    if (previous.dev === undefined) delete globalThis.__DEV__; else globalThis.__DEV__ = previous.dev;
  });
  process.env.EXPO_PUBLIC_ADS_MODE = "demo"; process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED = "false";
  const f = adFixture({ production: true, demo: true });
  for (const [placement, route] of [["HOME", "/dashboard"], ["SHOP", "/shop"]]) {
    f.route = route; assert.equal(f.render(placement).type, "NativeBanner");
    if (placement === "SHOP") {
      const tree = f.ads.RewardedAdButton({}); assert.match(text(tree), /Test ad only. No coins are awarded/);
      assert.doesNotMatch(text(tree), /10 coins|allowance|server verification/);
    }
    for (const environment of ["production", "sandbox"]) {
      f.auth.entitlements = model.normalizeEntitlements({ ...premium, source: "APPLE", environment });
      assert.equal(f.render(placement), null); assert.equal(f.ads.RewardedAdButton({}), null);
    }
    f.auth.entitlements = model.FREE_ENTITLEMENTS;
    for (const key of ["busy", "verificationPending"]) {
      f.auth.billingState = { [key]: true }; assert.equal(f.render(placement), null);
    }
    delete f.auth.billingState;
    f.auth.entitlementsConfirmed = false; assert.equal(f.render(placement), null); f.auth.entitlementsConfirmed = true;
    f.auth.user.onboardingCompleted = false; assert.equal(f.render(placement), null); f.auth.user.onboardingCompleted = true;
    f.feedback = true; assert.equal(f.render(placement), null); f.feedback = false;
  }
  f.auth.user = null; assert.equal(f.render("SHOP"), null);
  assert.equal(f.ads.InterstitialAdPlacement(), null);
});

test("route and feedback guards exclude authentication, onboarding, editors, permission flows, completion and building celebration", t => {
  const old = process.env.EXPO_PUBLIC_ADS_MODE; process.env.EXPO_PUBLIC_ADS_MODE = "placeholder";
  t.after(() => { if (old === undefined) delete process.env.EXPO_PUBLIC_ADS_MODE; else process.env.EXPO_PUBLIC_ADS_MODE = old; delete globalThis.__DEV__; });
  const f = adFixture();
  for (const route of ["/onboarding", "/login", "/register", "/avatar", "/tasks", "/profile", "/base", "/premium"]) {
    f.route = route; assert.equal(f.render("HOME"), null); assert.equal(f.render("SHOP"), null);
  }
  f.route = "/shop"; assert.ok(f.render("SHOP")); assert.equal(f.render("HOME"), null);
  f.feedback = true; assert.equal(f.render("SHOP"), null); f.route = "/dashboard"; assert.equal(f.render("HOME"), null);
  for (const path of ["../app/onboarding.tsx", "../src/components/TaskEditor.tsx", "../src/components/AppearanceEditor.tsx", "../src/components/NotificationSettings.tsx", "../src/components/CompletionFeedback.tsx", "../src/components/BuildingUpgradeFeedback.tsx"]) {
    assert.doesNotMatch(readFileSync(new URL(path, import.meta.url), "utf8"), /BannerAdPlacement|RewardedAdButton|InterstitialAdPlacement|useAds/);
  }
  for (const [path, placement] of [["../app/(tabs)/dashboard.tsx", "HOME"], ["../app/(tabs)/shop.tsx", "SHOP"]]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    assert.equal(source.match(/<BannerAdPlacement /g).length, 1);
    if (placement === "HOME") {
      assert.match(source, /ad=\{<BannerAdPlacement placement="HOME" \/>\}/);
      assert.match(readFileSync(new URL("../src/components/HomeContent.tsx", import.meta.url), "utf8"), /footer=\{<View[^>]*>\{props\.ad\}<\/View>\}/);
    } else {
      assert.match(source, /banner=\{<BannerAdPlacement placement="SHOP" \/>\}/);
      assert.match(source, /rewarded=\{<RewardedAdButton/);
      assert.match(readFileSync(new URL("../src/components/ShopContent.tsx", import.meta.url), "utf8"), /ListFooterComponent=\{<View[^>]*>\{props\.rewarded\}<\/View>\}/);
    }
  }
});

function screen(path, entitlement) {
  const calls = [];
  const Screen = load(path, { react, "react-native": native, "expo-router": { useFocusEffect() {}, router: { push: x => calls.push(x), replace: x => calls.push(x), navigate() {} } },
    "@expo/vector-icons/MaterialCommunityIcons": "Icon", "../../src/context/AuthContext": { useAuth: () => ({ user: { username: "Hero", timeZone: "UTC", onboardingCompleted: true } }) },
    "../src/context/AuthContext": { useAuth: () => ({ billing: { provider: { available: false } }, billingState: { busy: false, ready: false, options: [] } }) },
    "../../src/api/client": {}, "../../src/api/routes": {}, "../../src/storage/localAccountData": {}, "../../src/notifications/device": {},
    "../../src/components/NotificationSettings": "Notifications", "../../src/components/XPBar": "XPBar", "../../src/components/LifeInput": "Input",
    "../../src/ads/native": { NativeAdPrivacyOptions: "AdPrivacyOptions" },
    ...Object.fromEntries(["../src", "../../src"].flatMap(prefix => [
      [`${prefix}/entitlements/useEntitlements`, { useEntitlements: () => entitlement }], [`${prefix}/theme/theme`, theme],
      [`${prefix}/components/ui/Primitives`, { ScreenShell: "Scroll", SectionHeader: ({ title }) => title, SurfaceCard: "Card", UiPressable: "Pressable", UiText: "Text" }],
      [`${prefix}/components/ui/Indicators`, { BadgePill: "Badge" }],
      [`${prefix}/components/LifeCard`, "Card"], [`${prefix}/components/LifeButton`, "Button"],
    ])) }).default;
  return { tree: Screen(), calls };
}

test("Profile shows server-derived Free Plan/Upgrade and Premium/Ad-free with the same Premium entry route", () => {
  for (const e of [model.FREE_ENTITLEMENTS, premium]) {
    const ui = screen("../app/(tabs)/profile.tsx", { ...e, confirmed: true });
    assert.match(text(ui.tree), e.premium ? /PremiumAd-free/ : /Free Plan/);
    assert.equal(nodes(ui.tree).find(n => n.type === "AdPrivacyOptions").props.enabled, true);
    const entry = nodes(ui.tree).find(n => n.props.title === (e.premium ? "View Premium" : "Upgrade to Premium"));
    assert.ok(entry); entry.props.onPress(); assert.deepEqual(ui.calls, ["/premium"]);
  }
});

test("Premium page never simulates purchase/restore or claims confirmation during failure/loading; refresh and back work", () => {
  for (const e of [{ ...model.FREE_ENTITLEMENTS, confirmed: true }, { ...premium, confirmed: true }, { ...model.FREE_ENTITLEMENTS, confirmed: false, loading: true }, { ...model.FREE_ENTITLEMENTS, confirmed: false, error: "Could not check your plan." }]) {
    let refreshed = 0;
    const ui = screen("../app/premium.tsx", { ...e, refresh: () => { refreshed++; } });
    assert.match(text(ui.tree), /Evrenthia Premium.*No ads.*Subscriptions are currently unavailable on this device/s);
    const purchase = nodes(ui.tree).find(n => n.props.title === "Load subscription prices");
    if (!e.premium) assert.equal(purchase.props.disabled, true);
    const refresh = nodes(ui.tree).find(n => n.props.title?.includes("plan") && n.type === "Button"); refresh.props.onPress(); assert.equal(refreshed, 1);
    nodes(ui.tree).find(n => n.props.title === "Back to Profile").props.onPress(); assert.deepEqual(ui.calls, ["/(tabs)/profile"]);
    assert.match(text(ui.tree), e.confirmed ? /Your plan is confirmed/ : /has not yet been confirmed/);
    assert.equal(nodes(ui.tree).find(n => n.props.title === "Restore Purchases").props.disabled, true);
  }
});
