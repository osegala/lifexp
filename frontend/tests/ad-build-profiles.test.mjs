import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveAdMode } from "../src/ads/model.ts";
import { uiTheme } from "../src/theme/theme.ts";

const require = createRequire(import.meta.url);
const eas = require("../eas.json"), app = require("../app.json").expo;
const { validateAdBuild, demoBanner, demoRewarded } = require("../config/ad-build.js");
const env = name => ({ ...eas.build[name].env, EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_fixture_public_key" });

test("version 1.2 candidate preserves the transparent wordmark and startup surface without changing the public icon", () => {
  assert.equal(app.version, "1.2.2");
  const splash = app.plugins.find(p => Array.isArray(p) && p[0] === "expo-splash-screen")[1];
  assert.equal(splash.image, "./assets/images/evrenthia-wordmark.png");
  assert.equal(splash.imageWidth, 280); assert.equal(splash.resizeMode, "contain");
  assert.equal(splash.backgroundColor, uiTheme.colors.ivory);
  assert.equal(splash.dark.backgroundColor, uiTheme.colors.ivory);
  const art = readFileSync(new URL("../assets/images/evrenthia-wordmark.png", import.meta.url));
  assert.equal(art.readUInt32BE(16), 1671); assert.equal(art.readUInt32BE(20), 941); assert.equal(art[25], 6);
  assert.equal(app.icon, "./assets/images/icon.png");
  assert.equal(createHash("sha256").update(readFileSync(new URL("../assets/images/icon.png", import.meta.url))).digest("hex"),
    "fb1be43bc44a7642e108846896a39ac91fdd6f5ca57a3db34bdc943dee20392d");
  const root = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
  assert.match(root, /evrenthia-wordmark\.png/); assert.doesNotMatch(root, /setTimeout|preventAutoHideAsync|fetch\(/);
});

function profile(t, name, overrides = {}) {
  const values = { ...env(name), EAS_BUILD_PROFILE: name, EAS_BUILD_PLATFORM: "ios", EAS_BUILD: "false", ...overrides };
  const before = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [k,v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  return require("../app.config.js")({ config: app });
}

test("release profiles are independent store builds with production authentication/billing and explicit ad modes", () => {
  for (const name of ["production", "testflight-ads"]) {
    const p = eas.build[name];
    assert.equal(p.distribution, "store"); assert.equal(p.developmentClient, false); assert.equal(p.environment, "production");
    assert.equal(p.autoIncrement, true); assert.equal(p.extends, undefined); assert.equal(p.channel, undefined);
    assert.equal(p.env.EXPO_NO_DOTENV, "1"); assert.ok(Object.values(p.env).every(value => value.length > 0));
    assert.equal(p.env.EXPO_PUBLIC_AD_BUILD_VARIANT, name); assert.equal(p.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, name === "production" ? "true" : "false");
    assert.equal(p.env.EXPO_PUBLIC_BILLING_ENABLED, "true"); assert.equal(validateAdBuild(env(name), name), name);
    assert.equal(p.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY, undefined); // Same existing EAS production environment key, not a copy in source.
    assert.ok(eas.submit[name]);
  }
  assert.equal(eas.build["testflight-ads"].ios.simulator, false);
  assert.equal(eas.submit.production.ios.ascAppId, "6822845552");
  assert.match(eas.submit["testflight-ads"].ios.ascAppId, /^\d+$/);
});

test("TestFlight native config preserves real app ID/bundle/signing identity, adds a test marker and disables updates", t => {
  const config = profile(t, "testflight-ads"), plugin = config.plugins.find(p => p[0] === "react-native-google-mobile-ads")[1];
  assert.equal(config.ios.bundleIdentifier, app.ios.bundleIdentifier);
  assert.equal(config.android.package, app.android.package);
  assert.equal(plugin.iosAppId, "ca-app-pub-9453537141674066~3106904787"); assert.equal(plugin.delayAppMeasurementInit, true);
  assert.equal(plugin.userTrackingUsageDescription, undefined); // No ATT prompt; iOS controls usable IDFA access.
  assert.equal(config.ios.infoPlist.NSUserTrackingUsageDescription, undefined);
  assert.equal(config.extra.adBuildVariant, "testflight-ads"); assert.equal(config.ios.infoPlist.EvrenthiaAdMode, "demo");
  assert.equal(config.updates.enabled, false); assert.equal(config.name, "Evrenthia Ad Test");
  assert.equal(config.ios.infoPlist.ITSAppUsesNonExemptEncryption, false);
  assert.ok(config.plugins.includes("./config/with-demo-ad-privacy"));
});

test("EAS workers may validate and build a signed TestFlight candidate without upload approval", t => {
  const config = profile(t, "testflight-ads", { EAS_BUILD: "true" });
  assert.equal(config.extra.adBuildVariant, "testflight-ads");
  assert.equal(config.ios.infoPlist.EvrenthiaTestFlightOnly, true);
  assert.equal(require("../package.json").scripts["eas-build-post-install"], "node scripts/validate-testflight-native.mjs");
});

test("public banner candidate preserves signing identity and includes Shop rewards without updates", t => {
  const config = profile(t, "production", { EAS_BUILD: "true" });
  assert.equal(config.extra.adBuildVariant, "production");
  assert.equal(config.updates.enabled, false);
  assert.equal(config.ios.infoPlist.EvrenthiaTestFlightOnly, undefined);
  assert.equal(process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, "true");
  assert.equal(process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED, "true");
});

test("release builds avoid unused OTA dependencies/channels and shared demo markers", t => {
  const pkg = require("../package.json"), lock = require("../package-lock.json");
  assert.equal(pkg.dependencies["expo-updates"], undefined);
  assert.equal(pkg.devDependencies["expo-updates"], undefined);
  assert.equal(lock.packages["node_modules/expo-updates"], undefined);
  assert.equal(app.runtimeVersion, undefined); assert.equal(app.updates?.url, undefined);
  assert.equal(app.ios.infoPlist.EvrenthiaTestFlightOnly, undefined);
  for (const name of ["production", "testflight-ads"]) {
    const p = eas.build[name];
    p.channel = name;
    try { assert.throws(() => profile(t, name), /Release ad profiles must be isolated/); }
    finally { delete p.channel; }
  }
});

test("production native configuration preserves Home/Shop banners and includes Shop rewards", t => {
  const config = profile(t, "production");
  assert.equal(config.name, "Evrenthia"); assert.equal(config.extra.adBuildVariant, "production");
  assert.equal(config.ios.infoPlist.EvrenthiaAdMode, "banners");
  assert.equal(config.ios.infoPlist.EvrenthiaLiveAdsEnabled, true);
  assert.equal(config.ios.infoPlist.EvrenthiaRewardedAdsEnabled, true);
  assert.equal(config.ios.infoPlist.EvrenthiaRecurringEndDatesEnabled, false);
  assert.equal(config.ios.infoPlist.EvrenthiaLimitedAdsEnabled, true);
  assert.deepEqual(config.extra.releaseFeatures, { recurringEndDates: false });
  for (const value of Object.values(eas.build.production.env)) assert.ok(!value.includes("3940256099942544"));
  assert.equal(process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED, "true");
  assert.deepEqual(config.extra.releaseAds, { enabled: true, mode: "banners", rewardedEnabled: true, testDevicesEnabled: false, remoteBannerPolicyRequired: true, limitedAdsRequired: true, ios: {
    home: eas.build.production.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
    shop: eas.build.production.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID,
    rewarded: eas.build.production.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
  } });
});

test("the public build rejects a mismatched reward flag or the full-live prototype", t => {
  profile(t, "production");
  assert.throws(() => require("../app.config.js")({ config: { ...app, version: "1.2.1" } }), /1\.2\.2/);
  assert.throws(() => profile(t, "production", { EXPO_PUBLIC_REWARDED_ADS_ENABLED: "false" }));
  assert.throws(() => profile(t, "production", { EXPO_PUBLIC_ADS_MODE: "live" }));
});

test("demo formats are Google's exact iOS units with no real Android unit or test-device inheritance", () => {
  const v = env("testflight-ads");
  assert.equal(v.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID, demoBanner);
  assert.equal(v.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID, demoBanner);
  assert.equal(v.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID, demoRewarded);
  assert.equal(v.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS, "disabled");
  for (const k of Object.keys(v).filter(k => k.startsWith("EXPO_PUBLIC_ADMOB_ANDROID_") && k.endsWith("_UNIT_ID"))) assert.equal(v[k], "disabled");
});

test("release demo mode requires validated explicit configuration and cannot enable generic test mode or live inventory", () => {
  assert.equal(resolveAdMode("demo", "prod", false, true, false, false, true), "demo");
  for (const args of [["demo", "prod", false, true, false, false, false], ["demo", "dev", false, true, false, false, true],
    ["demo", "prod", true, true, false, false, true], ["demo", "prod", false, false, false, false, true],
    ["demo", "prod", false, true, true, false, true], ["test", "prod", false, true, false, false, true]]) {
    assert.equal(resolveAdMode(...args), "disabled");
  }
});

test("build guards reject profile contamination, real/demo mixing, wrong API/auth and missing/wrong RevenueCat key", () => {
  for (const name of ["production", "testflight-ads"]) {
    const v = env(name);
    for (const change of [
      { EXPO_PUBLIC_AD_BUILD_VARIANT: undefined }, { EXPO_PUBLIC_AD_BUILD_VARIANT: "preview" },
      { EXPO_PUBLIC_API_URL: "https://yjt7uh5r62.execute-api.us-east-2.amazonaws.com" },
      { EXPO_PUBLIC_COGNITO_USER_POOL_ID: "us-east-2_other" }, { EXPO_PUBLIC_BILLING_ENABLED: "false" },
      { EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "" }, { EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "sk_private" },
      { EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "goog_other" },
    ]) assert.throws(() => validateAdBuild({ ...v, ...change }, name), /Advertising build configuration/);
    assert.throws(() => validateAdBuild(v, "development"), /profile.*variant/);
  }
  assert.throws(() => validateAdBuild({ ...env("production"), EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: demoBanner }, "production"));
  for (const override of [{ EXPO_PUBLIC_LIVE_ADS_ENABLED: "true" }, { EXPO_PUBLIC_ADS_MODE: "live" },
    { EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: env("production").EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID },
    { EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "A".repeat(32) }]) {
    assert.throws(() => validateAdBuild({ ...env("testflight-ads"), ...override }, "testflight-ads"), /Advertising build configuration/);
  }
});

test("TestFlight store profile cannot build Android or silently replace Evrenthia's bundle", t => {
  profile(t, "testflight-ads");
  process.env.EAS_BUILD_PLATFORM = "android";
  assert.throws(() => require("../app.config.js")({ config: app }), /iOS only/);
  process.env.EAS_BUILD_PLATFORM = "ios";
  assert.throws(() => require("../app.config.js")({ config: { ...app, ios: { bundleIdentifier: "other.app" } } }), /existing bundle/);
});

test("IPA guard inspects active production units/version/API/billing and keeps the existing demo artifact separate", t => {
  const dir = mkdtempSync(join(tmpdir(), "evrenthia-ad-ipa-")); t.after(() => rmSync(dir, { recursive: true }));
  const script = new URL("../scripts/check-ios-ad-variant.py", import.meta.url).pathname;
  for (const variant of ["production", "testflight-ads"]) {
    const path = join(dir, `${variant}.ipa`);
    const make = spawnSync("python3", ["-c", `import plistlib,zipfile,sys,json
v=sys.argv[2];prefix='Payload/Evrenthia.app/';version='1.2.2' if v=='production' else '1.2.0';build='33' if v=='production' else '15'
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr(prefix+'Info.plist',plistlib.dumps({'CFBundleIdentifier':'com.osegssteam.evrenthia','CFBundleExecutable':'Evrenthia','CFBundleVersion':build,'CFBundleShortVersionString':version,'GADApplicationIdentifier':'ca-app-pub-9453537141674066~3106904787','EvrenthiaAdBuildVariant':v,'EvrenthiaAdMode':'banners' if v=='production' else 'demo','EvrenthiaTestFlightOnly':v=='testflight-ads','GADDelayAppMeasurementInit':True,'EvrenthiaLiveAdsEnabled':v=='production','EvrenthiaRewardedAdsEnabled':False,'EvrenthiaAdTestDevicesDisabled':True,'EvrenthiaRemoteBannerPolicyRequired':v=='production','EvrenthiaLimitedAdsEnabled':v=='production','EvrenthiaRecurringEndDatesEnabled':False,'EvrenthiaHomeBannerUnit':'ca-app-pub-9453537141674066/2911463660','EvrenthiaShopBannerUnit':'ca-app-pub-9453537141674066/1079507249'},fmt=plistlib.FMT_BINARY))
 z.writestr(prefix+'Expo.plist',plistlib.dumps({'EXUpdatesEnabled':False}))
 z.writestr(prefix+'Evrenthia',b'synthetic native fixture gad_has_consent_for_cookies evrenthia.productionLimitedAds.previous.v1')
 units={'home':'ca-app-pub-9453537141674066/2911463660','shop':'ca-app-pub-9453537141674066/1079507249','rewarded':'disabled'}
 z.writestr(prefix+'EXConstants.bundle/app.config',json.dumps({'version':version,'ios':{'bundleIdentifier':'com.osegssteam.evrenthia','infoPlist':{'EvrenthiaLiveAdsEnabled':v=='production','EvrenthiaAdMode':'banners' if v=='production' else 'demo','EvrenthiaRewardedAdsEnabled':False,'EvrenthiaAdTestDevicesDisabled':True,'EvrenthiaLimitedAdsEnabled':v=='production'}},'extra':{'adBuildVariant':v,**({'releaseFeatures':{'recurringEndDates':False},'releaseAds':{'enabled':True,'mode':'banners','rewardedEnabled':False,'testDevicesEnabled':False,'remoteBannerPolicyRequired':True,'limitedAdsRequired':True,'ios':units}} if v=='production' else {})},'updates':{'enabled':False}}))
 # Dormant SDK demo constants are allowed; only the active configuration must be real banners.
 z.writestr(prefix+'main.jsbundle',(' '.join(units.values())+' ' if v=='production' else '')+'ca-app-pub-3940256099942544/2435281174 ca-app-pub-3940256099942544/1712485313 https://ifzeath0p5.execute-api.us-east-2.amazonaws.com appl_fixture bannerAds BANNER_POLICY_UNAVAILABLE RECURRING_END_DATES_UNAVAILABLE X-Evrenthia-Banner-Client banners-v1')`, path, variant]);
    assert.equal(make.status, 0);
    const publicCheck = spawnSync("python3", [script, path], { encoding: "utf8" });
    assert.equal(publicCheck.status, variant === "production" ? 0 : 1);
    if (variant !== "production") assert.match(publicCheck.stderr, /BLOCKED/);
    const variantCheck = spawnSync("python3", [script, path, "--variant", variant], { encoding: "utf8" });
    assert.equal(variantCheck.status, 0);
    if (variant === "testflight-ads") {
      for (const defect of ["native-live", "manifest-live", "release-rewards", "other-real-unit", "old-version", "old-build"]) {
        const corrupted = join(dir, `demo-${defect}.ipa`);
        const result = spawnSync("python3", ["-c", `import sys,zipfile,json,plistlib
defect=sys.argv[3]
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'w') as dest:
 for name in src.namelist():
  data=src.read(name)
  if name.endswith('/Info.plist'):
   info=plistlib.loads(data)
   if defect=='native-live':info['EvrenthiaLiveAdsEnabled']=True
   if defect=='old-version':info['CFBundleShortVersionString']='1.1.0'
   if defect=='old-build':info['CFBundleVersion']='14'
   data=plistlib.dumps(info)
  if name.endswith('/app.config'):
   config=json.loads(data)
   if defect=='manifest-live':config['ios']['infoPlist']['EvrenthiaLiveAdsEnabled']=True
   if defect=='release-rewards':config['extra']['releaseAds']={'enabled':True}
   data=json.dumps(config).encode()
  if name.endswith('/main.jsbundle') and defect=='other-real-unit':data+=b' ca-app-pub-1234567890123456/1234567890'
  dest.writestr(name,data)`, path, corrupted, defect]);
        assert.equal(result.status, 0);
        assert.equal(spawnSync("python3", [script, corrupted, "--variant", "testflight-ads"]).status, 1, defect);
      }
    } else {
      assert.equal(spawnSync("python3", [script, path, "--minimum-build-number", "34"]).status, 1);
      assert.equal(spawnSync("python3", [script, path, "--expected-version", "1.2.1"]).status, 1);
      for (const [version, build, expected] of [["1.2.2", "37", 0], ["1.2.2", "36", 1], ["1.2.1", "37", 1], ["1.2.2", "33", 1]]) {
        const sample = join(dir, "shop.zip");
        const fixture = spawnSync("python3", ["-c", `import sys,zipfile,json,plistlib
unit="ca-app-pub-9453537141674066/3668257544"
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],"w") as dest:
 for name in src.namelist():
  data=src.read(name)
  if name.endswith("/Info.plist"):
   info=plistlib.loads(data)
   info.update(CFBundleShortVersionString=sys.argv[3],CFBundleVersion=sys.argv[4],EvrenthiaRewardedAdsEnabled=True)
   data=plistlib.dumps(info)
  if name.endswith("/app.config"):
   config=json.loads(data)
   config["version"]=sys.argv[3]
   config["ios"]["infoPlist"]["EvrenthiaRewardedAdsEnabled"]=True
   ads=config["extra"]["releaseAds"]
   ads["rewardedEnabled"]=True
   ads["ios"]["rewarded"]=unit
   data=json.dumps(config).encode()
  if name.endswith("/main.jsbundle"):data+=b" "+unit.encode()
  dest.writestr(name,data)`, path, sample, version, build]);
        assert.equal(fixture.status, 0);
        assert.equal(spawnSync("python3", [script, sample, "--expect-shop-rewards", "--expected-version", version]).status, expected);
      }
      for (const defect of ["demo", "missing-js-config", "old-build", "build-32", "version-mismatch", "missing-compatibility", "att", "reward-enabled", "native-live-disabled", "manifest-live-disabled", "other-real-unit", "own-reward-unit", "missing-policy", "missing-policy-code", "end-dates-native", "end-dates-manifest", "missing-end-dates-code", "missing-ltd-native", "missing-ltd-manifest", "missing-ltd-config-marker", "missing-ltd-executable", "missing-ltd-implementation"]) {
        const corrupted = join(dir, `${defect}.ipa`);
        const result = spawnSync("python3", ["-c", `import sys,zipfile,json,plistlib
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'w') as dest:
 for name in src.namelist():
  data=src.read(name)
  if name.endswith('/Info.plist') and sys.argv[3] in ['build-32','version-mismatch']:
   info=plistlib.loads(data)
   if sys.argv[3]=='build-32':info['CFBundleVersion']='32'
   else:info['CFBundleShortVersionString']='1.2.0'
   data=plistlib.dumps(info)
  if name.endswith('/main.jsbundle') and sys.argv[3]=='missing-compatibility':data=data.replace(b'X-Evrenthia-Banner-Client',b'not included')
  if name.endswith('/Evrenthia') and sys.argv[3]=='missing-ltd-executable':continue
  if name.endswith('/Evrenthia') and sys.argv[3]=='missing-ltd-implementation':data=data.replace(b'evrenthia.productionLimitedAds.previous.v1',b'not compiled')
  if name.endswith('/Info.plist') and sys.argv[3]=='missing-ltd-native':
   info=plistlib.loads(data);info.pop('EvrenthiaLimitedAdsEnabled');data=plistlib.dumps(info)
  if name.endswith('/app.config') and sys.argv[3]=='missing-ltd-manifest':
   config=json.loads(data);config['extra']['releaseAds'].pop('limitedAdsRequired');data=json.dumps(config).encode()
  if name.endswith('/app.config') and sys.argv[3]=='missing-ltd-config-marker':
   config=json.loads(data);config['ios']['infoPlist'].pop('EvrenthiaLimitedAdsEnabled');data=json.dumps(config).encode()
  if name.endswith('/app.config') and sys.argv[3]=='demo':
   config=json.loads(data);config['extra']['releaseAds']['ios']['home']='ca-app-pub-3940256099942544/2435281174';data=json.dumps(config).encode()
  if name.endswith('/app.config') and sys.argv[3]=='reward-enabled':
   config=json.loads(data);config['extra']['releaseAds']['rewardedEnabled']=True;data=json.dumps(config).encode()
  if name.endswith('/app.config') and sys.argv[3]=='manifest-live-disabled':
   config=json.loads(data);config['ios']['infoPlist']['EvrenthiaLiveAdsEnabled']=False;data=json.dumps(config).encode()
  if name.endswith('/app.config') and sys.argv[3]=='missing-policy':
   config=json.loads(data);config['extra']['releaseAds'].pop('remoteBannerPolicyRequired');data=json.dumps(config).encode()
  if name.endswith('/Info.plist') and sys.argv[3]=='end-dates-native':
   info=plistlib.loads(data);info['EvrenthiaRecurringEndDatesEnabled']=True;data=plistlib.dumps(info)
  if name.endswith('/app.config') and sys.argv[3]=='end-dates-manifest':
   config=json.loads(data);config['extra']['releaseFeatures']['recurringEndDates']=True;data=json.dumps(config).encode()
  if name.endswith('/main.jsbundle') and sys.argv[3]=='missing-end-dates-code':data=data.replace(b'RECURRING_END_DATES_UNAVAILABLE',b'not included')
  if name.endswith('/main.jsbundle') and sys.argv[3]=='missing-policy-code':data=data.replace(b'BANNER_POLICY_UNAVAILABLE',b'not included')
  if name.endswith('/main.jsbundle') and sys.argv[3]=='missing-js-config':data=b'no configured ad units'
  if name.endswith('/main.jsbundle') and sys.argv[3]=='other-real-unit':data+=b' ca-app-pub-1234567890123456/1234567890'
  if name.endswith('/main.jsbundle') and sys.argv[3]=='own-reward-unit':data+=b' ca-app-pub-9453537141674066/3668257544'
  if name.endswith('/Info.plist') and sys.argv[3] in ['old-build','att','native-live-disabled']:
   info=plistlib.loads(data)
   if sys.argv[3]=='old-build':info['CFBundleVersion']='13'
   elif sys.argv[3]=='att':info['NSUserTrackingUsageDescription']='unapproved tracking'
   else:info['EvrenthiaLiveAdsEnabled']=False
   data=plistlib.dumps(info)
  dest.writestr(name,data)`, path, corrupted, defect]);
        assert.equal(result.status, 0);
        assert.equal(spawnSync("python3", [script, corrupted]).status, 1, defect);
      }
    }
  }
});

test("the retired local QA profile cannot be selected", () => {
  assert.equal(eas.build["privacy-qa"], undefined);
  assert.throws(() => validateAdBuild({ ...env("testflight-ads"), EXPO_PUBLIC_AD_BUILD_VARIANT: "privacy-qa" }), /explicit release variant/);
});

test("optional feedback adds playback only and preserves both release profiles' privacy and ad restrictions", t => {
  for (const name of ["production", "testflight-ads"]) {
    const config = profile(t, name);
    const plugins = config.plugins.filter(p => Array.isArray(p) && p[0] === "expo-audio");
    assert.deepEqual(plugins, [["expo-audio", { microphonePermission: false, recordAudioAndroid: false,
      enableBackgroundRecording: false, enableBackgroundPlayback: false }]]);
    assert.equal(config.ios.infoPlist.NSUserTrackingUsageDescription, undefined);
    assert.equal(config.ios.infoPlist.EvrenthiaLiveAdsEnabled, name === "production");
    assert.equal(config.ios.bundleIdentifier, "com.osegssteam.evrenthia");
    assert.equal(config.updates.enabled, false);
  }
});
