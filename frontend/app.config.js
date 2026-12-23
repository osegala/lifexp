// Native IDs are build-time configuration. No server credentials belong in Expo config.
const { validateAdBuild } = require("./config/ad-build");
module.exports = ({ config }) => {
  const variant = validateAdBuild(process.env, process.env.EAS_BUILD_PROFILE);
  const qualification = variant === "reward-qualification";
  const banners = variant === "production";
  const rewards = banners && process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "true";
  if (rewards && config.version !== "1.2.2") throw new Error("Shop rewards require the reviewed 1.2.2 release.");
  if (variant) {
    const profile = require("./eas.json").build[variant];
    if (profile.extends || profile.distribution !== "store" || profile.developmentClient !== false
      || profile.environment !== "production" || profile.channel !== undefined || profile.env.EXPO_NO_DOTENV !== "1"
      || config.ios?.bundleIdentifier !== "com.osegssteam.evrenthia") {
      throw new Error("Release ad profiles must be isolated builds with Evrenthia's existing bundle identifier.");
    }
    if (process.env.EAS_BUILD_PLATFORM && process.env.EAS_BUILD_PLATFORM !== "ios") {
      throw new Error("Release ad profiles support iOS only.");
    }
    // Candidate creation is independent of upload/distribution approval.
    // Native generation and eas-build-post-install validate each ad profile before compilation.
    if (profile.ios?.buildConfiguration !== "Release"
      || Object.hasOwn(config.ios?.infoPlist ?? {}, "NSUserTrackingUsageDescription")) {
      throw new Error("Release candidates require Release configuration without an ATT purpose string.");
    }
  }
  if (banners && (process.env.EXPO_PUBLIC_ADS_MODE !== "banners" || process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED !== "true"
    || process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED !== require("./eas.json").build.production.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED)) {
    throw new Error("Production requires the approved banner policy and reward profile.");
  }
  const live = (process.env.EXPO_PUBLIC_APP_ENV ?? process.env.APP_ENV) === "prod" && ["live", "banners"].includes(process.env.EXPO_PUBLIC_ADS_MODE)
    && process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true";
  const androidAppId = process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID || (live ? undefined : "ca-app-pub-3940256099942544~3347511713");
  const iosAppId = process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID || (live ? undefined : "ca-app-pub-3940256099942544~1458002511");
  if (!/^ca-app-pub-\d+~\d+$/.test(androidAppId ?? "") || !/^ca-app-pub-\d+~\d+$/.test(iosAppId ?? "")) {
    throw new Error("Explicit live ads require both platform AdMob App IDs.");
  }
  if (live && !banners) {
    for (const [platform, appId] of [["ANDROID", androidAppId], ["IOS", iosAppId]]) {
      const units = ["HOME_BANNER", "SHOP_BANNER", "REWARDED"].map(format => process.env[`EXPO_PUBLIC_ADMOB_${platform}_${format}_UNIT_ID`]);
      if (!/^ca-app-pub-\d{16}~\d{10}$/.test(appId) || appId.startsWith("ca-app-pub-3940256099942544~")
        || !units.every(unit => /^ca-app-pub-\d{16}\/\d{10}$/.test(unit ?? "") && unit.split("/")[0] === appId.split("~")[0])
        || new Set(units).size !== 3) {
        throw new Error(`Live ${platform} ads require a real App ID and three distinct matching-publisher ad units.`);
      }
    }
  }
  return { ...config,
    ...(variant ? { extra: { ...config.extra, adBuildVariant: variant,
      ...(qualification ? { rewardQualification: {
        rewardedUnit: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
        testDeviceId: process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS,
      } } : {}),
      ...(variant === "production" ? { releaseFeatures: { recurringEndDates: false }, releaseAds: {
        enabled: live,
        mode: "banners", rewardedEnabled: rewards, testDevicesEnabled: false, remoteBannerPolicyRequired: true, limitedAdsRequired: true,
        ios: {
          home: process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
          shop: process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID,
          rewarded: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
        },
      } } : {}) },
      updates: { ...config.updates, enabled: false },
      ios: { ...config.ios, infoPlist: { ...config.ios?.infoPlist,
        EvrenthiaAdBuildVariant: variant, EvrenthiaAdMode: process.env.EXPO_PUBLIC_ADS_MODE, EvrenthiaLiveAdsEnabled: live,
        ...(banners ? { EvrenthiaRewardedAdsEnabled: rewards, EvrenthiaAdTestDevicesDisabled: true, EvrenthiaRemoteBannerPolicyRequired: true,
          EvrenthiaLimitedAdsEnabled: true,
          EvrenthiaRecurringEndDatesEnabled: false,
          EvrenthiaHomeBannerUnit: process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
          EvrenthiaShopBannerUnit: process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID } : {}),
        ...(variant === "testflight-ads" || qualification ? { EvrenthiaTestFlightOnly: true } : {}),
        ...(qualification ? { EvrenthiaQualificationOnly: true,
          EvrenthiaQualificationRewardedUnit: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
          EvrenthiaQualificationTestDeviceId: process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS } : {}) } } } : {}),
    ...(variant === "testflight-ads" ? { name: "Evrenthia Ad Test" } : {}),
    ...(qualification ? { name: "Evrenthia Reward Test" } : {}),
    plugins: [...(config.plugins ?? []), ["react-native-google-mobile-ads", {
    androidAppId, iosAppId, androidSdk: "classic", delayAppMeasurementInit: true,
  }], ["expo-audio", {
    microphonePermission: false, recordAudioAndroid: false,
    enableBackgroundRecording: false, enableBackgroundPlayback: false,
  }], ...(variant ? ["./config/with-demo-ad-privacy"] : [])] };
};
