import { createHash, timingSafeEqual } from "node:crypto";
import { ApiError } from "/opt/nodejs/http.mjs";
import { effectiveEntitlement, freeEntitlement } from "/opt/nodejs/entitlements.mjs";
import { getRevenueCatV1Key, validV1SecretArn } from "./v1-secret.mjs";

const unavailable = () => new ApiError(503, "BILLING_UNAVAILABLE", "Store verification is unavailable. Please retry.");
const subjectPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const billingEventKey = (userId, id) => ({ PK: { S: `USER#${userId}` },
    SK: { S: `BILLING_EVENT#${createHash("sha256").update(id).digest("hex")}` } });
export const revenueCatEventField = event => event.environment === "PRODUCTION" ? "lastRevenueCatProductionEventAt"
    : event.environment === "SANDBOX" ? "lastRevenueCatSandboxEventAt" : "lastRevenueCatTransferEventAt";

export function webhookAuthorized(header, secret) {
    if (typeof header !== "string" || !secret || secret.length < 32) return false;
    const a = Buffer.from(header), b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function revenueCatConfig(env) {
    let products, sandboxUsers;
    try {
        products = JSON.parse(env.REVENUECAT_PRODUCTS ?? "[]");
        sandboxUsers = JSON.parse(env.REVENUECAT_SANDBOX_USER_IDS ?? "[]");
    } catch { throw unavailable(); }
    const providerEnvironment = env.REVENUECAT_ENVIRONMENT;
    const sandboxEnabled = env.ENVIRONMENT_NAME === "dev"
        || (env.ENVIRONMENT_NAME === "prod" && env.REVENUECAT_SANDBOX_IN_PROD_ENABLED === "true");
    if (!env.REVENUECAT_SECRET_API_KEY || !env.REVENUECAT_PROJECT_ID || !env.REVENUECAT_ENTITLEMENT_ID
        || !["dev", "prod"].includes(env.ENVIRONMENT_NAME)
        || !["sandbox", "production", "dual"].includes(providerEnvironment)
        || (providerEnvironment === "sandbox" && !sandboxEnabled)
        || !Array.isArray(sandboxUsers) || sandboxUsers.length > 32
        || sandboxUsers.some(id => typeof id !== "string" || !subjectPattern.test(id))
        || (env.REVENUECAT_V1_SECRET_ARN && !validV1SecretArn(env.REVENUECAT_V1_SECRET_ARN))
        || !Array.isArray(products) || !products.length || products.length > 8
        || products.some(p => !p?.id || !p.appId || !p.storeIdentifier || !["app_store", "play_store"].includes(p.store))) throw unavailable();
    return { secret: env.REVENUECAT_SECRET_API_KEY, graceSecretArn: env.REVENUECAT_V1_SECRET_ARN,
        project: env.REVENUECAT_PROJECT_ID, entitlement: env.REVENUECAT_ENTITLEMENT_ID,
        environment: providerEnvironment, products, sandboxEnabled, sandboxUsers, development: env.ENVIRONMENT_NAME === "dev" };
}

export const sandboxAuthorized = (userId, config) => config.sandboxEnabled
    && (config.development || config.sandboxUsers.includes(userId));

/** Only the exact authenticated customer, verified premium entitlement and allowlisted native products count. */
export async function verifyCustomer(userId, config, now, request = fetch) {
    const base = `/v2/projects/${encodeURIComponent(config.project)}`;
    const signal = AbortSignal.timeout(15_000); // One budget for all environments and optional grace verification.
    const get = async (path, missingIsFree = false, secret = config.secret) => {
        try {
            const response = await request(`https://api.revenuecat.com${path}`, {
                headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" }, signal,
                redirect: "error" });
            if (missingIsFree && response.status === 404) return null;
            if (!response.ok) throw unavailable();
            const data = await response.json();
            if (!data || typeof data !== "object" || Array.isArray(data)) throw unavailable();
            return data;
        } catch { throw unavailable(); } // Never log provider payloads, customer IDs or credentials.
    };
    const list = async (resourcePath, filters, first) => {
        const items = [], visited = new Set();
        let next = `${resourcePath}?${new URLSearchParams({ ...filters, limit: "100" })}`;
        for (let page = 0; next && page < 5; page++) {
            let data;
            if (first && page === 0) data = first;
            else {
                // V2 next_page may omit filters. Rebind them; never cross a resource or environment.
                if (typeof next !== "string" || !next.startsWith(`${resourcePath}?`)) throw unavailable();
                const url = new URL(next, "https://api.revenuecat.com");
                const keys = [...Object.keys(filters), "limit", "starting_after"];
                if (url.pathname !== resourcePath || url.hash
                    || [...url.searchParams.keys()].some(k => !keys.includes(k) || url.searchParams.getAll(k).length !== 1)
                    || Object.entries(filters).some(([k, v]) => url.searchParams.has(k) && url.searchParams.get(k) !== v)
                    || (page > 0 && !url.searchParams.get("starting_after"))) throw unavailable();
                for (const [k, v] of Object.entries({ ...filters, limit: "100" })) url.searchParams.set(k, v);
                const boundPath = `${url.pathname}${url.search}`;
                if (visited.has(boundPath)) throw unavailable();
                visited.add(boundPath);
                data = await get(boundPath);
            }
            if (!Array.isArray(data?.items) || data.items.length > 100) throw unavailable();
            if (data.next_page != null && (typeof data.next_page !== "string" || !data.next_page)) throw unavailable();
            items.push(...data.items);
            next = data.next_page;
        }
        if (next) throw unavailable(); // Incomplete provider data must never authorize access.
        return items;
    };
    const entitlement = await get(`${base}/entitlements/${encodeURIComponent(config.entitlement)}`);
    if (entitlement?.id !== config.entitlement || entitlement.lookup_key !== "premium" || entitlement.project_id !== config.project) throw unavailable();
    const path = `${base}/customers/${encodeURIComponent(userId)}`;
    const customer = await get(path, true);
    if (!customer) return { entitlement: freeEntitlement(), environment: null };
    if (customer.id !== userId || customer.project_id !== config.project) throw unavailable();
    const environments = config.environment === "dual" ? ["production", "sandbox"] : [config.environment];
    const products = new Map();
    let graceCustomer;
    for (const environment of environments) {
        if (environment === "sandbox" && !sandboxAuthorized(userId, config)) continue;
        const subscriptions = await list(`${path}/subscriptions`, { environment });
        const valid = [];
        let unresolvedGrace = false;
        for (const subscription of subscriptions) {
            if (subscription?.customer_id !== userId) throw unavailable();
            const allowed = config.products.find(p => p.id === subscription.product_id && p.store === subscription.store);
            if (!allowed || subscription.environment !== environment) continue;
            if (typeof subscription.gives_access !== "boolean") throw unavailable();
            if (!subscription.gives_access) continue;
            let subscriptionEntitlements = subscription.entitlements?.items;
            if (!Array.isArray(subscriptionEntitlements)) throw unavailable();
            if (subscription.entitlements?.next_page) {
                if (typeof subscription.id !== "string" || !subscription.id) throw unavailable();
                subscriptionEntitlements = await list(`${base}/subscriptions/${encodeURIComponent(subscription.id)}/entitlements`,
                    { status: "active" }, subscription.entitlements);
            }
            if (subscriptionEntitlements.some(e => !e || typeof e !== "object")) throw unavailable();
            const premium = subscriptionEntitlements.some(e => e.id === config.entitlement
                && e.lookup_key === "premium" && e.project_id === config.project && e.state === "active");
            if (!premium) continue;
            if (!products.has(allowed.id)) products.set(allowed.id, await get(`${base}/products/${encodeURIComponent(allowed.id)}`));
            const product = products.get(allowed.id);
            if (product?.id !== allowed.id || product.app_id !== allowed.appId || product.type !== "subscription"
                || product.store_identifier !== allowed.storeIdentifier) throw unavailable();
            let expires = subscription.ends_at ?? subscription.current_period_ends_at;
            if (subscription.status === "in_grace_period") {
                // V2's aggregate customer expiry cannot establish an environment-specific grace deadline.
                // V1 is supplemental proof only; V2 identity, product and gives_access remain mandatory.
                if (config.graceSecretArn) {
                    try {
                        const graceSecret = await getRevenueCatV1Key(config.graceSecretArn, signal);
                        graceCustomer ??= await get(`/v1/subscribers/${encodeURIComponent(userId)}`, false, graceSecret);
                    }
                    catch { unresolvedGrace = true; continue; } // Another verified paid subscription may still provide access.
                    const subscriber = graceCustomer?.subscriber;
                    const grace = subscriber?.subscriptions?.[allowed.storeIdentifier];
                    expires = Date.parse(grace?.grace_period_expires_date);
                    if (subscriber?.original_app_user_id !== userId || !grace
                        || grace.is_sandbox !== (environment === "sandbox") || grace.store !== allowed.store
                        || grace.refunded_at != null
                        || Date.parse(grace.expires_date) !== subscription.current_period_ends_at
                        || subscriber.entitlements?.premium?.product_identifier !== allowed.storeIdentifier) expires = NaN;
                } else expires = NaN;
                if (!Number.isSafeInteger(expires) || expires <= now.getTime()) { unresolvedGrace = true; continue; }
            }
            if (!Number.isSafeInteger(expires) || expires > 8_640_000_000_000_000) throw unavailable();
            if (expires <= now.getTime()) continue;
            valid.push({ subscription, expires });
        }
        valid.sort((a, b) => b.expires - a.expires);
        if (!valid.length) {
            if (unresolvedGrace) throw unavailable(); // Don't downgrade or fall back across environments on uncertainty.
            continue;
        }
        const { subscription: s, expires } = valid[0];
        const canceled = s.auto_renewal_status === "will_not_renew";
        return { environment, entitlement: effectiveEntitlement({ plan: "PREMIUM",
            subscriptionStatus: s.status === "in_grace_period" ? "GRACE_PERIOD" : canceled ? "CANCELED" : "ACTIVE",
            expiresAt: new Date(expires).toISOString(), autoRenew: s.auto_renewal_status === "will_renew",
            source: s.store === "app_store" ? "APPLE" : "GOOGLE" }, now) };
    }
    return { entitlement: freeEntitlement(), environment: null }; // Verified absence/refund/revocation is authoritative.
}

export function entitlementWrite(tableName, userId, entitlement, previous, now, event, environment) {
    const revision = Number(previous?.billingRevision?.N ?? 0);
    if (!Number.isSafeInteger(revision) || revision < 0) throw unavailable();
    const eventFields = {};
    for (const field of ["lastRevenueCatProductionEventAt", "lastRevenueCatSandboxEventAt", "lastRevenueCatTransferEventAt"]) {
        if (previous?.[field]) eventFields[field] = previous[field];
    }
    if (event) eventFields[revenueCatEventField(event)] = { N: String(event.event_timestamp_ms) };
    const lastEventAt = Math.max(Number(previous?.lastRevenueCatEventAt?.N ?? 0), event?.event_timestamp_ms ?? 0);
    const item = { PK: { S: `USER#${userId}` }, SK: { S: "ENTITLEMENTS" }, plan: { S: entitlement.plan },
        subscriptionStatus: { S: entitlement.subscriptionStatus }, source: { S: entitlement.source },
        revenueCatEnvironment: { S: environment ?? "none" },
        autoRenew: { BOOL: entitlement.autoRenew }, billingRevision: { N: String(revision + 1) },
        verifiedAt: { S: now.toISOString() }, ...(entitlement.expiresAt ? { expiresAt: { S: entitlement.expiresAt } } : {}),
        ...eventFields, ...(lastEventAt ? { lastRevenueCatEventAt: { N: String(lastEventAt) } } : {}) };
    return { Put: { TableName: tableName, Item: item,
        ConditionExpression: previous?.billingRevision ? "#revision = :revision" : "attribute_not_exists(#revision)",
        ExpressionAttributeNames: { "#revision": "billingRevision" },
        ...(previous?.billingRevision ? { ExpressionAttributeValues: { ":revision": previous.billingRevision } } : {}) } };
}
