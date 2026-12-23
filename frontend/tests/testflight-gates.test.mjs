import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, mkdirSync, copyFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { validateTestFlightEnvironment, validateTestFlightNative } from "../scripts/validate-testflight-native.mjs";
import { validateUploadApproval } from "../scripts/submit-testflight-ads.mjs";

const info = { CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)", GADApplicationIdentifier: "ca-app-pub-9453537141674066~3106904787",
  GADDelayAppMeasurementInit: true, EvrenthiaAdBuildVariant: "testflight-ads", EvrenthiaAdMode: "demo", EvrenthiaTestFlightOnly: true, EvrenthiaLiveAdsEnabled: false };
const delegate = `MobileAds.shared.requestConfiguration.setPublisherFirstPartyIDEnabled(false)
MobileAds.shared.requestConfiguration.publisherPrivacyPersonalizationState = .disabled
let delegate = ReactNativeDelegate()`;
const pods = "- Google-Mobile-Ads-SDK (13.6.0):\n- GoogleUserMessagingPlatform (3.1.0)\n- RevenueCat (5.93.0)\n- RNGoogleMobileAds (17.2.0):\n";
const require = createRequire(import.meta.url);
const { limitedAdsStartup } = require("../config/limited-ads.js");
const profileEnv = { ...require("../eas.json").build["testflight-ads"].env,
  EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_fixture_public_key", EAS_BUILD_PROFILE: "testflight-ads", EAS_BUILD_PLATFORM: "ios" };

test("missing injected profile variables and incorrect values have distinct fixed codes", () => {
  validateTestFlightEnvironment(profileEnv);
  assert.throws(() => validateTestFlightEnvironment({ EAS_BUILD_PROFILE: "testflight-ads", EAS_BUILD_PLATFORM: "ios" }), /ENV_VARIANT_MISSING/);
  for (const [key, code] of [["EAS_BUILD_PLATFORM", "ENV_PLATFORM_MISSING"], ["EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "ENV_REVENUECAT_KEY_MISSING"],
    ["EXPO_PUBLIC_COGNITO_CLIENT_ID", "ENV_AUTH_CLIENT_MISSING"], ["EXPO_PUBLIC_ADS_MODE", "ENV_AD_MODE_MISSING"], ["EXPO_NO_DOTENV", "ENV_DOTENV_FLAG_MISSING"]]) {
    assert.throws(() => validateTestFlightEnvironment({ ...profileEnv, [key]: undefined }), new RegExp(code));
  }
  for (const [key, code] of [["EXPO_PUBLIC_API_URL", "AD_API_INVALID"], ["EXPO_PUBLIC_COGNITO_USER_POOL_ID", "AD_AUTH_POOL_INVALID"],
    ["EXPO_PUBLIC_COGNITO_CLIENT_ID", "AD_AUTH_CLIENT_INVALID"], ["EXPO_PUBLIC_REVENUECAT_IOS_API_KEY", "AD_REVENUECAT_KEY_INVALID"],
    ["EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID", "AD_IOS_HOME_BANNER_INVALID"], ["EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID", "AD_ANDROID_REWARDED_INVALID"]]) {
    assert.throws(() => validateTestFlightEnvironment({ ...profileEnv, [key]: "private-value-canary" }), error => error.code === code);
  }
});

test("each native privacy/identity/version check reports its own fixed code", () => {
  for (const [key, value, code] of [["CFBundleIdentifier", "wrong", "NATIVE_BUNDLE_INVALID"], ["GADApplicationIdentifier", "wrong", "NATIVE_ADMOB_APP_ID_INVALID"],
    ["GADDelayAppMeasurementInit", false, "NATIVE_MEASUREMENT_NOT_DELAYED"], ["EvrenthiaAdBuildVariant", "wrong", "NATIVE_VARIANT_INVALID"],
    ["EvrenthiaAdMode", "live", "NATIVE_AD_MODE_INVALID"], ["EvrenthiaLiveAdsEnabled", true, "NATIVE_LIVE_ADS_ENABLED"],
    ["EvrenthiaLiveAdsEnabled", undefined, "NATIVE_LIVE_ADS_ENABLED"], ["EvrenthiaTestFlightOnly", false, "NATIVE_TESTFLIGHT_MARKER_MISSING"],
    ["NSUserTrackingUsageDescription", "", "NATIVE_ATT_DESCRIPTION_PRESENT"]]) {
    assert.throws(() => validateTestFlightNative({ ...info, [key]: value }, delegate, pods, { EXUpdatesEnabled: false }), new RegExp(code));
  }
  for (const [source, code] of [[delegate.replace("let delegate = ReactNativeDelegate()", "otherStartup()"), "NATIVE_STARTUP_ANCHOR_MISSING"],
    [delegate.replace("setPublisherFirstPartyIDEnabled(false)", "missingControl()"), "NATIVE_PUBLISHER_ID_CONTROL_INVALID"],
    [delegate.replace("publisherPrivacyPersonalizationState = .disabled", "missingControl()"), "NATIVE_PERSONALIZATION_CONTROL_INVALID"],
    [`${delegate}\nrequestTrackingAuthorization()`, "NATIVE_ATT_REQUEST_PRESENT"], [`${delegate}\nadvertisingIdentifier`, "NATIVE_IDFA_GETTER_PRESENT"],
    [`${delegate}\nMobileAds.shared.start()`, "NATIVE_ADS_START_PRESENT"]]) {
    assert.throws(() => validateTestFlightNative(info, source, pods, { EXUpdatesEnabled: false }), new RegExp(code));
  }
  for (const [version, code] of [["13.6.0", "NATIVE_GMA_VERSION_INVALID"], ["3.1.0", "NATIVE_UMP_VERSION_INVALID"],
    ["5.93.0", "NATIVE_REVENUECAT_VERSION_INVALID"], ["17.2.0", "NATIVE_WRAPPER_VERSION_INVALID"]]) {
    assert.throws(() => validateTestFlightNative(info, delegate, pods.replace(version, "999.0.0"), { EXUpdatesEnabled: false }), new RegExp(code));
  }
  assert.throws(() => validateTestFlightNative(info, delegate, pods, { EXUpdatesEnabled: true }), /NATIVE_UPDATES_NOT_DISABLED/);
});

function candidateFixture(t, variant = "testflight-ads", native = info) {
  const root = mkdtempSync(join(tmpdir(), "evrenthia-native-cli-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "config", "ios/App/Supporting"]) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ["scripts/validate-testflight-native.mjs", "config/ad-build.js", "config/limited-ads.js", "app.config.js", "app.json", "eas.json"]) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
  }
  symlinkSync(new URL("../node_modules", import.meta.url).pathname, join(root, "node_modules"), "dir");
  const plist = require("@expo/plist").default;
  writeFileSync(join(root, "ios/App/Info.plist"), plist.build(native));
  writeFileSync(join(root, "ios/App/AppDelegate.swift"), (variant === "production" ? limitedAdsStartup(true) + "\n" : "") + delegate);
  writeFileSync(join(root, "ios/App/Supporting/Expo.plist"), plist.build({ EXUpdatesEnabled: false }));
  writeFileSync(join(root, "ios/Podfile.lock"), pods);
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("EXPO_PUBLIC_") && !key.startsWith("EAS_BUILD_") && key !== "APP_ENV"));
  return { root, run: (changes = {}, script = join(root, "scripts/validate-testflight-native.mjs")) => spawnSync(process.execPath, [script], {
    cwd: root, env: { ...base, ...profileEnv, ...require("../eas.json").build[variant].env, EAS_BUILD_PROFILE: variant, ...changes }, encoding: "utf8",
  }) };
}

test("production worker validates banners without test-device registration and rejects reward mismatches or profile contamination", t => {
  const native = { ...info, CFBundleShortVersionString: "1.2.2", EvrenthiaAdBuildVariant: "production", EvrenthiaAdMode: "banners",
    EvrenthiaTestFlightOnly: false, EvrenthiaLiveAdsEnabled: true, EvrenthiaRewardedAdsEnabled: true, EvrenthiaAdTestDevicesDisabled: true, EvrenthiaRemoteBannerPolicyRequired: true, EvrenthiaRecurringEndDatesEnabled: false, EvrenthiaLimitedAdsEnabled: true,
    EvrenthiaHomeBannerUnit: "ca-app-pub-9453537141674066/2911463660", EvrenthiaShopBannerUnit: "ca-app-pub-9453537141674066/1079507249" };
  const f = candidateFixture(t, "production", native), valid = f.run();
  assert.equal(valid.status, 0, valid.stderr); assert.match(valid.stdout, /^PASS:/);
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build({ ...native, CFBundleShortVersionString: "1.2.0" }));
  assert.match(f.run().stderr, /NATIVE_PUBLIC_VERSION_INVALID/);
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build(native));
  for (const [changes, code] of [
    [{ EXPO_PUBLIC_REWARDED_ADS_ENABLED: "invalid" }, "AD_REWARD_FLAG_INVALID"],
    [{ EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "a".repeat(32) }, "AD_TEST_DEVICES_INVALID"],
    [{ EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: "ca-app-pub-3940256099942544/2435281174" }, "AD_IOS_HOME_BANNER_INVALID"],
    [{ EAS_BUILD_PROFILE: "development" }, "ENV_PROFILE_MISMATCH"],
  ]) {
    const result = f.run(changes); assert.equal(result.status, 1); assert.match(result.stderr, new RegExp(code));
    assert.doesNotMatch(result.stdout + result.stderr, /PASS|SKIP|appl_|ca-app-pub-/);
  }
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build({ ...native, EvrenthiaRewardedAdsEnabled: false }));
  const unsafe = f.run(); assert.equal(unsafe.status, 1); assert.match(unsafe.stderr, /NATIVE_PUBLIC_REWARDS_ENABLED/);
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build({ ...native, EvrenthiaRecurringEndDatesEnabled: true }));
  assert.match(f.run().stderr, /NATIVE_PUBLIC_END_DATES_ENABLED/);
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build({ ...native, EvrenthiaLimitedAdsEnabled: false }));
  assert.match(f.run().stderr, /NATIVE_PUBLIC_LTD_MARKER_MISSING/);
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build(native));
  for (const source of [delegate, limitedAdsStartup(true).replace("set(0,", "set(1,") + "\n" + delegate,
    delegate + "\n" + limitedAdsStartup(true), limitedAdsStartup(true) + "\n" + delegate + '\npublisherDefaults.set(1, forKey: limitedAdsKey)']) {
    writeFileSync(join(f.root, "ios/App/AppDelegate.swift"), source);
    assert.match(f.run().stderr, /NATIVE_PUBLIC_LTD_STARTUP_INVALID/);
  }
});

