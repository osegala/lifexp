import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
const plugin = require("../config/with-demo-ad-privacy.js");
const { limitedAdsStartup } = require("../config/limited-ads.js");
const original = `internal import Expo
import React
@main
class AppDelegate: ExpoAppDelegate {
  public override func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    let delegate = ReactNativeDelegate()
    factory.startReactNative(withModuleName: "main", in: window, launchOptions: launchOptions)
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;
async function transform(variant, contents = original, language = "swift") {
  const config = plugin({ extra: { adBuildVariant: variant } });
  const result = await config.mods.ios.appDelegate({ ...config, modRequest: {}, modResults: { contents, language } });
  return result.modResults.contents;
}

test("demo native privacy config runs before React startup, does not initialize ads or request ATT, and is idempotent", async () => {
  const source = await transform("testflight-ads");
  assert.match(source, /^import GoogleMobileAds$/m);
  for (const call of ["setPublisherFirstPartyIDEnabled(false)", "publisherPrivacyPersonalizationState = .disabled"]) {
    assert.ok(source.indexOf(call) < source.indexOf("let delegate = ReactNativeDelegate()"));
  }
  assert.doesNotMatch(source, /requestTrackingAuthorization|MobileAds\.shared\.start|advertisingIdentifier|tagForUnderAge|tagForChild/);
  assert.equal(await transform("testflight-ads", source), source);
});

test("production preserves the same pre-start privacy controls and variant transitions stay idempotent", async () => {
  const source = await transform("production");
  assert.notEqual(source, await transform("testflight-ads"));
  assert.equal(await transform("production", source), source);
  assert.equal(await transform("production", await transform("testflight-ads")), source);
  assert.equal(await transform("testflight-ads", source), await transform("testflight-ads"));
  assert.ok(source.includes(limitedAdsStartup(true)));
  assert.ok(source.indexOf("publisherDefaults.set(0, forKey: limitedAdsKey)") < source.indexOf("MobileAds.shared"));
  assert.ok((await transform("testflight-ads")).includes(limitedAdsStartup(false)));
  assert.ok(source.indexOf("setPublisherFirstPartyIDEnabled(false)") < source.indexOf("let delegate = ReactNativeDelegate()"));
  assert.ok(source.indexOf("publisherPrivacyPersonalizationState = .disabled") < source.indexOf("let delegate = ReactNativeDelegate()"));
  assert.equal(await transform("development", source), original);
});

test("native LTD preference is enforced on repeat startup and restores only owned values for demo/qualification", { skip: process.platform !== "darwin" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "evrenthia-ltd-foundation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const native = production => limitedAdsStartup(production).replace("UserDefaults.standard", "defaults");
  // Foundation bridging and the real generated Swift policy, with no disk/player preferences.
  const path = join(dir, "main.swift");
  writeFileSync(path, `import Foundation
final class MemoryDefaults: UserDefaults {
  var values: [String: Any] = [:]
  override func object(forKey key: String) -> Any? { values[key] }
  override func dictionary(forKey key: String) -> [String: Any]? { values[key] as? [String: Any] }
  override func set(_ value: Any?, forKey key: String) { values[key] = value }
  override func removeObject(forKey key: String) { values.removeValue(forKey: key) }
}
func production(_ defaults: MemoryDefaults) {
${native(true)}
}
func otherVariant(_ defaults: MemoryDefaults) {
${native(false)}
}
let key = "gad_has_consent_for_cookies"
for prior in [nil, 0, 1] as [Int?] {
  let defaults = MemoryDefaults()
  defaults.set(prior, forKey: key)
  defaults.set("0000000000", forKey: "IABTCF_PurposeConsents")
  production(defaults)
  assert((defaults.object(forKey: key) as? NSNumber) == NSNumber(value: 0))
  // Consent/options and unrelated runtime configuration must not reset the publisher restriction.
  defaults.set("1111111111", forKey: "IABTCF_PurposeConsents")
  defaults.set(true, forKey: "syntheticRequestConfiguration")
  assert((defaults.object(forKey: key) as? NSNumber) == NSNumber(value: 0))
  production(defaults)
  otherVariant(defaults)
  assert((defaults.object(forKey: key) as? Int) == prior)
  assert(defaults.object(forKey: "IABTCF_PurposeConsents") as? String == "1111111111")
  otherVariant(defaults)
  assert((defaults.object(forKey: key) as? Int) == prior)
}
let unowned = MemoryDefaults()
unowned.set(0, forKey: key)
otherVariant(unowned)
assert((unowned.object(forKey: key) as? Int) == 0)
let changed = MemoryDefaults()
production(changed)
changed.set(1, forKey: key)
otherVariant(changed)
assert((changed.object(forKey: key) as? Int) == 1)
print("PASS: native Limited Ads preference lifecycle")
`);
  const result = spawnSync("swift", ["-module-cache-path", join(dir, "cache"), path], { encoding: "utf8", timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PASS: native Limited Ads preference lifecycle/);
});

test("demo generation fails closed when its reviewed Swift startup anchor is unavailable", async () => {
  await assert.rejects(transform("testflight-ads", original, "objc"), /reviewed Swift/);
  await assert.rejects(transform("testflight-ads", original.replace("let delegate = ReactNativeDelegate()", "otherStartup()")), /Failed to match/);
});

test("installed wrapper consent/request updates do not write the native publisher LTD preference", () => {
  for (const file of ["RNGoogleMobileAdsModule.mm", "RNGoogleMobileAdsConsentModule.mm"]) {
    const source = readFileSync(new URL(`../node_modules/react-native-google-mobile-ads/ios/RNGoogleMobileAds/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /gad_has_consent_for_cookies|limitedAdsBackupKey/);
  }
  const source = readFileSync(new URL("../src/ads/native.native.tsx", import.meta.url), "utf8");
  assert.match(source, /requestNonPersonalizedAdsOnly: true/);
  assert.doesNotMatch(source, /gad_has_consent_for_cookies|limitedAdsBackupKey|UserDefaults/);
});
