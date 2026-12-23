// Operator-owned configuration, never a player key or a client-supplied value.
export const bannerPolicyKey = Object.freeze({ PK: { S: "SYSTEM#ADS" }, SK: { S: "BANNERS" } });
export const disabledBannerPolicy = () => ({ version: 1, enabled: false, maxAgeSeconds: 30 });
export const bannerQualificationMaxDurationMs = 15 * 60_000;

const epochMs = value => typeof value?.N === "string" && /^[1-9]\d*$/.test(value.N)
    && Number.isSafeInteger(Number(value.N)) ? Number(value.N) : NaN;
const validSubject = value => typeof value === "string" && value.length > 0 && value.length <= 128
    && !/[\s\x00-\x1f\x7f]/.test(value);

export async function readBannerPolicy(client, tableName, GetItemCommand, entitlement, userId, now = Date.now) {
    const policy = disabledBannerPolicy();
    if (!validSubject(userId) || entitlement?.plan !== "FREE" || entitlement.premium !== false
        || entitlement.adsEnabled !== true || !["FREE", "EXPIRED"].includes(entitlement.subscriptionStatus)) return policy;
    try {
        const { Item: item } = await client.send(new GetItemCommand({ TableName: tableName,
            Key: bannerPolicyKey, ConsistentRead: true }), { abortSignal: AbortSignal.timeout(1500) });
        const session = item?.qualification?.M;
        const issuedAt = epochMs(session?.issuedAtEpochMs), expiresAt = epochMs(session?.expiresAtEpochMs);
        // Evaluate after the read. Build 19 leases start at the client request, before this point.
        const checkedAt = now();
        policy.enabled = item?.PK?.S === bannerPolicyKey.PK.S && item?.SK?.S === bannerPolicyKey.SK.S
            && item?.schemaVersion?.N === "2" && item?.enabled?.BOOL === true
            && session?.enabled?.BOOL === true && session?.closed?.BOOL === false
            && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(session?.sessionId?.S ?? "")
            && Array.isArray(session?.userIds?.SS) && session.userIds.SS.length === 1
            && session.userIds.SS[0] === userId
            && Number.isSafeInteger(checkedAt) && issuedAt <= checkedAt
            && expiresAt > issuedAt && expiresAt - issuedAt <= bannerQualificationMaxDurationMs
            // Keep the v1 response unchanged; never let its full lease overrun session expiry.
            && expiresAt - checkedAt >= policy.maxAgeSeconds * 1000;
    } catch {
        // Never fail subscription reads or log AWS exception/request contents for an ad-config outage.
        console.info(JSON.stringify({ event: "banner_policy", code: "BANNER_POLICY_UNAVAILABLE" }));
    }
    return policy;
}
