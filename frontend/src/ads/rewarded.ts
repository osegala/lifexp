import type { AdProviderAdapter } from "./adapter";
import { apiError } from "../api/errors";
import { adDebug, adDebugError } from "./debug";

export type RewardedAdStatus = { dailyLimit: number; pendingClaimId?: string; lastGrantId?: string; rewardCoins: number; coins: number; rewardedAdsUsedToday: number;
  rewardedAdsRemainingToday: number; date: string; timeZone: string; available: boolean };
export type RewardedAdResult = RewardedAdStatus & { duplicate: boolean };
type State = { status: RewardedAdStatus | null; phase: "idle" | "checking" | "preparing" | "ready" | "claiming";
  error: string | null; message: string | null };

// Compatibility check only. Balances and grants always come from the server.
export const SHOP_REWARD_COINS = 10;
export function matchesShopOffer(status: RewardedAdStatus) {
  return status.rewardCoins === SHOP_REWARD_COINS && status.dailyLimit === 3 && status.timeZone === "UTC";
}

function checkedStatus(status: RewardedAdStatus, settlement = false) {
  if (!status || ((settlement || status.available) && !matchesShopOffer(status)) || !Number.isSafeInteger(status.rewardCoins) || status.rewardCoins < 1
    || !Number.isSafeInteger(status.dailyLimit) || status.dailyLimit < 1 || !Number.isSafeInteger(status.coins) || status.coins < 0
    || !Number.isInteger(status.rewardedAdsUsedToday) || status.rewardedAdsUsedToday < 0 || status.rewardedAdsUsedToday > status.dailyLimit
    || status.rewardedAdsRemainingToday !== status.dailyLimit - status.rewardedAdsUsedToday
    || typeof status.available !== "boolean" || typeof status.timeZone !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(status.date)) {
    throw new Error("Invalid rewarded-ad response");
  }
  return status;
}

