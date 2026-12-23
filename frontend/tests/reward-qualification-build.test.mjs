import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveAdMode } from "../src/ads/model.ts";
import { validateTestFlightEnvironment, validateTestFlightNative } from "../scripts/validate-testflight-native.mjs";

const require = createRequire(import.meta.url), eas = require("../eas.json"), variant = "reward-qualification";
const { validateAdBuild } = require("../config/ad-build.js");
const qualificationRewarded = "ca-app-pub-9453537141674066/3668257544";
const device = "a".repeat(32); // Synthetic fixture; never an actual device identifier.
const env = { ...eas.build[variant].env, EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: device,
  EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_fixture_public_key", EAS_BUILD_PROFILE: variant, EAS_BUILD_PLATFORM: "ios" };
const info = { CFBundleIdentifier: "com.osegssteam.evrenthia", GADApplicationIdentifier: env.EXPO_PUBLIC_ADMOB_IOS_APP_ID,
  GADDelayAppMeasurementInit: true, EvrenthiaAdBuildVariant: variant, EvrenthiaAdMode: "qualification",
  EvrenthiaTestFlightOnly: true, EvrenthiaQualificationOnly: true, EvrenthiaLiveAdsEnabled: false,
  EvrenthiaQualificationRewardedUnit: qualificationRewarded, EvrenthiaQualificationTestDeviceId: device };
const delegate = "MobileAds.shared.requestConfiguration.setPublisherFirstPartyIDEnabled(false)\nMobileAds.shared.requestConfiguration.publisherPrivacyPersonalizationState = .disabled\nlet delegate = ReactNativeDelegate()";
const pods = "- Google-Mobile-Ads-SDK (13.6.0):\n- GoogleUserMessagingPlatform (3.1.0)\n- RevenueCat (5.93.0)\n- RNGoogleMobileAds (17.2.0):\n";

test("qualification is an independent iOS store profile; missing real device injection blocks compilation", () => {
  const p = eas.build[variant];
  // The CommonJS validator also ships in demo builds, whose exact-IPA guard rejects full real-unit literals.
  assert.doesNotMatch(readFileSync(new URL("../config/ad-build.js", import.meta.url), "utf8"), /ca-app-pub-9453537141674066\/\d{10}/);
  assert.equal(p.extends, undefined); assert.equal(p.distribution, "store"); assert.equal(p.environment, "production");
  assert.equal(p.developmentClient, false); assert.equal(p.ios.simulator, false); assert.equal(p.ios.buildConfiguration, "Release");
  assert.equal(p.channel, undefined); assert.equal(p.autoSubmit, undefined); assert.equal(eas.submit[variant], undefined);
  assert.equal(p.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS, undefined); // Requires explicit private EAS provisioning later.
  assert.throws(() => validateAdBuild({ ...env, EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: undefined }, variant), /registered test-device/);
  assert.equal(validateAdBuild(env, variant), variant); validateTestFlightEnvironment(env);
  for (const change of [{ EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "disabled" }, { EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: `${device},${device}` },
    { EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: device + "\n" },
    { EXPO_PUBLIC_LIVE_ADS_ENABLED: "true" }, { EXPO_PUBLIC_ADS_MODE: "live" }, { EXPO_PUBLIC_ADS_MODE: "demo" },
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: "ca-app-pub-3940256099942544/1712485313" },
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: qualificationRewarded + "/extra" },
    { EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: eas.build.production.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID },
    { EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID: eas.build.development.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID },
    { EXPO_PUBLIC_API_URL: "https://wrong.invalid" }, { EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "" }]) {
    assert.throws(() => validateAdBuild({ ...env, ...change }, variant));
  }
  assert.throws(() => validateAdBuild(env, "testflight-ads")); assert.throws(() => validateAdBuild(env, "production"));
  assert.equal(resolveAdMode("qualification", "prod", false, true, false, false, false, true), "qualification");
  for (const args of [["qualification", "prod", false, true, true, false, false, true],
    ["qualification", "prod", false, true, false, false, false, false], ["qualification", "dev", true, true, false, false, false, true]]) {
    assert.equal(resolveAdMode(...args), "disabled");
  }
});

test("qualification native config has test-only markers and identical pre-start privacy controls", async t => {
  const before = { ...process.env };Object.assign(process.env, env);
  t.after(() => { for (const k of Object.keys(env)) { if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k]; } });
  const config = require("../app.config.js")({ config: require("../app.json").expo });
  assert.equal(config.name, "Evrenthia Reward Test");assert.equal(config.updates.enabled, false);
  assert.equal(config.ios.bundleIdentifier, "com.osegssteam.evrenthia");
  assert.deepEqual(config.extra.rewardQualification, { rewardedUnit: qualificationRewarded, testDeviceId: device });
  assert.equal(config.extra.releaseAds, undefined);assert.equal(config.ios.infoPlist.NSUserTrackingUsageDescription, undefined);
  const plugin = require("../config/with-demo-ad-privacy.js")(config);
  const generated = await plugin.mods.ios.appDelegate({ ...plugin, modRequest: {}, modResults: { language: "swift", contents: "import Expo\n@main\nclass AppDelegate {\n let delegate = ReactNativeDelegate()\n}" } });
  assert.ok(generated.modResults.contents.indexOf("setPublisherFirstPartyIDEnabled(false)") < generated.modResults.contents.indexOf("let delegate"));
  assert.doesNotMatch(generated.modResults.contents, /requestTrackingAuthorization|advertisingIdentifier|MobileAds\.shared\.start/);
  validateTestFlightNative(info, delegate, pods, { EXUpdatesEnabled: false }, variant);
  for (const change of [{ EvrenthiaQualificationOnly: false }, { EvrenthiaQualificationRewardedUnit: "wrong" },
    { EvrenthiaQualificationTestDeviceId: "disabled" }, { EvrenthiaLiveAdsEnabled: true }, { NSUserTrackingUsageDescription: "Unexpected ATT" }]) {
    assert.throws(() => validateTestFlightNative({ ...info, ...change }, delegate, pods, { EXUpdatesEnabled: false }, variant));
  }
});

