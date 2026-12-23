import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import type { AxiosRequestConfig } from "axios";
import { api } from "../api/client";
import { apiRoutes } from "../api/routes";
import LifeButton from "../components/LifeButton";
import type { AdProviderAdapter } from "./adapter";
import { matchesShopOffer, SHOP_REWARD_COINS, type RewardedAdResult, type RewardedAdStatus } from "./rewarded";
import type { BannerPlacement } from "./model";
import { adDebug, adDebugError } from "./debug";
import { validateAdBuild, demoBanner, demoRewarded } from "../../config/ad-build";

const releaseVariant = process.env.EXPO_PUBLIC_AD_BUILD_VARIANT;
const demoBuild = releaseVariant === "testflight-ads";
const qualificationBuild = releaseVariant === "reward-qualification";
const publicBuild = releaseVariant === "production" && process.env.EXPO_PUBLIC_ADS_MODE === "banners";
const rewardProfile = publicBuild && process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED === "true";
// EAS assigns CFBundleVersion remotely. A stale binary must retain its banner access only.
const nativeBuild = Constants.platform?.ios?.buildNumber;
export const publicRewards = rewardProfile && Platform.OS === "ios" && Constants.expoConfig?.version === "1.2.2"
  && Constants.expoConfig?.updates?.enabled === false && Constants.expoConfig?.ios?.bundleIdentifier === "com.osegssteam.evrenthia"
  && typeof nativeBuild === "string" && /^[1-9]\d{0,8}$/.test(nativeBuild) && Number(nativeBuild) >= 37;
