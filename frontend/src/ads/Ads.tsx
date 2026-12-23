import GameNotice from "../components/ui/GameNotice";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { usePathname } from "expo-router";
import { AppState, StyleSheet, Text } from "react-native";
import { useAuth } from "../context/AuthContext";
import { useFeedbackActive } from "../context/CompletionFeedbackContext";
import { useEntitlements } from "../entitlements/useEntitlements";
import { shouldShowAds } from "../entitlements/model";
import { environment } from "../config/environment";
import LifeCard from "../components/LifeCard";
import LifeButton from "../components/LifeButton";
import { colors, spacing } from "../theme/theme";
import { resolveAdMode, routeAllowsBanner, type AdMode, type BannerPlacement } from "./model";
import { devAdAdapter } from "./adapter";
import { RewardedAds, type RewardedAdResult } from "./rewarded";
import { publicRewards, adMobAdapter, NativeBanner, nativeAdsSupported, liveAdsConfigured, demoAdsConfigured, qualificationAdsConfigured, setNativeAdScope } from "./native";
import { adDebug } from "./debug";
import { BannerPolicy, BANNER_POLICY_TIMEOUT_MS } from "./banner-policy";
import { api } from "../api/client";
import { apiRoutes } from "../api/routes";
import type { AxiosRequestConfig } from "axios";

const AdsContext = createContext<({ mode: AdMode; eligible: boolean; canShowPersistentAds: boolean; canUseRewardedAds: boolean;
  rewardedAdsRemainingToday: number | null; rewardedAdLoading: boolean; flow: RewardedAds }
  & ReturnType<RewardedAds["getSnapshot"]>) | null>(null);