test("EAS worker cannot skip qualification validation or accept contaminated native files", t => {
  const root = mkdtempSync(join(tmpdir(), "qualification-native-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "config", "ios/App/Supporting"]) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ["scripts/validate-testflight-native.mjs", "config/ad-build.js", "config/limited-ads.js", "app.config.js", "app.json", "eas.json"]) copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
  symlinkSync(new URL("../node_modules", import.meta.url).pathname, join(root, "node_modules"), "dir");
  const plist = require("@expo/plist").default;
  writeFileSync(join(root, "ios/App/Info.plist"), plist.build(info));writeFileSync(join(root, "ios/App/AppDelegate.swift"), delegate);
  writeFileSync(join(root, "ios/Podfile.lock"), pods);writeFileSync(join(root, "ios/App/Supporting/Expo.plist"), plist.build({ EXUpdatesEnabled: false }));
  const run = changes => spawnSync(process.execPath, [join(root, "scripts/validate-testflight-native.mjs")], { cwd: root,
    env: { ...process.env, ...env, ...changes }, encoding: "utf8" });
  const valid = run({});assert.equal(valid.status, 0, valid.stderr);assert.match(valid.stdout, /^PASS:/);
  const missing = run({ EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "" });assert.equal(missing.status, 1);assert.match(missing.stderr, /ENV_TEST_DEVICES_MISSING/);
  const wrong = run({ EAS_BUILD_PROFILE: "production" });assert.equal(wrong.status, 1);assert.doesNotMatch(wrong.stdout, /SKIP|PASS/);
  writeFileSync(join(root, "ios/App/Info.plist"), plist.build({ ...info, EvrenthiaAdBuildVariant: "testflight-ads" }));
  const contaminated = run({});assert.equal(contaminated.status, 1);assert.match(contaminated.stderr, /NATIVE_VARIANT_INVALID/);
  assert.doesNotMatch(missing.stderr + wrong.stderr + contaminated.stderr, new RegExp(device + "|appl_fixture_public_key"));
});

test("exact qualification IPA guard rejects public/demo selection, live flags, banners, missing device and updates", t => {
  const dir = mkdtempSync(join(tmpdir(), "qualification-ipa-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = new URL("../scripts/check-ios-ad-variant.py", import.meta.url).pathname;
  for (const defect of ["none", "live", "banner", "device", "updates", "att", "missing-js", "native-device"]) {
    const ipa = join(dir, `${defect}.ipa`);
    const make = spawnSync("python3", ["-c", `import json,plistlib,sys,zipfile
p='Payload/Qualification.app/';d=sys.argv[2];unit='ca-app-pub-9453537141674066/3668257544';device='a'*32
info=json.loads(sys.argv[3]);info.update(CFBundleVersion='18',CFBundleShortVersionString='1.2.0')
config={'version':'1.2.0','extra':{'adBuildVariant':'reward-qualification','rewardQualification':{'rewardedUnit':unit,'testDeviceId':device}},'updates':{'enabled':False},'ios':{'bundleIdentifier':'com.osegssteam.evrenthia','infoPlist':{'EvrenthiaLiveAdsEnabled':False,'EvrenthiaAdMode':'qualification'}}}
bundle=unit+' '+device+' qualification https://ifzeath0p5.execute-api.us-east-2.amazonaws.com appl_fixture'
if d=='live':info['EvrenthiaLiveAdsEnabled']=True
if d=='banner':bundle+=' ca-app-pub-9453537141674066/2911463660'
if d=='device':config['extra']['rewardQualification']['testDeviceId']='disabled'
if d=='native-device':info['EvrenthiaQualificationTestDeviceId']='b'*32
if d=='updates':config['updates']['enabled']=True
if d=='att':info['NSUserTrackingUsageDescription']='unapproved'
if d=='missing-js':bundle='empty'
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr(p+'Info.plist',plistlib.dumps(info));z.writestr(p+'Expo.plist',plistlib.dumps({'EXUpdatesEnabled':False}))
 z.writestr(p+'EXConstants.bundle/app.config',json.dumps(config));z.writestr(p+'main.jsbundle',bundle)
`, ipa, defect, JSON.stringify(info)], { encoding: "utf8" });
    assert.equal(make.status, 0, make.stderr);
    const result = spawnSync("python3", [script, ipa, "--variant", variant], { encoding: "utf8" });
    assert.equal(result.status, defect === "none" ? 0 : 1, result.stderr);
    for (const other of ["production", "testflight-ads"]) assert.equal(spawnSync("python3", [script, ipa, "--variant", other], { encoding: "utf8" }).status, 1);
  }
});