let buildConfigurationValid = true;
try {
  const variant = validateAdBuild({
    EXPO_PUBLIC_AD_BUILD_VARIANT: releaseVariant,
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
    EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
    EXPO_PUBLIC_AWS_REGION: process.env.EXPO_PUBLIC_AWS_REGION,
    EXPO_PUBLIC_COGNITO_USER_POOL_ID: process.env.EXPO_PUBLIC_COGNITO_USER_POOL_ID,
    EXPO_PUBLIC_COGNITO_CLIENT_ID: process.env.EXPO_PUBLIC_COGNITO_CLIENT_ID,
    EXPO_PUBLIC_BILLING_ENABLED: process.env.EXPO_PUBLIC_BILLING_ENABLED,
    EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY,
    EXPO_PUBLIC_ADS_MODE: process.env.EXPO_PUBLIC_ADS_MODE,
    EXPO_PUBLIC_LIVE_ADS_ENABLED: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED,
    EXPO_PUBLIC_REWARDED_ADS_ENABLED: process.env.EXPO_PUBLIC_REWARDED_ADS_ENABLED,
    EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS: process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS,
    EXPO_PUBLIC_ADMOB_IOS_APP_ID: process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID,
    EXPO_PUBLIC_ADMOB_ANDROID_APP_ID: process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID,
    EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
    EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID,
    EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
    EXPO_PUBLIC_ADMOB_ANDROID_HOME_BANNER_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_ANDROID_HOME_BANNER_UNIT_ID,
    EXPO_PUBLIC_ADMOB_ANDROID_SHOP_BANNER_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_ANDROID_SHOP_BANNER_UNIT_ID,
    EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
  });
  if ((process.env.EXPO_PUBLIC_APP_ENV === "prod" && !variant)
    || (variant && Constants.expoConfig?.extra?.adBuildVariant !== variant)
    || ((demoBuild || qualificationBuild || publicBuild) && Platform.OS !== "ios")) throw new Error("Ad build variant mismatch.");
  if (qualificationBuild) {
    const manifest = Constants.expoConfig?.extra?.rewardQualification;
    if (manifest?.rewardedUnit !== process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID
      || manifest?.testDeviceId !== process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS) throw new Error("Qualification native and JavaScript configuration disagree.");
  }
  if (variant === "production") {
    const manifest = Constants.expoConfig?.extra?.releaseAds;
    if (publicBuild && (manifest?.mode !== "banners" || manifest?.rewardedEnabled !== rewardProfile || manifest?.testDevicesEnabled !== false
      || manifest?.remoteBannerPolicyRequired !== true || manifest?.limitedAdsRequired !== true)) {
      throw new Error("Public advertising restrictions disagree.");
    }
    if (manifest?.enabled !== (process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true")
      || manifest?.ios?.home !== process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID
      || manifest?.ios?.shop !== process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID
      || manifest?.ios?.rewarded !== process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID) {
      throw new Error("Production native and JavaScript ad configuration disagree.");
    }
  }
} catch { buildConfigurationValid = false; }
export const demoAdsConfigured = demoBuild && buildConfigurationValid;
export const qualificationAdsConfigured = qualificationBuild && buildConfigurationValid;

const units = Platform.OS === "ios" ? {
  HOME: process.env.EXPO_PUBLIC_ADMOB_IOS_HOME_BANNER_UNIT_ID,
  SHOP: process.env.EXPO_PUBLIC_ADMOB_IOS_SHOP_BANNER_UNIT_ID,
  reward: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
} : {
  HOME: process.env.EXPO_PUBLIC_ADMOB_ANDROID_HOME_BANNER_UNIT_ID,
  SHOP: process.env.EXPO_PUBLIC_ADMOB_ANDROID_SHOP_BANNER_UNIT_ID,
  reward: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
};
export const nativeAdsSupported = Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
const appId = Platform.OS === "ios" ? process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID : process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID;
export const liveAdsConfigured = buildConfigurationValid && !demoBuild && !qualificationBuild && /^ca-app-pub-\d{16}~\d{10}$/.test(appId ?? "")
  && !appId!.startsWith("ca-app-pub-3940256099942544~")
  && (publicBuild ? [units.HOME, units.SHOP] : Object.values(units)).every(v => /^ca-app-pub-\d{16}\/\d{10}$/.test(v ?? "")
    && v!.split("/")[0] === appId!.split("~")[0])
  && (publicBuild ? units.HOME !== units.SHOP && (rewardProfile || units.reward === "disabled") : new Set(Object.values(units)).size === 3);
const deviceConfig = process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS ?? "";
const testDevices = publicBuild || deviceConfig === "disabled" ? [] : deviceConfig.split(",").map(v => v.trim()).filter(Boolean);
let scope: { userId: string | null; allowed: boolean; revision: number; permission?: () => boolean } = { userId: null, allowed: false, revision: 0 };
let consent: Promise<void> | null = null, initialization: Promise<unknown> | null = null;
let privacyForm: Promise<void> | null = null;
let rewardAllowed = false;
let cancelRewarded: (() => void) | null = null;
const privacyListeners = new Set<() => void>();
export function setNativeAdScope(userId: string | null, allowed: boolean, permission?: () => boolean, shop = true) {
  rewardAllowed = shop;
  if (scope.userId !== userId) { consent = null; scope.revision++; }
  if (!allowed || !shop || scope.userId !== userId) cancelRewarded?.();
  scope = { ...scope, userId, allowed: allowed && nativeAdsSupported, permission };
}
const scopeAllowed = () => scope.allowed && (!publicBuild || scope.permission?.() === true);
const assertAllowed = (revision: number) => { if (!scopeAllowed() || !scope.userId || scope.revision !== revision || privacyForm) throw new Error("Ad placement is no longer eligible."); };
const assertRewardAllowed = (revision: number) => {
  assertAllowed(revision);
  if (!rewardAllowed) throw new Error("Shop is no longer active.");
};
const requestScope = () => ({ expectedUserId: scope.userId } as AxiosRequestConfig);
const testMode = () => process.env.EXPO_PUBLIC_ADS_MODE === "test";
const demoRewards = demoBuild || (testMode() && process.env.EXPO_PUBLIC_APP_ENV === "dev" && !testDevices.length);
const rewardedUnit = (demoUnit: string) => testMode() && !testDevices.length ? demoUnit : units.reward!;

function showPrivacyOptions(sdk: typeof import("react-native-google-mobile-ads")) {
  if (!privacyForm) privacyForm = Promise.resolve().then(async () => {
    adDebug("privacy.open");
    cancelRewarded?.();
    consent = null;
    privacyListeners.forEach(fn => fn());
    await sdk.AdsConsent.showPrivacyOptionsForm();
  }).finally(() => {
    consent = null; privacyForm = null; privacyListeners.forEach(fn => fn());
  });
  return privacyForm;
}

/** Consent controls remain reachable on Profile even when Premium suppresses every ad request. */
export function NativeAdPrivacyOptions({ enabled = true }: { enabled?: boolean }) {
  const [state, setState] = useState<{ sdk: typeof import("react-native-google-mobile-ads"); required: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!enabled || !nativeAdsSupported || !buildConfigurationValid) return;
    let active = true;
    setState(null); setFailed(false);
    const invalidate = () => { if (active && !privacyForm) setRefresh(x => x + 1); };
    privacyListeners.add(invalidate);
    void (async () => {
      const sdk = await import("react-native-google-mobile-ads");
      // UMP only: never call ready(), initialize Mobile Ads, or change ad eligibility here.
      await sdk.AdsConsent.requestInfoUpdate();
      const info = await sdk.AdsConsent.getConsentInfo();
      if (active) setState({ sdk, required: info.privacyOptionsRequirementStatus === "REQUIRED" });
    })().catch(error => { adDebug("privacy.failed", adDebugError(error)); if (active) setFailed(true); });
    return () => { active = false; privacyListeners.delete(invalidate); };
  }, [enabled, refresh]);
  if (!enabled || !nativeAdsSupported || !buildConfigurationValid || (!state?.required && !failed)) return null;
  return <LifeButton title={failed ? "Retry ad privacy options" : "Ad privacy options"} variant="secondary" onPress={() => {
    if (failed || !state) { setRefresh(x => x + 1); return; }
    void showPrivacyOptions(state.sdk).catch(error => { adDebug("privacy.failed", adDebugError(error)); setFailed(true); });
  }} />;
}