/** One session-scoped flow. Same-tick taps and ambiguous retries keep the same server receipt. */
export class RewardedAds {
  private state: State = { status: null, phase: "idle", error: null, message: null };
  private listeners = new Set<() => void>();
  private userId: string | null = null;
  private enabled = false;
  private revision = 0;
  private receipt: string | null = null;
  private confirmedId: string | null = null;
  onRecovered?: (result: RewardedAdResult) => void;
  private adapter: AdProviderAdapter;
  constructor(adapter: AdProviderAdapter) { this.adapter = adapter; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<State>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); }
  setScope(userId: string | null, enabled: boolean) {
    if (this.userId !== userId) {
      this.userId = userId; this.revision++; this.confirmedId = null; this.receipt = null;
      this.update({ status: null, phase: "idle", error: null, message: null });
    }
    this.enabled = enabled;
  }
  dispose = () => {
    this.enabled = false; this.userId = null; this.revision++; this.confirmedId = null; this.receipt = null;
    this.update({ status: null, phase: "idle", error: null, message: null });
  };
  refresh = async () => {
    if (!this.enabled || this.adapter.demoOnly) return;
    if (this.state.phase === "ready" && this.receipt?.startsWith("adm:")) {
      const result = await this.complete();
      if (result) this.onRecovered?.(result);
      return;
    }
    if (this.state.phase !== "idle") return;
    const revision = this.revision;
    this.update({ phase: "checking", error: null });
    try {
      const status = checkedStatus(await this.adapter.getRewardStatus());
      if (revision !== this.revision || !this.enabled) return;
      const recover = status.pendingClaimId ?? status.lastGrantId;
      if (status.available && recover?.startsWith("adm:") && recover !== this.confirmedId) {
        this.receipt = recover;
        this.update({ status, phase: "ready", message: null });
        const result = await this.complete();
        if (result) this.onRecovered?.(result);
      } else this.update({ status });
    } catch {
      if (revision === this.revision) this.update({ status: null, error: "Could not check ad rewards. Please retry." });
    } finally { if (revision === this.revision && this.getSnapshot().phase === "checking") this.update({ phase: "idle" }); }
  };
  request = async () => {
    adDebug("rewarded.request.enter", { enabled: this.enabled, phase: this.state.phase,
      available: this.state.status?.available, remaining: this.state.status?.rewardedAdsRemainingToday });
    if (!this.enabled || this.state.phase !== "idle"
      || (!this.adapter.demoOnly && (!this.state.status?.available || !this.state.status.rewardedAdsRemainingToday))) {
      return;
    }
    const revision = this.revision;
    this.update({ phase: "preparing", error: null, message: null });
    try {
      const completion = await this.adapter.showRewarded(this.state.status?.rewardCoins);
      if (revision !== this.revision || !this.enabled) return;
      if (this.adapter.demoOnly) {
        if (!("demo" in completion) || completion.demo !== true) throw new Error("Demo ads cannot create reward claims.");
        this.receipt = null;
        this.update({ phase: "idle", message: "Demo ad completed. No coins are awarded." });
        adDebug("rewarded.demo.completed", { mode: "demo" });
        return null;
      }
      if ("demo" in completion) throw new Error("Demo completion cannot credit a reward.");
      if (!completion.providerEventId || typeof completion.providerEventId !== "string") throw new Error("Missing provider event");
      this.receipt = completion.providerEventId;
      this.update({ phase: "ready" });
      if (!completion.devSimulation) return await this.complete();
    } catch (error) {
      adDebug("rewarded.request.failed", adDebugError(error));
      if (revision === this.revision) this.update({ error: this.adapter.demoOnly
        ? "Could not complete the demo ad. No coins are awarded." : "No Ad Available · No reward confirmed. An unfinished attempt expires within 10 minutes." });
    } finally { if (revision === this.revision && this.getSnapshot().phase === "preparing") this.update({ phase: "idle" }); }
  };
  complete = async (): Promise<RewardedAdResult | null> => {
    if (this.adapter.demoOnly || !this.enabled || !this.receipt || this.state.phase !== "ready") return null;
    const revision = this.revision, receipt = this.receipt;
    this.update({ phase: "claiming", error: null });
    try {
      const result = await this.adapter.verifyRewardedCompletion(receipt);
      checkedStatus(result, true);
      if (typeof result.duplicate !== "boolean") throw new Error("Unconfirmed reward");
      if (revision !== this.revision) return null;
      if (!this.enabled) { this.update({ phase: "ready" }); return null; }
      adDebug("rewarded.confirmation.success", { duplicate: result.duplicate, remaining: result.rewardedAdsRemainingToday });
      this.confirmedId = receipt;
      this.receipt = null;
      this.update({ status: result, phase: "idle", message: result.duplicate ? "This ad reward was already confirmed." : `${result.rewardCoins} coins confirmed by Evrenthia.` });
      return this.enabled ? result : null;
    } catch (error) {
      if (revision !== this.revision) return null;
      adDebug("rewarded.confirmation.failed", adDebugError(error));
      const failure = apiError(error, "Could not confirm the reward.");
      if (failure.code === "AD_DAILY_LIMIT") {
        try {
          const status = checkedStatus(failure.details as RewardedAdStatus, true);
          if (status.rewardedAdsRemainingToday === 0) {
            this.receipt = null;
            this.update({ status, phase: "idle", error: null, message: "Daily ad rewards claimed." });
            return null;
          }
        } catch { /* An invalid error response must not invent a reward or allowance. */ }
      }
      if (["AD_COMPLETION_UNVERIFIED", "REWARDED_AD_FREE_ONLY"].includes(failure.code ?? "")) {
        this.receipt = null;
        this.update({ status: null, phase: "idle", error: "This ad reward could not be verified or has expired. Check availability before trying again." });
        return null;
      }
      this.update({ phase: "ready", error: "Could not confirm the reward. Retry this same completion; it cannot grant twice." });
      return null;
    }
  };
  cancel = () => {
    if (this.state.phase === "claiming") return;
    this.receipt = null; this.update({ phase: "idle", error: null });
  };
}
