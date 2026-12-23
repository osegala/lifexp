import { normalizeEntitlements } from "../entitlements/model.ts";
import { adDebug } from "./debug.ts";

export const BANNER_POLICY_MAX_AGE_MS = 30_000;
export const BANNER_POLICY_REFRESH_MS = 15_000;
export const BANNER_POLICY_TIMEOUT_MS = 8_000;

export function permitsBanners(value: unknown) {
  const entitlement = normalizeEntitlements(value);
  const response = value as { plan?: unknown; premium?: unknown; adsEnabled?: unknown; subscriptionStatus?: unknown;
    bannerAds?: { version?: unknown; enabled?: unknown; maxAgeSeconds?: unknown } };
  const policy = response.bannerAds;
  return Boolean(response.plan === "FREE" && response.premium === false && response.adsEnabled === true
    && ["FREE", "EXPIRED"].includes(String(response.subscriptionStatus)) && entitlement.plan === "FREE" && !entitlement.premium
    && policy?.version === 1 && policy.enabled === true && policy.maxAgeSeconds === BANNER_POLICY_MAX_AGE_MS / 1000);
}

/** Memory-only permission, separate from plan/billing state. No cached/offline grants. */
export class BannerPolicy {
  private listeners = new Set<() => void>();
  private userId: string | null = null;
  private revision = 0;
  private deadline = 0;
  private requestStartedAt = 0;
  private allowed = false;
  private poll: ReturnType<typeof setTimeout> | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private pending: AbortController | undefined;
  private fetchPolicy: (userId: string, signal: AbortSignal) => Promise<unknown>;
  private now: () => number;
  constructor(fetchPolicy: (userId: string, signal: AbortSignal) => Promise<unknown>,
    now = () => globalThis.performance?.now?.() ?? NaN) { this.fetchPolicy = fetchPolicy; this.now = now; }

  getSnapshot = () => {
    const now = this.now();
    return this.allowed && Number.isFinite(now) && now >= this.requestStartedAt && now < this.deadline;
  };
  permits(userId: string | null) { return userId !== null && this.userId === userId && this.getSnapshot(); }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { this.listeners.forEach(listener => listener()); }
  private deny(code: string) {
    this.allowed = false; this.deadline = 0; clearTimeout(this.expiry);
    adDebug("banner.policy", { enabled: false, code }); this.notify();
  }
  setScope(userId: string | null, active: boolean) {
    const next = active ? userId : null;
    if (next === this.userId) return;
    this.revision++; this.userId = next;
    clearTimeout(this.poll); this.pending?.abort();
    this.deny("BANNER_POLICY_DISABLED");
    if (next) void this.refresh(this.revision, next);
  }
  private async refresh(revision: number, userId: string) {
    const current = () => this.revision === revision && this.userId === userId;
    if (!current()) return;
    const started = this.now(), abort = new AbortController(); this.pending = abort;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([this.fetchPolicy(userId, abort.signal), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => { abort.abort(); reject(new Error("Banner policy timed out")); }, BANNER_POLICY_TIMEOUT_MS);
      })]);
      if (!current()) return;
      const now = this.now(), deadline = started + BANNER_POLICY_MAX_AGE_MS;
      if (!Number.isFinite(started) || !Number.isFinite(now) || now < started || now >= deadline || !permitsBanners(value)) {
        this.deny("BANNER_POLICY_DISABLED"); return;
      }
      this.allowed = true; this.requestStartedAt = started; this.deadline = deadline;
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => { if (current()) this.deny("BANNER_POLICY_EXPIRED"); }, deadline - now);
      adDebug("banner.policy", { enabled: true }); this.notify();
    } catch {
      if (current()) this.deny("BANNER_POLICY_UNAVAILABLE");
    } finally {
      clearTimeout(timeout);
      if (current()) {
        this.pending = undefined;
        this.poll = setTimeout(() => { void this.refresh(revision, userId); }, BANNER_POLICY_REFRESH_MS);
      }
    }
  }
}