async function ready(revision: number, placement: string,
  onConsent?: (sdk: typeof import("react-native-google-mobile-ads"), privacy: boolean) => void) {
  assertAllowed(revision);
  adDebug("sdk.prepare", { placement });
  if (!buildConfigurationValid || (qualificationBuild && placement !== "rewarded")
    || (publicBuild && !(publicRewards && placement === "rewarded") && !["banner:HOME", "banner:SHOP"].includes(placement))
    || (!demoBuild && !qualificationBuild && !testMode() && (!liveAdsConfigured || process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED !== "true"))
    || testDevices.some(v => !/^[a-f\d]{32}$/i.test(v)
    && !(Platform.OS === "android" && v === "EMULATOR"))
    || (testMode() && testDevices.length && placement === "rewarded" && (!/^ca-app-pub-\d+\/\d+$/.test(units.reward ?? "")
      || units.reward!.startsWith("ca-app-pub-3940256099942544/")))) {
    adDebug("configuration.invalid", { placement });
    throw Object.assign(new Error("Configured ad units and valid registered test-device IDs are required."), { code: "AD_CONFIGURATION_INVALID" });
  }
  const sdk = await import("react-native-google-mobile-ads");
  assertAllowed(revision);
  if (!consent) {
    adDebug("consent.check", { placement });
    consent = sdk.AdsConsent.gatherConsent().then(() => {}).catch(error => {
      adDebug("consent.failed", { placement, ...adDebugError(error) }); consent = null; throw error;
    });
  }
  await consent;
  assertAllowed(revision);
  const info = await sdk.AdsConsent.getConsentInfo();
  assertAllowed(revision);
  const privacy = info.privacyOptionsRequirementStatus === "REQUIRED";
  adDebug("consent.result", { placement, can_request_ads: info.canRequestAds, privacy_options_required: privacy });
  onConsent?.(sdk, privacy);
  if (!info.canRequestAds) {
    adDebug("consent.blocked", { placement });
    consent = null;
    throw new Error("Consent does not permit ad requests.");
  }
  if (!initialization) initialization = (async () => {
    await sdk.default().setRequestConfiguration({ testDeviceIdentifiers: [...new Set([...(testMode() ? ["EMULATOR"] : []), ...testDevices])] });
    assertAllowed(revision);
    adDebug("sdk.initialize", { mode: publicBuild ? "banners" : demoBuild ? "demo" : qualificationBuild ? "qualification" : testMode() ? "test" : "live", test_devices_configured: testDevices.length > 0 });
    return sdk.default().initialize();
  })().catch(error => { initialization = null; throw error; });
  await initialization;
  assertAllowed(revision);
  adDebug("sdk.ready", { placement });
  return sdk;
}