test("real validator CLI reads and parses generated native files with the installed plist default export", t => {
  const f = candidateFixture(t), result = f.run();
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /^PASS:/); assert.equal(result.stderr, "");
  const alias = join(f.root, "validator-link.mjs");
  symlinkSync(join(f.root, "scripts/validate-testflight-native.mjs"), alias);
  assert.match(f.run({}, alias).stdout, /^PASS:/);
  // This used to throw TypeError before any native validation; the pure-object tests missed it.
  writeFileSync(join(f.root, "ios/App/Info.plist"), require("@expo/plist").default.build({ ...info, EvrenthiaAdMode: "live" }));
  const invalid = f.run(); assert.equal(invalid.status, 1); assert.match(invalid.stderr, /NATIVE_AD_MODE_INVALID/); assert.doesNotMatch(invalid.stdout, /PASS/);
  const invalidAlias = f.run({}, alias); assert.equal(invalidAlias.status, 1); assert.match(invalidAlias.stderr, /NATIVE_AD_MODE_INVALID/);
});

test("CLI missing native files and malformed plists fail closed with safe file-specific codes", t => {
  const f = candidateFixture(t);
  for (const [path, code, malformed] of [["ios/App/Info.plist", "INFO_PLIST_READ_FAILED"], ["ios/App/AppDelegate.swift", "APP_DELEGATE_READ_FAILED"],
    ["ios/Podfile.lock", "POD_LOCK_READ_FAILED"], ["ios/App/Supporting/Expo.plist", "EXPO_PLIST_READ_FAILED"],
    ["ios/App/Info.plist", "INFO_PLIST_PARSE_FAILED", true], ["ios/App/Supporting/Expo.plist", "EXPO_PLIST_PARSE_FAILED", true]]) {
    const full = join(f.root, path), contents = readFileSync(full);
    if (malformed) writeFileSync(full, "private-native-canary: not an XML plist"); else rmSync(full);
    const result = f.run(); assert.equal(result.status, 1); assert.match(result.stderr, new RegExp(code));
    assert.doesNotMatch(result.stdout + result.stderr, /PASS|private-native-canary|TypeError|Error:| at /);
    writeFileSync(full, contents);
  }
});

