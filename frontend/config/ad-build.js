// Shared build/runtime validation. Inputs are explicit build variables, never account or transaction state.
const demoBanner = "ca-app-pub-3940256099942544/2435281174";
const demoRewarded = "ca-app-pub-3940256099942544/1712485313";
const productionApi = "https://ifzeath0p5.execute-api.us-east-2.amazonaws.com";
const adBuildFailureCodes = new Set([
  "AD_VARIANT_INVALID", "AD_PROFILE_MISMATCH", "AD_APP_ENV_INVALID", "AD_API_INVALID", "AD_REGION_INVALID",
  "AD_AUTH_POOL_INVALID", "AD_AUTH_CLIENT_INVALID", "AD_BILLING_DISABLED", "AD_REVENUECAT_KEY_INVALID",
  "AD_IOS_APP_ID_INVALID", "AD_ANDROID_APP_ID_INVALID", "AD_MODE_INVALID", "AD_LIVE_FLAG_INVALID", "AD_TEST_DEVICES_INVALID", "AD_REWARD_FLAG_INVALID",
  ...["IOS", "ANDROID"].flatMap(platform => ["HOME_BANNER", "SHOP_BANNER", "REWARDED"].map(format => `AD_${platform}_${format}_INVALID`)),
  "AD_IOS_UNITS_DUPLICATE", "AD_ANDROID_UNITS_DUPLICATE",
]);
const check = (valid, code, message) => {
  if (!valid) throw Object.assign(new Error(`Advertising build configuration: ${message}`), { code });
};

/** @param {Record<string, string | undefined>} env @param {string | undefined} [profile] */
function validateAdBuild(env, profile) {
  const variant = env.EXPO_PUBLIC_AD_BUILD_VARIANT;
  if (!variant && !["production", "testflight-ads", "reward-qualification"].includes(profile ?? "")
    && env.EXPO_PUBLIC_ADS_MODE !== "demo" && !(profile && env.EXPO_PUBLIC_APP_ENV === "prod")) return null;
  check(["production", "testflight-ads", "reward-qualification"].includes(variant), "AD_VARIANT_INVALID", "an explicit release variant is required.");
  check(!profile || profile === variant, "AD_PROFILE_MISMATCH", "EAS profile and advertising variant disagree.");
  const productionRequired = "the production API and authentication configuration are required.";
  check(env.EXPO_PUBLIC_APP_ENV === "prod", "AD_APP_ENV_INVALID", productionRequired);
  check(env.EXPO_PUBLIC_API_URL === productionApi, "AD_API_INVALID", productionRequired);
  check(env.EXPO_PUBLIC_AWS_REGION === "us-east-2", "AD_REGION_INVALID", productionRequired);
  check(env.EXPO_PUBLIC_COGNITO_USER_POOL_ID === "us-east-2_oYWYSCv0W", "AD_AUTH_POOL_INVALID", productionRequired);
  check(env.EXPO_PUBLIC_COGNITO_CLIENT_ID === "6pnoum6ishq8fcp4cn09jjj68m", "AD_AUTH_CLIENT_INVALID", productionRequired);
  const billingRequired = "the production RevenueCat iOS public SDK key is required.";
  check(env.EXPO_PUBLIC_BILLING_ENABLED === "true", "AD_BILLING_DISABLED", billingRequired);
  check(/^appl_[A-Za-z0-9_]+$/.test(env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY ?? ""), "AD_REVENUECAT_KEY_INVALID", billingRequired);
  check(env.EXPO_PUBLIC_ADMOB_IOS_APP_ID === "ca-app-pub-9453537141674066~3106904787", "AD_IOS_APP_ID_INVALID", "preserve Evrenthia's native AdMob App IDs.");
  check(env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID === "ca-app-pub-9453537141674066~9229460005", "AD_ANDROID_APP_ID_INVALID", "preserve Evrenthia's native AdMob App IDs.");
  const demo = variant === "testflight-ads";
  const qualification = variant === "reward-qualification";
  const banners = variant === "production" && env.EXPO_PUBLIC_ADS_MODE === "banners";
  const rewards = banners && env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "true";
  const testDevice = env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS;
  check(banners || env.EXPO_PUBLIC_ADS_MODE === (demo ? "demo" : qualification ? "qualification" : "live"), "AD_MODE_INVALID", "ad mode does not match the release variant.");
  check(["false", "true"].includes(env.EXPO_PUBLIC_LIVE_ADS_ENABLED ?? "")
    && (!(demo || qualification) || env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "false"), "AD_LIVE_FLAG_INVALID", "test builds must never enable live advertisements.");
  check(!demo || env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS === "disabled", "AD_TEST_DEVICES_INVALID", "demo builds must not inherit registered-device configuration.");
  check(!qualification || (typeof testDevice === "string" && testDevice.length === 32 && /^[a-f\d]{32}$/i.test(testDevice)), "AD_TEST_DEVICES_INVALID", "qualification requires one explicitly registered test-device identifier.");
  check(!banners || testDevice === "disabled", "AD_TEST_DEVICES_INVALID", "public banners must not inherit test-device overrides.");
  check(!banners || (rewards && env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID !== "disabled") || env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "false", "AD_REWARD_FLAG_INVALID", "an explicit reward flag is required.");
  for (const platform of ["IOS", "ANDROID"]) {
    const formats = ["HOME_BANNER", "SHOP_BANNER", "REWARDED"];
    const units = formats.map(format => env[`EXPO_PUBLIC_ADMOB_${platform}_${format}_UNIT_ID`]);
    const demoRequired = "TestFlight demo builds must use only the official iOS demo units; Android demo requests are disabled.";
    const realRequired = "production must use three distinct real units per platform, never Google's demo units.";
    // Do not embed a full own-unit literal here: this shared module also ships in demo-only bundles.
    units.forEach((unit, index) => check(banners ? (platform === "IOS" && (index < 2 || rewards)
      ? typeof unit === "string" && unit.split("/").length === 2 && unit.split("/")[0] === "ca-app-pub-9453537141674066"
        && unit.split("/")[1] === (index === 0 ? "2911463660" : index === 1 ? "1079507249" : "3668257544") : unit === "disabled")
      : qualification ? (platform === "IOS" && index === 2
      ? typeof unit === "string" && unit.split("/").length === 2 && unit.split("/")[0] === "ca-app-pub-9453537141674066" && unit.split("/")[1] === "3668257544"
      : unit === "disabled")
      : demo ? unit === (platform === "ANDROID" ? "disabled" : index === 2 ? demoRewarded : demoBanner)
      : /^ca-app-pub-9453537141674066\/\d{10}$/.test(unit ?? ""), `AD_${platform}_${formats[index]}_INVALID`, demo ? demoRequired : realRequired));
    if (!demo && !qualification && !banners) check(new Set(units).size === 3, `AD_${platform}_UNITS_DUPLICATE`, realRequired);
  }
  return variant;
}

module.exports = { validateAdBuild, demoBanner, demoRewarded, adBuildFailureCodes };
