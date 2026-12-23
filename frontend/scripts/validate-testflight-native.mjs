// iOS EAS post-install runs after prebuild and Pods, before compilation/signing.
// Codes only: never print exception messages, configuration, environment values or native files.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { validateAdBuild, adBuildFailureCodes } = require("../config/ad-build");
const { limitedAdsStartup } = require("../config/limited-ads");
class ValidationFailure extends Error {}
function check(valid, code) { if (!valid) throw new ValidationFailure(code); }
function step(code, operation) {
  try { return operation(); }
  catch (error) { if (error instanceof ValidationFailure) throw error; throw new ValidationFailure(code); }
}

// Fixed field names/codes; missing local profile injection is distinct from incorrect values.
const requiredEnvironment = {
  EXPO_PUBLIC_AD_BUILD_VARIANT: "ENV_VARIANT_MISSING", EXPO_PUBLIC_APP_ENV: "ENV_APP_ENV_MISSING",
  EXPO_PUBLIC_API_URL: "ENV_API_MISSING", EXPO_PUBLIC_AWS_REGION: "ENV_REGION_MISSING",
  EXPO_PUBLIC_COGNITO_USER_POOL_ID: "ENV_AUTH_POOL_MISSING", EXPO_PUBLIC_COGNITO_CLIENT_ID: "ENV_AUTH_CLIENT_MISSING",
  EXPO_PUBLIC_BILLING_ENABLED: "ENV_BILLING_MISSING", EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "ENV_REVENUECAT_KEY_MISSING",
  EXPO_PUBLIC_ADS_MODE: "ENV_AD_MODE_MISSING", EXPO_PUBLIC_LIVE_ADS_ENABLED: "ENV_LIVE_FLAG_MISSING",
  EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED: "ENV_DIAGNOSTICS_MISSING", EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: "ENV_TEST_DEVICES_MISSING",
  EXPO_PUBLIC_ADMOB_IOS_APP_ID: "ENV_IOS_APP_ID_MISSING", EXPO_PUBLIC_ADMOB_ANDROID_APP_ID: "ENV_ANDROID_APP_ID_MISSING",
  EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: "ENV_IOS_HOME_UNIT_MISSING", EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID: "ENV_IOS_SHOP_UNIT_MISSING",
  EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: "ENV_IOS_REWARD_UNIT_MISSING",
  EXPO_PUBLIC_ADMOB_ANDROID_HOME_BANNER_UNIT_ID: "ENV_ANDROID_HOME_UNIT_MISSING", EXPO_PUBLIC_ADMOB_ANDROID_SHOP_BANNER_UNIT_ID: "ENV_ANDROID_SHOP_UNIT_MISSING",
  EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID: "ENV_ANDROID_REWARD_UNIT_MISSING", EXPO_NO_DOTENV: "ENV_DOTENV_FLAG_MISSING",
};