test("CLI never echoes credentials/configuration and cannot silently skip a demo validation", t => {
  const f = candidateFixture(t);
  for (const [changes, code] of [[{ EAS_BUILD_PROFILE: "" }, "ENV_PROFILE_MISSING"],
    [{ EXPO_PUBLIC_AD_BUILD_VARIANT: "" }, "ENV_VARIANT_MISSING"], [{ EAS_BUILD_PLATFORM: "android" }, "ENV_PLATFORM_INVALID"],
    [{ EAS_BUILD_PROFILE: "production" }, "AD_PROFILE_MISMATCH"],
    [{ EXPO_PUBLIC_COGNITO_CLIENT_ID: "private-auth-canary" }, "AD_AUTH_CLIENT_INVALID"],
    [{ EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "private-key-canary" }, "AD_REVENUECAT_KEY_INVALID"]]) {
    const result = f.run(changes); assert.equal(result.status, 1); assert.match(result.stderr, new RegExp(code));
    assert.doesNotMatch(result.stdout + result.stderr, /PASS|SKIP|private-auth-canary|private-key-canary|appl_|ca-app-pub-|us-east-2/);
  }
  const unrelated = f.run({ EAS_BUILD_PROFILE: "development", EXPO_PUBLIC_AD_BUILD_VARIANT: "", EXPO_PUBLIC_ADS_MODE: "test" });
  assert.equal(unrelated.status, 0); assert.match(unrelated.stdout, /^SKIP: NOT_TESTFLIGHT_PROFILE/); assert.doesNotMatch(unrelated.stdout, /PASS/);
});
test("candidate gate accepts validated native configuration without any distribution approval", () => {
  validateTestFlightNative(info, delegate, pods, { EXUpdatesEnabled: false });
  for (const change of [{ NSUserTrackingUsageDescription: "Unexpected ATT" }, { NSUserTrackingUsageDescription: "" }, { EvrenthiaAdMode: "live" },
    { EvrenthiaTestFlightOnly: false }, { GADDelayAppMeasurementInit: false }, { EvrenthiaLiveAdsEnabled: true }]) {
    assert.throws(() => validateTestFlightNative({ ...info, ...change }, delegate, pods, { EXUpdatesEnabled: false }));
  }
  assert.throws(() => validateTestFlightNative(info, `let delegate = ReactNativeDelegate()\n${delegate}`, pods, { EXUpdatesEnabled: false }));
  assert.throws(() => validateTestFlightNative(info, `${delegate}\nrequestTrackingAuthorization()`, pods, { EXUpdatesEnabled: false }));
  assert.throws(() => validateTestFlightNative(info, delegate, pods.replace("13.6.0", "13.7.0"), { EXUpdatesEnabled: false }));
  assert.throws(() => validateTestFlightNative(info, delegate, pods, { EXUpdatesEnabled: true }));
});

