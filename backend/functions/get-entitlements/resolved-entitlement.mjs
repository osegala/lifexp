import { effectiveEntitlement, entitlementFromItem } from "/opt/nodejs/entitlements.mjs";
import { ApiError } from "/opt/nodejs/http.mjs";

/** Subscription reads used to authorize ads must distinguish Free from unresolved.
 * Keep other callers' Premium-access normalization and the shared layer unchanged.
 */
export async function readResolvedEntitlement(client, tableName, userId, GetItemCommand) {
    const key = { PK: { S: `USER#${userId}` }, SK: { S: "ENTITLEMENTS" } };
    const { Item: item } = await client.send(new GetItemCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
    const record = entitlementFromItem(item);
    // Verified absence remains the existing Free-account contract.
    if (item !== undefined) {
        const expiry = item?.expiresAt;
        const value = expiry?.S;
        const validExpiry = expiry === undefined || expiry?.NULL === true
            || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
                && Number.isFinite(Date.parse(value))
                && new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) === value.slice(0, 10));
        const validStatus = record?.plan === "FREE" ? ["FREE", "EXPIRED"].includes(record.subscriptionStatus)
            : record?.plan === "PREMIUM" && ["ACTIVE", "CANCELED", "GRACE_PERIOD", "EXPIRED"].includes(record.subscriptionStatus);
        if (item?.PK?.S !== key.PK.S || item?.SK?.S !== key.SK.S || !validExpiry || !validStatus
            || (record.subscriptionStatus === "CANCELED" && record.expiresAt === null)) {
            throw new ApiError(503, "ENTITLEMENTS_UNAVAILABLE", "Your subscription status could not be confirmed. Please retry.");
        }
    }
    return effectiveEntitlement(record);
}
