// Allowlist codes only: SDK/server exception messages can contain private request data.
const safeCodes = new Set(["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT", "AD_DAILY_LIMIT", "AD_COMPLETION_UNVERIFIED",
  "AD_PROVIDER_UNAVAILABLE", "AD_REWARD_CONFLICT", "AD_QUALIFICATION_UNAVAILABLE", "REWARDED_AD_FREE_ONLY", "ONBOARDING_REQUIRED", "UNAUTHORIZED",
  "googleMobileAds/no-fill", "googleMobileAds/network-error", "googleMobileAds/internal-error", "googleMobileAds/invalid-request",
  "googleMobileAds/error-code-no-fill", "googleMobileAds/error-code-network-error", "googleMobileAds/error-code-invalid-request",
  "consent-update-failed", "AD_CONFIGURATION_INVALID", "BANNER_POLICY_DISABLED", "BANNER_POLICY_UNAVAILABLE", "BANNER_POLICY_EXPIRED"]);

const events = new Set(["provider.state", "configuration.invalid", "sdk.prepare", "sdk.initialize", "sdk.ready",
  "consent.check", "consent.result", "consent.blocked", "consent.failed", "privacy.open", "privacy.failed",
  "banner.request.ready", "banner.load.success", "banner.prepare.failed", "banner.load.failed", "banner.policy",
  "rewarded.request.enter", "rewarded.request.failed", "rewarded.ssv_options", "rewarded.request.load",
  "rewarded.load.success", "rewarded.load.failed", "rewarded.show.failed", "rewarded.confirmation.success", "rewarded.confirmation.failed", "rewarded.demo.completed"]);
const booleans = new Set(["eligible", "configured", "native", "live_enabled", "can_request_ads", "privacy_options_required",
  "test_devices_configured", "enabled", "available", "duplicate", "ssv_options_attached", "custom_data_present"]);
const phases = new Set(["idle", "checking", "preparing", "ready", "claiming"]);

export function adDebug(event: string, details: Record<string, unknown> = {}) {
  if (!events.has(event) || !((typeof __DEV__ !== "undefined" && __DEV__)
    || process.env.EXPO_PUBLIC_ADS_DIAGNOSTICS_ENABLED === "true")) return;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (booleans.has(key) && typeof value === "boolean") safe[key] = value;
    else if (key === "code") safe.code = typeof value === "string" && safeCodes.has(value) ? value : "UNKNOWN";
    else if (key === "placement" && typeof value === "string" && ["HOME", "SHOP", "banner:HOME", "banner:SHOP", "rewarded"].includes(value)) safe[key] = value;
    else if (key === "mode" && typeof value === "string" && ["disabled", "placeholder", "test", "demo", "live", "qualification", "banners"].includes(value)) safe[key] = value;
    else if (key === "phase" && typeof value === "string" && phases.has(value)) safe[key] = value;
    else if ((key === "remaining" || key === "custom_data_length") && typeof value === "number"
      && Number.isInteger(value) && value >= 0 && value <= (key === "remaining" ? 3 : 1000)) safe[key] = value;
  }
  // Device-console diagnostics only: no account/device/unit IDs, claims or remote telemetry.
  console.info("[Evrenthia Ads]", event, safe);
}

export function adDebugError(error: unknown) {
  const e = error as { code?: unknown; response?: { data?: { error?: { code?: unknown } } } } | null;
  const code = e?.response?.data?.error?.code ?? e?.code;
  return { code: typeof code === "string" && safeCodes.has(code) ? code : "UNKNOWN" };
}
