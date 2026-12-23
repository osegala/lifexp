import type { AdProviderAdapter } from "./adapter";
import type { BannerPlacement } from "./model";

/** Platform resolver keeps native SDKs out of ordinary web bundles. */
export const publicRewards = false;
export const nativeAdsSupported = false;
export const liveAdsConfigured = false;
export const demoAdsConfigured = false;
export const qualificationAdsConfigured = false;
export function setNativeAdScope(_userId: string | null, _allowed: boolean, _permission?: () => boolean, _rewardAllowed?: boolean) {}
export function NativeBanner(_props: { placement: BannerPlacement }) { return null; }
export function NativeAdPrivacyOptions(_props: { enabled?: boolean }) { return null; }
const unavailable = async (): Promise<never> => { throw new Error("Native ads are unavailable."); };
export const adMobAdapter: AdProviderAdapter = {
  loadBanner: () => null, getRewardStatus: unavailable, showRewarded: unavailable, verifyRewardedCompletion: unavailable,
};