const approval = { artifactSha256: "a".repeat(64), privacyReviewApproved: true, trackingReviewApproved: true,
  appPrivacyDeclarationsApproved: true, privacyPolicyApproved: true, automaticDistributionDisabled: true, explicitUploadApproved: true };
const ascAppId = require("../eas.json").submit["testflight-ads"].ios.ascAppId;
function automaticApproval(digest = approval.artifactSha256, now = Date.now()) {
  return { ...approval, artifactSha256: digest, automaticDistributionDisabled: false,
    ownerOnlyAutomaticDistributionApproved: true, understandsAutomaticDistribution: true,
    approvedGroupId: "private-group-fixture", approvedOwnerAccountId: "private-owner-fixture",
    distributionSnapshot: { source: "APP_STORE_CONNECT", verified: true, recipientInventoryComplete: true,
      artifactSha256: digest, ascAppId, verifiedAt: new Date(now).toISOString(),
      internalGroups: [{ id: "private-group-fixture", type: "INTERNAL", automaticDistributionEnabled: true,
        memberAccountIds: ["private-owner-fixture"] }],
      externalGroupIds: [], externalTesterAccountIds: [], otherRecipientAccountIds: [], publicLinksEnabled: false } };
}
test("upload gate denies missing approvals and changed IPA; candidate validation is not upload approval", () => {
  validateUploadApproval(approval, approval.artifactSha256);
  assert.throws(() => validateUploadApproval({}, approval.artifactSha256));
  assert.throws(() => validateUploadApproval(approval, "b".repeat(64)));
  for (const key of Object.keys(approval).filter(k => k !== "artifactSha256")) {
    for (const value of [false, undefined, "true"]) assert.throws(() => validateUploadApproval({ ...approval, [key]: value }, approval.artifactSha256));
  }
});

