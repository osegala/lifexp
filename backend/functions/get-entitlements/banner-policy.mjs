// Operator-owned configuration. Client version is compatibility routing, never authentication.
export const bannerPolicyKey = Object.freeze({ PK: { S: "SYSTEM#ADS" }, SK: { S: "BANNERS" } });
export const disabledBannerPolicy = () => ({ version: 1, enabled: false, maxAgeSeconds: 30 });
export const minimumBannerClient = Object.freeze({ version: "1.2.0", build: 33 });

export function supportedBannerClient(headers) {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return false;
    const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === "x-evrenthia-banner-client");
    if (values.length !== 1 || typeof values[0][1] !== "string") return false;
    const match = /^ios\/(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\/([1-9]\d{0,8})\/banners-v1$/.exec(values[0][1]);
    if (!match || match[0] !== values[0][1] || Number(match[4]) < minimumBannerClient.build) return false;
    const version = match.slice(1, 4).map(Number), minimum = minimumBannerClient.version.split(".").map(Number);
    const difference = version.map((value, i) => value - minimum[i]).find(value => value !== 0);
    return difference === undefined || difference > 0;
}

export async function readBannerPolicy(client, tableName, GetItemCommand, entitlement, userId, headers) {
    const policy = disabledBannerPolicy();
    if (typeof userId !== "string" || !userId.length || userId.length > 128 || /[\s\x00-\x1f\x7f]/.test(userId)
        || entitlement?.plan !== "FREE" || entitlement.premium !== false || entitlement.adsEnabled !== true
        || !["FREE", "EXPIRED"].includes(entitlement.subscriptionStatus) || !supportedBannerClient(headers)) return policy;
    try {
        const { Item: item } = await client.send(new GetItemCommand({ TableName: tableName,
            Key: bannerPolicyKey, ConsistentRead: true }), { abortSignal: AbortSignal.timeout(1500) });
        const closed = item?.qualification?.M;
        policy.enabled = item?.PK?.S === bannerPolicyKey.PK.S && item?.SK?.S === bannerPolicyKey.SK.S
            && item?.schemaVersion?.N === "1" && item?.enabled?.BOOL === true
            && closed?.enabled?.BOOL === false && closed?.closed?.BOOL === true
            && Object.keys(closed).length === 2;
    } catch {
        console.info(JSON.stringify({ event: "banner_policy", code: "BANNER_POLICY_UNAVAILABLE" }));
    }
    return policy;
}