/** Native inventory remains behind authoritative Free eligibility, route/feedback guards and consent. */
export function AdProvider({ children }: { children: ReactNode }) {
  const entitlements = useEntitlements();
  const { user, loading, billingState } = useAuth();
  const pathname = usePathname();
  const feedbackActive = useFeedbackActive();
  const userId = user ? String(user.id) : null;
  const mode = resolveAdMode(process.env.EXPO_PUBLIC_ADS_MODE, environment.environment, __DEV__, nativeAdsSupported,
    process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true", liveAdsConfigured, demoAdsConfigured, qualificationAdsConfigured);
  const [flow] = useState(() => new RewardedAds(mode === "placeholder" ? devAdAdapter : adMobAdapter));
  const [bannerPolicy] = useState(() => new BannerPolicy(async (expectedUserId, signal) =>
    (await api.get(apiRoutes.entitlements, { expectedUserId, signal, timeout: BANNER_POLICY_TIMEOUT_MS } as AxiosRequestConfig)).data));
  const bannerPermission = useSyncExternalStore(bannerPolicy.subscribe, bannerPolicy.getSnapshot, () => false);
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot, flow.getSnapshot);
  const eligible = !loading && user?.onboardingCompleted === true && entitlements.confirmed
    && !entitlements.loading && !billingState?.busy && !billingState?.verificationPending && shouldShowAds(entitlements);
  const bannerRoute = routeAllowsBanner("HOME", pathname) || routeAllowsBanner("SHOP", pathname);
  const canShowPersistentAds = mode !== "disabled" && eligible && !feedbackActive
    && (mode !== "banners" || (bannerPermission && bannerPolicy.permits(userId)))
    && bannerRoute;
  const canUseRewardedAds = (mode !== "banners" || publicRewards) && canShowPersistentAds && routeAllowsBanner("SHOP", pathname);
  setNativeAdScope(userId, canShowPersistentAds && mode !== "placeholder", mode === "banners" ? () => bannerPolicy.permits(userId) : undefined, canUseRewardedAds);
  useEffect(() => {
    flow.setScope(userId, canUseRewardedAds);
    if (!canUseRewardedAds) return;
    void flow.refresh();
    const timer = setInterval(() => { if (AppState.currentState === "active") void flow.refresh(); }, 60_000);
    const subscription = AppState.addEventListener("change", next => { if (next === "active") void flow.refresh(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [flow, userId, canUseRewardedAds]);
  useEffect(() => {
    const active = (state: string) => bannerPolicy.setScope(userId, mode === "banners" && eligible && bannerRoute && state === "active");
    active(AppState.currentState);
    const subscription = AppState.addEventListener("change", active);
    return () => { subscription.remove(); bannerPolicy.setScope(null, false); };
  }, [bannerPolicy, userId, mode, eligible, bannerRoute]);
  useEffect(() => {
    adDebug("provider.state", { mode, eligible, configured: mode === "demo" ? demoAdsConfigured : mode === "qualification" ? qualificationAdsConfigured : liveAdsConfigured, native: nativeAdsSupported,
      live_enabled: process.env.EXPO_PUBLIC_LIVE_ADS_ENABLED === "true" });
  }, [mode, eligible]);
  useEffect(() => () => { flow.dispose(); setNativeAdScope(null, false); }, [flow]);
  return <AdsContext.Provider value={{ mode, eligible, canShowPersistentAds, canUseRewardedAds, ...state, flow,
    rewardedAdsRemainingToday: state.status?.rewardedAdsRemainingToday ?? null,
    rewardedAdLoading: ["checking", "preparing", "claiming"].includes(state.phase) }}>{children}</AdsContext.Provider>;
}

export function useAds() {
  const value = useContext(AdsContext);
  if (!value) throw new Error("useAds must be inside AdProvider");
  return { ...value, requestRewardedAd: value.flow.request, completeDevRewardedAd: value.flow.complete,
    cancelRewardedAd: value.flow.cancel, refreshRewardedAds: value.flow.refresh };
}

export function BannerAdPlacement({ placement }: { placement: BannerPlacement }) {
  const { mode, eligible, canShowPersistentAds } = useAds();
  const pathname = usePathname();
  const feedbackActive = useFeedbackActive();
  if (mode === "qualification" || !canShowPersistentAds || !eligible || feedbackActive || !routeAllowsBanner(placement, pathname)) return null;
  if (mode === "test" || mode === "demo" || mode === "live" || mode === "banners") return <NativeBanner placement={placement} />;
  return <LifeCard compact style={styles.placeholder} accessibilityLabel={`Ad placement — DEV only. ${placement === "HOME" ? "Home" : "Shop"} banner. No ad network is connected.`}>
    <Text style={styles.label}>Ad placement — DEV only</Text>
    <Text style={styles.copy}>{placement === "HOME" ? "Home" : "Shop"} banner · No ad network is connected.</Text>
  </LifeCard>;
}

/** Reserved placement; interstitial delivery/frequency is deliberately inactive. */
export function InterstitialAdPlacement() { return null; }

/** Optional Shop-only reward. The explicit DEV completion control is never present in production. */
export function RewardedAdButton({ onReward }: { onReward?: (result: RewardedAdResult) => void }) {
  const ads = useAds();
  useEffect(() => {
    if (!ads.canUseRewardedAds) return;
    ads.flow.onRecovered = onReward;
    return () => { ads.flow.onRecovered = undefined; };
  }, [ads.flow, ads.canUseRewardedAds, onReward]);
  if (!ads.canUseRewardedAds) return null;
  if (ads.mode === "demo" || (ads.mode === "test" && adMobAdapter.demoOnly)) return <LifeCard compact style={styles.rewarded}>
    <Text style={styles.label}>Demo rewarded ad</Text>
    <Text style={styles.copy}>Test ad only. No coins are awarded.</Text>
    {ads.error ? <GameNotice title="Demo ad status" message={ads.error} variant="error" /> : null}
    {ads.message ? <GameNotice title="Demo ad status" message={ads.message} variant="info" /> : null}
    <LifeButton title={ads.rewardedAdLoading ? "Loading demo ad…" : "Watch a demo ad"} disabled={ads.rewardedAdLoading}
      onPress={() => { void ads.requestRewardedAd(); }} />
  </LifeCard>;
  const ready = ads.phase === "ready" || ads.phase === "claiming";
  // Banners can be approved independently; don't advertise coins while the server reward gate is off.
  if ((ads.mode === "live" || ads.mode === "qualification" || ads.mode === "banners") && !ads.status?.available && !ready) return ads.error ? <LifeCard compact style={styles.rewarded}>
    <GameNotice title="Ad reward status" message={ads.error} variant="error" />
    <LifeButton title="Retry ad reward status" variant="secondary" disabled={ads.rewardedAdLoading} onPress={() => { void ads.refreshRewardedAds(); }} />
  </LifeCard> : null;
  const offer = ads.status;
  const amount = offer?.rewardCoins;
  const exhausted = ads.rewardedAdsRemainingToday === 0;
  return <LifeCard compact style={styles.rewarded}>
    <Text style={styles.label}>{ads.mode === "qualification" ? "Reward qualification — test device only" : ads.mode === "placeholder" ? "Rewarded ad — DEV only" : ads.mode === "test" ? "Rewarded ad — test only" : "Guild Treasury · Optional reward"}</Text>
    <Text style={styles.copy}>{offer ? `${offer.dailyLimit} rewards per UTC day · Up to ${offer.rewardCoins * offer.dailyLimit} coins daily.` : "Checking today’s offer…"}{ads.mode === "placeholder" ? " No ad network is connected." : " Rewards require server verification."}</Text>
    <Text style={styles.copy}>{ads.rewardedAdsRemainingToday === null ? "Daily allowance has not been confirmed."
      : `${ads.rewardedAdsRemainingToday} ad rewards remaining today · ${ads.status?.timeZone}`}</Text>
    {ads.error ? <GameNotice title="Ad reward status" message={ads.error} variant="error" /> : null}
    {ads.message ? <GameNotice title={ads.message === "Daily ad rewards claimed." ? "Daily Limit Reached" : "Reward Granted"} message={ads.message} variant="info" /> : null}
    {ready ? <>
      <Text style={styles.copy}>{ads.mode === "placeholder" ? "DEV simulation ready. Closing this without completing grants no coins." : "Reward Pending Verification · Only verified views earn coins."}</Text>
      <LifeButton title={ads.phase === "claiming" ? "Verifying reward…" : ads.mode === "placeholder" ? "Complete DEV rewarded ad" : "Retry reward verification"} disabled={ads.rewardedAdLoading}
        onPress={() => { void ads.completeDevRewardedAd().then(result => { if (result) onReward?.(result); }); }} />
      <LifeButton title={ads.mode === "placeholder" ? "Cancel DEV ad" : "Dismiss verification"} variant="secondary" disabled={ads.rewardedAdLoading} onPress={ads.cancelRewardedAd} />
    </> : <>
      {ads.status?.available === false ? <Text style={styles.copy}>The reward provider is disabled on this server.</Text> : null}
      <LifeButton title={exhausted ? "Daily Limit Reached" : ads.rewardedAdLoading || !amount ? "Loading…"
        : ads.mode === "live" || ads.mode === "banners" ? `Watch Ad → Earn ${amount} Coins` : `Watch an ad for ${amount} coins`}
        disabled={exhausted || ads.rewardedAdLoading || !ads.status?.available}
        onPress={() => {
          void ads.requestRewardedAd().then(result => { if (result) onReward?.(result); });
        }} />
      {ads.error ? <LifeButton title="Retry ad reward status" variant="secondary" disabled={ads.rewardedAdLoading} onPress={() => { void ads.refreshRewardedAds(); }} /> : null}
    </>}
  </LifeCard>;
}

const styles = StyleSheet.create({
  placeholder: { minHeight: 100, justifyContent: "center", backgroundColor: colors.cardLight, borderColor: colors.accent, borderWidth: 2, borderStyle: "dashed" },
  label: { color: colors.text, fontSize: 18, lineHeight: 24, fontWeight: "700" },
  copy: { color: colors.mutedText, fontSize: 14, lineHeight: 20, marginTop: spacing.xs },
  rewarded: { gap: spacing.sm, borderColor: colors.accent, borderWidth: 1, backgroundColor: colors.cardLight },
});
