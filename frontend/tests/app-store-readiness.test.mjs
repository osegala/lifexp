import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as runtime from "react/jsx-runtime";
import ts from "typescript";
import { legalUrls } from "../src/config/legal.ts";
import { authErrorMessage } from "../src/auth/errors.ts";
import * as theme from "../src/theme/theme.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
function load(path, imports) {
  const exports = {};
  const source = ts.transpileModule(read(path), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  new Function("require", "exports", source)(id => {
    if (id === "react/jsx-runtime") return runtime;
    assert.ok(id in imports, `Missing mock ${id}`); return imports[id];
  }, exports);
  return exports;
}
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
const native = { View: "View", Text: "Text", Pressable: "Pressable", StyleSheet: { create: x => x } };
const tick = () => new Promise(resolve => setImmediate(resolve));

test("legal destinations match the existing public policy/support and Apple's standard EULA", () => {
  assert.equal(legalUrls.privacy, "https://osegala.github.io/lifexp/privacy/");
  assert.equal(legalUrls.support, "https://osegala.github.io/lifexp/support/");
  assert.equal(legalUrls.terms, "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/");
  for (const value of Object.values(legalUrls)) {
    const url = new URL(value);
    assert.equal(url.protocol, "https:"); assert.equal(url.search, ""); assert.equal(url.username, "");
  }
  for (const path of ["../app/login.tsx", "../src/components/AccountRegistrationForm.tsx", "../app/premium.tsx", "../app/(tabs)/profile.tsx"]) {
    assert.match(read(path), /import LegalLinks from/); assert.match(read(path), /<LegalLinks(?: includeSupport)?\s*\/>/);
  }
  const registration = read("../src/components/AccountRegistrationForm.tsx");
  assert.ok(registration.indexOf("<LegalLinks") < registration.indexOf("<View style={styles.actions}>"));
});

test("legal links expose accessible native link targets, open exact URLs, and handle browser failures", async () => {
  const opened = [], alerts = [];
  let fail = false;
  const Links = load("../src/components/LegalLinks.tsx", {
    "react-native": { ...native, Linking: { openURL: async url => { opened.push(url); if (fail) throw new Error("unavailable"); } },
      Alert: { alert: (...args) => alerts.push(args) } }, "../config/legal": { legalUrls }, "../theme/theme": theme,
  }).default;
  const links = nodes(Links({ includeSupport: true })).filter(n => n.type === "Pressable");
  assert.deepEqual(links.map(n => n.props.accessibilityLabel), ["Privacy Policy", "Terms of Use (Apple EULA)", "Support"]);
  for (const link of links) {
    assert.equal(link.props.accessibilityRole, "link"); assert.ok(link.props.style.minHeight >= 44);
    link.props.onPress(); await tick();
  }
  assert.deepEqual(opened, [legalUrls.privacy, legalUrls.terms, legalUrls.support]);
  fail = true; links[0].props.onPress(); await tick();
  assert.match(alerts[0][1], /https:\/\/osegala.github.io\/lifexp\/privacy\//);
  assert.equal(nodes(Links({})).filter(n => n.type === "Pressable").length, 2);
});

function recovery(auth = {}) {
  const values = [], calls = [];
  let index = 0;
  const react = { useState(initial) { const i = index++; if (!(i in values)) values[i] = initial;
    return [values[i], value => { values[i] = value; }]; },
    useRef(initial) { const i = index++; return values[i] ??= { current: initial }; } };
  const Screen = load("../src/components/PasswordRecovery.tsx", {
    react, "react-native": native, "../auth/cognito": { cognitoAuth: {
      resetPassword: async email => { calls.push(["request", email]); },
      confirmResetPassword: async (...args) => { calls.push(["confirm", ...args]); }, ...auth } },
    "../auth/errors": { authErrorMessage }, "../theme/theme": theme, "./ui/AuthFrame": "Frame",
    "./ui/Buttons": { PrimaryButton: "Button", SecondaryButton: "Button" }, "./LifeInput": "Input", "./LegalLinks": "LegalLinks",
  }).default;
  const f = { calls, backs: 0, render() { index = 0; return Screen({ initialEmail: " hero@example.test ", onBack: () => f.backs++ }); },
    fill(label, value) { nodes(f.render()).find(n => n.props.accessibilityLabel === label).props.onChangeText(value); },
    button(title) { return nodes(f.render()).find(n => n.type === "Button" && n.props.title === title); },
    async press(title) { const button = f.button(title); assert.ok(button, title); assert.equal(!!button.props.disabled, false); button.props.onPress(); await tick(); } };
  return f;
}

test("password recovery requests and confirms Cognito codes, validates input, and returns to Login without signing in", async () => {
  const f = recovery();
  f.fill("Account email", " "); await f.press("Send reset code"); assert.equal(f.calls.length, 0);
  f.fill("Account email", " hero@example.test "); await f.press("Send reset code");
  assert.deepEqual(f.calls, [["request", "hero@example.test"]]);
  await f.press("Save new password"); assert.equal(f.calls.length, 1);
  f.fill("Reset code", " 123456 "); f.fill("New password", "Fixture-Only-123!");
  await f.press("Save new password");
  assert.deepEqual(f.calls[1], ["confirm", "hero@example.test", "123456", "Fixture-Only-123!"]);
  assert.equal(f.render().props.title, "Password updated");
  assert.equal(nodes(f.render()).some(n => n.type === "Input"), false);
  await f.press("Back to login"); assert.equal(f.backs, 1);
});

test("reset failures remain retryable, hide internal details, and prevent duplicate in-flight requests", async () => {
  let reject, requests = 0;
  const f = recovery({ resetPassword: () => { requests++; return new Promise((_, fail) => { reject = fail; }); } });
  const button = f.button("Send reset code"); button.props.onPress(); button.props.onPress();
  assert.equal(requests, 1); assert.equal(f.button("Please wait…").props.disabled, true);
  reject(Object.assign(new Error("password=private token=secret"), { name: "NetworkError" })); await tick();
  const alert = nodes(f.render()).find(n => n.props.accessibilityRole === "alert");
  assert.match(alert.props.children, /Evrenthia/); assert.doesNotMatch(alert.props.children, /private|secret/);
  assert.equal(f.render().props.title, "Reset your password"); assert.equal(f.button("Send reset code").props.disabled, false);
});

test("expired reset codes and invalid passwords keep the confirmation step available", async () => {
  const f = recovery({ confirmResetPassword: async () => { throw { name: "ExpiredCodeException" }; } });
  await f.press("Send reset code"); f.fill("Reset code", "old-code"); f.fill("New password", "Fixture-Only-123!");
  await f.press("Save new password");
  assert.match(nodes(f.render()).find(n => n.props.accessibilityRole === "alert").props.children, /expired/);
  await f.press("Start again"); assert.ok(f.button("Send reset code"));
  assert.match(authErrorMessage({ name: "InvalidPasswordException" }, "confirmResetPassword"), /uppercase/);
  assert.match(authErrorMessage({ name: "LimitExceededException" }, "resetPassword"), /wait/);
});

test("Cognito password reset delegates to Amplify without establishing a session or changing identity", async () => {
  const calls = [];
  const { cognitoAuth } = load("../src/auth/cognito.ts", {
    "aws-amplify": { Amplify: { configure() {} } }, "../config/environment": { environment: {} },
    "aws-amplify/auth": { resetPassword: async args => calls.push(["request", args]),
      confirmResetPassword: async args => calls.push(["confirm", args]),
      fetchAuthSession: () => assert.fail("Reset must not sign in") },
  });
  await cognitoAuth.resetPassword("hero@example.test");
  await cognitoAuth.confirmResetPassword("hero@example.test", "123456", "Fixture-Only-123!");
  assert.deepEqual(calls, [["request", { username: "hero@example.test" }],
    ["confirm", { username: "hero@example.test", confirmationCode: "123456", newPassword: "Fixture-Only-123!" }]]);
});

test("Premium describes current benefits and auto-renewal, while tab order remains unchanged", () => {
  const premium = read("../app/premium.tsx");
  assert.match(premium, /Access to the Premium cosmetic collection/);
  assert.doesNotMatch(premium, /as released|may be added later/);
  assert.match(premium, /renew automatically.*24 hours.*Payment is charged/);
  const tabs = read("../app/(tabs)/_layout.tsx");
  assert.deepEqual([...tabs.matchAll(/title: "(Home|Tasks|Base|Avatar|Shop)"/g)].map(m => m[1]), ["Home", "Tasks", "Base", "Avatar", "Shop"]);
});

test("production profile preserves app identity and supports EAS-supplied public billing configuration", () => {
  const app = JSON.parse(read("../app.json")).expo;
  const production = JSON.parse(read("../eas.json")).build.production;
  assert.equal(app.name, "Evrenthia");
  assert.equal(app.ios.bundleIdentifier, "com.osegssteam.evrenthia");
  assert.equal(app.ios.infoPlist.ITSAppUsesNonExemptEncryption, false);
  assert.equal(production.environment, "production");
  assert.equal(production.env.EXPO_PUBLIC_BILLING_ENABLED, "true");
  assert.equal(new URL(production.env.EXPO_PUBLIC_API_URL).protocol, "https:");
  assert.equal(production.env.EXPO_PUBLIC_ADS_MODE, "banners");
  assert.equal(production.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, "true");
  assert.equal(production.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED, "true");
  assert.equal(production.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID, "ca-app-pub-9453537141674066/3668257544");
  assert.match(read("../src/billing/provider.native.ts"), /process\.env\.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY/);
});

test("backend requests have a finite timeout so existing error/retry UI can recover", () => {
  const url = JSON.parse(read("../eas.json")).build.production.env.EXPO_PUBLIC_API_URL;
  let config;
  const { api } = load("../src/api/client.ts", {
    axios: { create: value => { config = value; return { defaults: value, interceptors: { request: { use() {} } } }; } },
    "../config/environment": { environment: { apiUrl: url } }, "./errors": {},
    "../ads/banner-client": { bannerClientHeaders: () => ({}) }, "./routes": { apiRoutes: { entitlements: "/entitlements" } },
  });
  assert.equal(api.defaults.baseURL, url);
  assert.equal(config.timeout, 20_000);
});