const bannerRequestOptions = { requestNonPersonalizedAdsOnly: true };

export function NativeBanner({ placement }: { placement: BannerPlacement }) {
  const [state, setState] = useState<{ sdk: typeof import("react-native-google-mobile-ads"); privacy: boolean; ready: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let active = true; const revision = scope.revision;
    setState(null); setFailed(false);
    const invalidate = () => { if (active) { setState(null); setRefresh(x => x + 1); } };
    privacyListeners.add(invalidate);
    void ready(revision, `banner:${placement}`, (sdk, privacy) => {
      if (active) setState({ sdk, privacy, ready: false });
    }).then(() => {
      adDebug("banner.request.ready", { placement });
      if (active) setState(current => current ? { ...current, ready: true } : null);
    }).catch(error => {
      adDebug("banner.prepare.failed", { placement, ...adDebugError(error) });
      if (active && error?.code !== "AD_CONFIGURATION_INVALID") setFailed(true);
    });
    return () => { active = false; privacyListeners.delete(invalidate); };
  }, [refresh, placement]);
  if ((!state && !failed) || !scopeAllowed()) return null;
  const sdk = state?.sdk;
  return <View style={{ alignItems: "center", width: "100%" }} onLayout={event => {
    const measured = Math.floor(event.nativeEvent.layout.width);
    if (Number.isFinite(measured) && measured >= 0) setWidth(current => current === measured ? current : measured);
  }}>
    {sdk && state?.ready && !failed && width > 0 ? <sdk.BannerAd unitId={demoBuild ? demoBanner : testMode() ? sdk.TestIds.ADAPTIVE_BANNER : units[placement]!}
      size={sdk.BannerAdSize.ANCHORED_ADAPTIVE_BANNER} width={width} requestOptions={bannerRequestOptions}
      onAdLoaded={() => {
        if (!scopeAllowed()) { setState(null); return; }
        adDebug("banner.load.success", { placement });
      }}
      onAdFailedToLoad={error => { adDebug("banner.load.failed", { placement, ...adDebugError(error) }); setFailed(true); }} /> : null}
    {failed && scopeAllowed() ? <LifeButton title="Retry ad" variant="secondary" onPress={() => setRefresh(value => value + 1)} /> : null}
  </View>;
}