test("owner-only automatic distribution requires a fresh exact-artifact, exact-app and exact-member attestation", () => {
  const now = Date.UTC(2026, 10, 23, 19), context = { now, ascAppId };
  validateUploadApproval(automaticApproval(undefined, now), approval.artifactSha256, context);
  validateUploadApproval(automaticApproval(undefined, now - 30 * 60_000), approval.artifactSha256, context);
  assert.throws(() => validateUploadApproval(automaticApproval(undefined, now), "b".repeat(64), context));
  assert.throws(() => validateUploadApproval(automaticApproval(undefined, now), approval.artifactSha256));
  assert.throws(() => validateUploadApproval({ ...approval, ownerOnlyAutomaticDistributionApproved: true }, approval.artifactSha256));
  assert.throws(() => validateUploadApproval({ ...automaticApproval(undefined, now), automaticDistributionDisabled: true,
    ownerOnlyAutomaticDistributionApproved: false }, approval.artifactSha256, context));
  for (const change of [
    r => { delete r.automaticDistributionDisabled; }, r => { r.automaticDistributionDisabled = "false"; },
    r => { delete r.ownerOnlyAutomaticDistributionApproved; }, r => { r.ownerOnlyAutomaticDistributionApproved = "true"; },
    r => { r.understandsAutomaticDistribution = false; }, r => { r.approvedGroupId = ""; },
    r => { r.approvedOwnerAccountId = "different-owner"; }, r => { delete r.distributionSnapshot; },
    r => { r.distributionSnapshot.verified = false; }, r => { r.distributionSnapshot.source = "ASSUMED"; },
    r => { r.distributionSnapshot.recipientInventoryComplete = false; },
    r => { r.distributionSnapshot.artifactSha256 = "b".repeat(64); }, r => { r.distributionSnapshot.ascAppId = "123"; },
    r => { r.distributionSnapshot.verifiedAt = new Date(now - 30 * 60_000 - 1).toISOString(); },
    r => { r.distributionSnapshot.verifiedAt = new Date(now + 1).toISOString(); },
    r => { r.distributionSnapshot.verifiedAt = "not-a-date"; }, r => { r.distributionSnapshot.verifiedAt = "2026-11-23"; },
    r => { r.distributionSnapshot.internalGroups = []; },
    r => { r.distributionSnapshot.internalGroups.push(structuredClone(r.distributionSnapshot.internalGroups[0])); },
    r => { r.distributionSnapshot.internalGroups[0].id = "different-group"; },
    r => { r.distributionSnapshot.internalGroups[0].type = "EXTERNAL"; },
    r => { r.distributionSnapshot.internalGroups[0].automaticDistributionEnabled = false; },
    r => { r.distributionSnapshot.internalGroups[0].memberAccountIds.push("additional-tester"); },
    r => { r.distributionSnapshot.internalGroups[0].memberAccountIds = []; },
    r => { r.distributionSnapshot.externalGroupIds = ["external-group"]; },
    r => { r.distributionSnapshot.externalTesterAccountIds = ["external-tester"]; },
    r => { r.distributionSnapshot.otherRecipientAccountIds = ["other-recipient"]; },
    r => { delete r.distributionSnapshot.externalTesterAccountIds; },
    r => { r.distributionSnapshot.publicLinksEnabled = true; },
  ]) {
    const record = automaticApproval(undefined, now); change(record);
    assert.throws(() => validateUploadApproval(record, approval.artifactSha256, context));
  }
  for (const field of ["privacyReviewApproved", "trackingReviewApproved", "appPrivacyDeclarationsApproved", "privacyPolicyApproved", "explicitUploadApproved"]) {
    for (const value of [false, undefined, "true"]) {
      assert.throws(() => validateUploadApproval({ ...automaticApproval(undefined, now), [field]: value }, approval.artifactSha256, context));
    }
  }
});

