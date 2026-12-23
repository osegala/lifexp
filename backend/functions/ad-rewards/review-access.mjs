import { createHash } from "node:crypto";
import { ApiError } from "/opt/nodejs/http.mjs";
import { validClaimSecretArn } from "./claim-secret.mjs";

// Pin the verified production subject independently of the operator-owned record.
const reviewerDigest = "__PRIVATE_REVIEWER_SHA256__";
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export const isReviewer = subject => uuid(subject)
    && createHash("sha256").update("evrenthia-prod:apple-review:" + subject).digest("hex") === reviewerDigest;
export const reviewKey = { PK: { S: "SYSTEM#ADS" }, SK: { S: "APPLE_REVIEW#REWARDS" } };
export const reviewMode = env => env.ENVIRONMENT_NAME === "prod" && env.ADMOB_LIVE_ENABLED === "false"
    && env.DEV_REWARDED_ADS_ENABLED === "false" && env.ADMOB_CONTROLLED_TEST_ENABLED === "false"
    && !env.ADMOB_CONTROLLED_TEST_USER_ID && !env.ADMOB_CONTROLLED_TEST_SESSION_ID
    && env.ADMOB_SECRET_DIAGNOSTIC_ENABLED === "false" && env.ADMOB_SSV_ENABLED === "true"
    && validClaimSecretArn(env.ADMOB_CLAIM_SECRET_ARN)
    && env.ADMOB_IOS_REWARDED_UNIT_ID === "ca-app-pub-9453537141674066/3668257544";

function instant(value) {
    const ms = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

export function activeReview(item, now = Date.now()) {
    const start = instant(item?.startsAt?.S), end = instant(item?.expiresAt?.S);
    return item?.PK?.S === reviewKey.PK.S && item.SK?.S === reviewKey.SK.S
        && isReviewer(item.subject?.S) && uuid(item.authorizationId?.S)
        && item.enabled?.BOOL === true && item.revokedAt === undefined
        && start <= now && now < end && end - start <= 14 * 86400000 ? item : undefined;
}

// Bind all immutable fields to the encrypted claim, including the original window.
export function reviewBinding(item) {
    return createHash("sha256").update(JSON.stringify([item.authorizationId.S, item.subject.S,
        item.startsAt.S, item.expiresAt.S])).digest("hex");
}

// An operator revocation racing either write must cancel the entire transaction.
export function reviewCondition(table, item, subject) {
    const now = new Date();
    if (!activeReview(item, now.getTime()) || item.subject.S !== subject) {
        throw new ApiError(403, "AD_REVIEW_UNAVAILABLE", "Rewarded ads are unavailable.");
    }
    return { ConditionCheck: { TableName: table, Key: reviewKey,
        ConditionExpression: "#id = :id AND #subject = :subject AND #enabled = :yes AND attribute_not_exists(#revoked)"
            + " AND #start = :start AND #end = :end AND #start <= :now AND #end > :now",
        ExpressionAttributeNames: { "#id": "authorizationId", "#subject": "subject", "#enabled": "enabled",
            "#revoked": "revokedAt", "#start": "startsAt", "#end": "expiresAt" },
        ExpressionAttributeValues: { ":id": item.authorizationId, ":subject": item.subject, ":yes": { BOOL: true },
            ":start": item.startsAt, ":end": item.expiresAt, ":now": { S: now.toISOString() } } } };
}