export const adMobAdapter: AdProviderAdapter = {
  demoOnly: demoRewards,
  loadBanner: () => null,
  async getRewardStatus() {
    if (publicBuild && !publicRewards) throw new Error("Rewarded ads are disabled in this release.");
    assertRewardAllowed(scope.revision);
    if (demoRewards) throw new Error("Demo ads do not use reward accounts.");
    const status = (await api.get<RewardedAdStatus>(`${apiRoutes.adReward}?provider=ADMOB`, requestScope())).data;
    if (publicRewards && status.available && !matchesShopOffer(status)) {
      throw new Error("Unrecognized Shop reward offer.");
    }
    return status;
  },
  async showRewarded(expectedCoins) {
    if (publicBuild && !publicRewards) throw new Error("Rewarded ads are disabled in this release.");
    const revision = scope.revision;
    const sdk = await ready(revision, "rewarded");
    assertRewardAllowed(revision);
    const unit = demoBuild ? demoRewarded : rewardedUnit(sdk.TestIds.REWARDED);
    const prepared = demoRewards ? null : (await api.post<{ rewardCoins: number; providerEventId: string; binding: string; adUnitId: string }>(apiRoutes.prepareAdReward,
      { provider: "ADMOB", platform: Platform.OS === "ios" ? "IOS" : "ANDROID" }, requestScope())).data;
    assertRewardAllowed(revision);
    if (!demoRewards && (!prepared || (expectedCoins !== undefined && prepared.rewardCoins !== expectedCoins)
      || prepared.rewardCoins !== SHOP_REWARD_COINS || (publicRewards && expectedCoins !== SHOP_REWARD_COINS) || prepared.adUnitId !== unit || !prepared.providerEventId?.startsWith("adm:") || !prepared.binding)) {
      throw new Error("Rewarded unit/claim configuration mismatch.");
    }
    // The backend decrypts custom_data as the prepared claim and checks user_id against its binding.
    const serverSideVerificationOptions = prepared ? { userId: prepared.binding, customData: prepared.providerEventId } : undefined;
    const ad = sdk.RewardedAd.createForAdRequest(unit, { requestNonPersonalizedAdsOnly: true,
      ...(serverSideVerificationOptions ? { serverSideVerificationOptions } : {}) });
    adDebug("rewarded.ssv_options", { mode: demoBuild ? "demo" : qualificationBuild ? "qualification" : testMode() ? "test" : "live",
      ssv_options_attached: Boolean(serverSideVerificationOptions), custom_data_present: Boolean(serverSideVerificationOptions?.customData),
      custom_data_length: serverSideVerificationOptions?.customData.length ?? 0 });
    await new Promise<void>((resolve, reject) => {
      let earned = false, finished = false, shown = false;
      const removers: (() => void)[] = [];
      const finish = (error?: Error) => {
        if (finished) return; finished = true; clearTimeout(timer); removers.forEach(remove => remove());
        cancelRewarded = null;
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(new Error("Rewarded ad timed out.")), 120_000);
      cancelRewarded = () => finish(new Error("Ad placement is no longer eligible."));
      removers.push(ad.addAdEventListener(sdk.RewardedAdEventType.LOADED, () => {
        if (shown || finished) return;
        shown = true;
        adDebug("rewarded.load.success");
        try { assertRewardAllowed(revision); void ad.show().catch(error => { adDebug("rewarded.show.failed", adDebugError(error)); finish(new Error("Could not show the ad.")); }); }
        catch { finish(new Error("Ad placement is no longer eligible.")); }
      }));
      // Only records completion for UI polling. Never posts a coin claim or updates a balance.
      removers.push(ad.addAdEventListener(sdk.RewardedAdEventType.EARNED_REWARD, () => { earned = true; }));
      removers.push(ad.addAdEventListener(sdk.AdEventType.CLOSED, () => finish(earned ? undefined : new Error("Ad closed without reward."))));
      removers.push(ad.addAdEventListener(sdk.AdEventType.ERROR, error => {
        adDebug("rewarded.load.failed", adDebugError(error)); finish(new Error("Ad unavailable."));
      }));
      try { assertRewardAllowed(revision); adDebug("rewarded.request.load"); ad.load(); }
      catch (error) { adDebug("rewarded.load.failed", adDebugError(error)); finish(new Error("Ad unavailable.")); }
    });
    assertRewardAllowed(revision);
    return prepared ? { providerEventId: prepared.providerEventId, devSimulation: false } : { demo: true as const };
  },
  async verifyRewardedCompletion(providerEventId) {
    if (publicBuild && !publicRewards) throw new Error("Rewarded ads are disabled in this release.");
    if (demoBuild) throw new Error("Demo rewarded callbacks cannot credit coins.");
    const revision = scope.revision;
    for (let attempt = 0; attempt < 12; attempt++) {
      assertRewardAllowed(revision);
      const result = (await api.get<RewardedAdStatus & { claimStatus: string; duplicate?: boolean }>(
        `${apiRoutes.adReward}?provider=ADMOB&claimId=${encodeURIComponent(providerEventId)}`, requestScope())).data;
      assertRewardAllowed(revision);
      if (publicRewards && !matchesShopOffer(result)) throw new Error("Unrecognized Shop reward settlement.");
      if (result.claimStatus === "GRANTED" && typeof result.duplicate === "boolean") return result as RewardedAdResult;
      if (result.rewardedAdsRemainingToday === 0) throw { response: { data: { error: { code: "AD_DAILY_LIMIT", message: "Daily ad rewards claimed.", details: result } } } };
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new Error("Server verification is still pending. Retry the same claim.");
  },
};