export function validateTestFlightEnvironment(env) {
  check(["production", "testflight-ads", "reward-qualification"].includes(env.EAS_BUILD_PROFILE), "ENV_PROFILE_MISMATCH");
  check(Boolean(env.EAS_BUILD_PLATFORM), "ENV_PLATFORM_MISSING");
  check(env.EAS_BUILD_PLATFORM === "ios", "ENV_PLATFORM_INVALID");
  for (const [name, code] of Object.entries(requiredEnvironment)) check(typeof env[name] === "string" && env[name].trim().length > 0, code);
  check(env.EXPO_NO_DOTENV === "1", "ENV_DOTENV_ENABLED");
  check(validateAdBuild(env, env.EAS_BUILD_PROFILE) === env.EAS_BUILD_PROFILE, "ENV_VARIANT_NOT_VALIDATED");
  if (env.EAS_BUILD_PROFILE === "production") {
    check(env.EXPO_PUBLIC_ADS_MODE === "banners" && env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true", "ENV_PUBLIC_BANNERS_INVALID");
    check(env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === require("../eas.json").build.production.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED, "ENV_PUBLIC_REWARDS_ENABLED");
  }
}

export function validateTestFlightNative(info, delegate, pods, expo, variant = "testflight-ads") {
  check(["production", "testflight-ads", "reward-qualification"].includes(variant), "NATIVE_VARIANT_INVALID");
  const qualification = variant === "reward-qualification";
  const production = variant === "production";
  check(["$(PRODUCT_BUNDLE_IDENTIFIER)", "com.osegssteam.evrenthia"].includes(info?.CFBundleIdentifier), "NATIVE_BUNDLE_INVALID");
  check(info.GADApplicationIdentifier === "ca-app-pub-9453537141674066~3106904787", "NATIVE_ADMOB_APP_ID_INVALID");
  check(info.GADDelayAppMeasurementInit === true, "NATIVE_MEASUREMENT_NOT_DELAYED");
  check(info.EvrenthiaAdBuildVariant === variant, "NATIVE_VARIANT_INVALID");
  check(info.EvrenthiaAdMode === (production ? "banners" : qualification ? "qualification" : "demo"), "NATIVE_AD_MODE_INVALID");
  check(info.EvrenthiaLiveAdsEnabled === production, "NATIVE_LIVE_ADS_ENABLED");
  if (production) {
    check(!info.EvrenthiaTestFlightOnly, "NATIVE_TESTFLIGHT_MARKER_UNEXPECTED");
    check(info.EvrenthiaRewardedAdsEnabled === (require("../eas.json").build.production.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "true"), "NATIVE_PUBLIC_REWARDS_ENABLED");
    check(info.EvrenthiaAdTestDevicesDisabled === true, "NATIVE_PUBLIC_TEST_DEVICES_ENABLED");
    check(info.EvrenthiaRemoteBannerPolicyRequired === true, "NATIVE_PUBLIC_BANNER_POLICY_MISSING");
    check(info.EvrenthiaLimitedAdsEnabled === true, "NATIVE_PUBLIC_LTD_MARKER_MISSING");
    check(info.EvrenthiaRecurringEndDatesEnabled === false, "NATIVE_PUBLIC_END_DATES_ENABLED");
    check(info.EvrenthiaHomeBannerUnit === "ca-app-pub-9453537141674066/2911463660"
      && info.EvrenthiaShopBannerUnit === "ca-app-pub-9453537141674066/1079507249", "NATIVE_PUBLIC_UNITS_INVALID");
    check(info.CFBundleShortVersionString === "1.2.2" && info.CFBundleShortVersionString === require("../app.json").expo.version, "NATIVE_PUBLIC_VERSION_INVALID");
  } else check(info.EvrenthiaTestFlightOnly === true, "NATIVE_TESTFLIGHT_MARKER_MISSING");
  if (qualification) {
    const device = info.EvrenthiaQualificationTestDeviceId;
    check(info.EvrenthiaQualificationOnly === true, "NATIVE_QUALIFICATION_MARKER_MISSING");
    check(info.EvrenthiaQualificationRewardedUnit === "ca-app-pub-9453537141674066/3668257544", "NATIVE_QUALIFICATION_UNIT_INVALID");
    check(typeof device === "string" && device.length === 32 && /^[a-f\d]{32}$/i.test(device), "NATIVE_QUALIFICATION_DEVICE_INVALID");
  } else check(!info.EvrenthiaQualificationOnly, "NATIVE_QUALIFICATION_MARKER_UNEXPECTED");
  check(!Object.hasOwn(info, "NSUserTrackingUsageDescription"), "NATIVE_ATT_DESCRIPTION_PRESENT");
  check(expo?.EXUpdatesEnabled === false, "NATIVE_UPDATES_NOT_DISABLED");
  check(typeof delegate === "string", "NATIVE_DELEGATE_INVALID");
  const startup = delegate.indexOf("let delegate = ReactNativeDelegate()");
  check(startup >= 0, "NATIVE_STARTUP_ANCHOR_MISSING");
  if (production) {
    const ltd = delegate.indexOf(limitedAdsStartup(true));
    check(ltd >= 0 && ltd < startup
      && ltd < delegate.indexOf("MobileAds.shared.requestConfiguration")
      && !/limitedAdsKey|limitedAdsBackupKey|gad_has_consent_for_cookies/.test(delegate.replace(limitedAdsStartup(true), "")),
    "NATIVE_PUBLIC_LTD_STARTUP_INVALID");
  } else check(info.EvrenthiaLimitedAdsEnabled !== true, "NATIVE_TEST_LTD_MARKER_UNEXPECTED");
  for (const [call, code] of [["setPublisherFirstPartyIDEnabled(false)", "NATIVE_PUBLISHER_ID_CONTROL_INVALID"],
    ["publisherPrivacyPersonalizationState = .disabled", "NATIVE_PERSONALIZATION_CONTROL_INVALID"]]) {
    check(delegate.indexOf(call) >= 0 && delegate.indexOf(call) < startup, code);
  }
  check(!/requestTrackingAuthorization/.test(delegate), "NATIVE_ATT_REQUEST_PRESENT");
  check(!/advertisingIdentifier/.test(delegate), "NATIVE_IDFA_GETTER_PRESENT");
  check(!/MobileAds\.shared\.start/.test(delegate), "NATIVE_ADS_START_PRESENT");
  check(typeof pods === "string", "NATIVE_POD_LOCK_INVALID");
  for (const [sdk, code] of [["Google-Mobile-Ads-SDK (13.6.0)", "NATIVE_GMA_VERSION_INVALID"],
    ["GoogleUserMessagingPlatform (3.1.0)", "NATIVE_UMP_VERSION_INVALID"], ["RevenueCat (5.93.0)", "NATIVE_REVENUECAT_VERSION_INVALID"],
    ["RNGoogleMobileAds (17.2.0)", "NATIVE_WRAPPER_VERSION_INVALID"]]) {
    check(pods.includes(`- ${sdk}:`) || pods.includes(`- ${sdk}\n`), code);
  }
}

export function validateTestFlightNativeFiles(root, variant = "testflight-ads") {
  const { IOSConfig } = step("NATIVE_PATH_HELPERS_UNAVAILABLE", () => require("@expo/config-plugins"));
  // @expo/plist exposes parse/build on its default export, not named exports.
  const { parse } = step("PLIST_PARSER_UNAVAILABLE", () => require("@expo/plist").default);
  check(typeof parse === "function", "PLIST_PARSER_UNAVAILABLE");
  const info = step("INFO_PLIST_READ_FAILED", () => readFileSync(IOSConfig.Paths.getInfoPlistPath(root), "utf8"));
  const delegate = step("APP_DELEGATE_READ_FAILED", () => readFileSync(IOSConfig.Paths.getAppDelegateFilePath(root), "utf8"));
  const pods = step("POD_LOCK_READ_FAILED", () => readFileSync(join(root, "ios/Podfile.lock"), "utf8"));
  const expo = step("EXPO_PLIST_READ_FAILED", () => readFileSync(IOSConfig.Paths.getExpoPlistPath(root), "utf8"));
  validateTestFlightNative(step("INFO_PLIST_PARSE_FAILED", () => parse(info)), delegate, pods,
    step("EXPO_PLIST_PARSE_FAILED", () => parse(expo)), variant);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    check(Boolean(process.env.EAS_BUILD_PROFILE), "ENV_PROFILE_MISSING");
    if (!["production", "testflight-ads", "reward-qualification"].includes(process.env.EAS_BUILD_PROFILE)) {
      check(!["production", "testflight-ads", "reward-qualification"].includes(process.env.EXPO_PUBLIC_AD_BUILD_VARIANT)
        && !["banners", "demo", "qualification"].includes(process.env.EXPO_PUBLIC_ADS_MODE), "ENV_PROFILE_MISMATCH");
      check(Object.hasOwn(require("../eas.json").build, process.env.EAS_BUILD_PROFILE), "ENV_PROFILE_UNSUPPORTED");
      console.log("SKIP: NOT_TESTFLIGHT_PROFILE. No TestFlight validation performed.");
    } else {
      validateTestFlightEnvironment(process.env);
      const config = step("APP_CONFIG_EVALUATION_FAILED", () => require("../app.config")({ config: require("../app.json").expo }));
      check(config.updates?.enabled === false, "APP_CONFIG_UPDATES_NOT_DISABLED");
      validateTestFlightNativeFiles(root, process.env.EAS_BUILD_PROFILE);
      console.log("PASS: Release candidate source/native configuration. Upload/distribution approval is separate.");
    }
  } catch (error) {
    const code = error instanceof ValidationFailure ? error.message
      : adBuildFailureCodes.has(error?.code) ? error.code : "VALIDATOR_UNEXPECTED_FAILURE";
    console.error(`BLOCKED: ${code}. No environment or native payload logged.`);
    process.exitCode = 1;
  }
}