test("submission CLI cannot invoke EAS without artifact-specific approval", t => {
  const dir = mkdtempSync(join(tmpdir(), "evrenthia-submit-gate-")); t.after(() => rmSync(dir, { recursive: true }));
  const marker = join(dir, "unexpected-upload");
  writeFileSync(join(dir, "eas"), `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(process.env.EVRENTHIA_TEST_UPLOAD_MARKER, 'unexpected');\n`, { mode: 0o700 });
  const ipa = join(dir, "candidate.ipa"), review = join(dir, "review.json");
  writeFileSync(ipa, "not uploaded");
  writeFileSync(review, JSON.stringify({ ...approval, artifactSha256: createHash("sha256").update("not uploaded").digest("hex"), explicitUploadApproved: false }));
  const result = spawnSync(process.execPath, [new URL("../scripts/submit-testflight-ads.mjs", import.meta.url).pathname, ipa, review], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, EVRENTHIA_TEST_UPLOAD_MARKER: marker }, encoding: "utf8",
  });
  assert.equal(result.status, 1); assert.match(result.stderr, /BLOCKED/); assert.equal(existsSync(marker), false);
});

test("both approval paths retain exact IPA inspection and upload-only flags; incorrect variants cannot invoke EAS", t => {
  const dir = mkdtempSync(join(tmpdir(), "evrenthia-submit-mock-")); t.after(() => rmSync(dir, { recursive: true }));
  const ipa = join(dir, "demo.ipa"), review = join(dir, "review.json"), marker = join(dir, "mock-eas-args.json");
  const fixture = spawnSync("python3", ["-c", `import plistlib,zipfile,json,sys
p='Payload/Demo.app/'
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr(p+'Info.plist',plistlib.dumps({'CFBundleIdentifier':'com.osegssteam.evrenthia','CFBundleVersion':'15','CFBundleShortVersionString':'1.2.0','GADApplicationIdentifier':'ca-app-pub-9453537141674066~3106904787','EvrenthiaAdBuildVariant':'testflight-ads','EvrenthiaAdMode':'demo','EvrenthiaTestFlightOnly':True,'EvrenthiaLiveAdsEnabled':False,'GADDelayAppMeasurementInit':True}))
 z.writestr(p+'Expo.plist',plistlib.dumps({'EXUpdatesEnabled':False}))
 z.writestr(p+'EXConstants.bundle/app.config',json.dumps({'version':'1.2.0','ios':{'bundleIdentifier':'com.osegssteam.evrenthia','infoPlist':{'EvrenthiaLiveAdsEnabled':False}},'extra':{'adBuildVariant':'testflight-ads'},'updates':{'enabled':False}}))
 z.writestr(p+'main.jsbundle','ca-app-pub-3940256099942544/2435281174 ca-app-pub-3940256099942544/1712485313 https://ifzeath0p5.execute-api.us-east-2.amazonaws.com appl_fixture')`, ipa]);
  assert.equal(fixture.status, 0);
  writeFileSync(join(dir, "eas"), `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(process.env.EVRENTHIA_TEST_UPLOAD_MARKER, JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o700 });
  const run = () => spawnSync(process.execPath, [new URL("../scripts/submit-testflight-ads.mjs", import.meta.url).pathname, ipa, review], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, EVRENTHIA_TEST_UPLOAD_MARKER: marker }, encoding: "utf8",
  });
  const digest = () => createHash("sha256").update(readFileSync(ipa)).digest("hex");
  for (const record of [{ ...approval, artifactSha256: digest() }, automaticApproval(digest())]) {
    writeFileSync(review, JSON.stringify(record));
    const result = run(); assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), ["submit", "--platform", "ios", "--profile", "testflight-ads", "--path", ipa, "--non-interactive", "--no-auto-testflight-setup"]);
    rmSync(marker);
  }
  const wrongVariant = spawnSync("python3", ["-c", `import sys,zipfile,plistlib
p='Payload/Demo.app/Info.plist'
with zipfile.ZipFile(sys.argv[1]) as z: entries={n:z.read(n) for n in z.namelist()}
info=plistlib.loads(entries[p]);info['EvrenthiaAdBuildVariant']='production';entries[p]=plistlib.dumps(info)
with zipfile.ZipFile(sys.argv[1],'w') as z:
 for n,data in entries.items():z.writestr(n,data)`, ipa]);
  assert.equal(wrongVariant.status, 0);
  for (const record of [{ ...approval, artifactSha256: digest() }, automaticApproval(digest())]) {
    writeFileSync(review, JSON.stringify(record));
    const result = run(); assert.equal(result.status, 1); assert.match(result.stderr, /BLOCKED/); assert.equal(existsSync(marker), false);
  }
});
