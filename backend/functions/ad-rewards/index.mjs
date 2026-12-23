import { DynamoDBClient, GetItemCommand, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { ApiError, authSubject, handleApiError, jsonResponse, parseJsonBody, requireActivePlayer,
    requiredString, unauthorized, validateBodyFields, validationError } from "/opt/nodejs/http.mjs";
import { effectiveEntitlement, entitlementFromItem, shouldShowAds } from "/opt/nodejs/entitlements.mjs";

import { attemptKey, reserveAttempt, settleAttempt, dailyRewardKey, entitlementCondition, rewardStatus, rewardTransaction } from "./logic.mjs";
import { receiptKey, rewardVerifier } from "./verification.mjs";
import { admobVerifier, transactionKey } from "./admob.mjs";
import { devDiagnostics, diagnosticReason, qualificationDiagnostics } from "./diagnostics.mjs";
import { isAdMobSecretDiagnostic, runAdMobSecretDiagnostic } from "./claim-secret.mjs";
import { activeReview, isReviewer, reviewCondition, reviewKey, reviewMode } from "./review-access.mjs";
import { rewardQualification, requireQualificationIdentity, qualificationKey, requireQualificationSession, qualificationWrite } from "./qualification.mjs";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME;
const verifier = rewardVerifier(process.env.ENVIRONMENT_NAME, process.env.DEV_REWARDED_ADS_ENABLED);
const admob = admobVerifier(process.env);
const log = devDiagnostics(process.env.ENVIRONMENT_NAME);
const qualification = rewardQualification(process.env);
const qualificationLog = qualificationDiagnostics(process.env.ENVIRONMENT_NAME);
const read = async key => (await client.send(new GetItemCommand({ TableName: TABLE_NAME, Key: key, ConsistentRead: true }))).Item;

const reviewing = reviewMode(process.env);
const readReview = async () => activeReview(await read(reviewKey));

export const handler = async event => {
    if (isAdMobSecretDiagnostic(event)) return runAdMobSecretDiagnostic(process.env);
    const method = event.requestContext?.http?.method;
    const callback = event.rawPath === "/webhooks/admob/reward";
    const preparing = event.rawPath === "/ads/reward/prepare" && method === "POST";
    let userId = authSubject(event);
    if (!callback && !userId) {
        if (preparing) log("reward_prepare.failed", { reason: "UNAUTHORIZED" });
        return unauthorized();
    }
    try {
        if (callback && method !== "GET") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Use GET.");
        const verified = callback ? await admob.verifyCallback(event.rawQueryString, new Date(), readReview) : null;
        if (verified?.probe) return jsonResponse(200, { received: true });
        if (verified) userId = verified.userId;
        // The callback's authenticated claim supplies identity; no request header/JWT can override it.
        const playerEvent = callback ? { requestContext: { authorizer: { jwt: { claims: { sub: userId } } } } } : event;
        if (!preparing && !["GET", "POST"].includes(method)) throw new ApiError(405, "METHOD_NOT_ALLOWED", "Unsupported ad operation.");
        let eventId = verified?.eventId ?? event.queryStringParameters?.claimId;
        let provider = callback || event.queryStringParameters?.provider === "ADMOB" || eventId?.startsWith("adm:") ? "ADMOB" : "DEV_TEST", platform;
        if (method === "POST") {
            const body = validateBodyFields(parseJsonBody(event), preparing ? ["provider", "platform"] : ["providerEventId", "rewardType"]);
            if (preparing && Object.keys(body).length) {
                if (body.provider !== "ADMOB" || !["IOS", "ANDROID"].includes(body.platform)) throw validationError("Invalid ad provider/platform.");
                provider = "ADMOB"; platform = body.platform;
            }
            if (!preparing) {
                eventId = requiredString(body, "providerEventId", 160);
                if (body.rewardType !== "COINS") throw validationError("rewardType must be COINS.");
            }
        }
        if (provider === "ADMOB") requireQualificationIdentity(qualification, userId);
        for (let attempt = 0; attempt < 3; attempt++) {
            const review = reviewing && provider === "ADMOB" && isReviewer(userId) ? await readReview() : undefined;
            const session = provider === "ADMOB" && qualification.enabled
                ? requireQualificationSession(qualification, await read(qualificationKey(qualification)), new Date()) : undefined;
            if (reviewing && provider === "ADMOB" && preparing && (!review || platform !== "IOS")) {
                throw new ApiError(503, "AD_PROVIDER_UNAVAILABLE", "Rewarded ads are unavailable.");
            }
            const { profile } = callback ? await requireActivePlayer(playerEvent, client, TABLE_NAME, GetItemCommand)
                : await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand);
            if (profile.onboardingCompleted?.BOOL !== true) throw new ApiError(403, "ONBOARDING_REQUIRED", "Finish onboarding before using rewarded ads.");
            const now = new Date(), timeZone = "UTC", date = now.toISOString().slice(0, 10);
            const entitlement = await read({ PK: { S: `USER#${userId}` }, SK: { S: "ENTITLEMENTS" } });
            const record = entitlementFromItem(entitlement);
            // A successful empty read is the existing default Free account. Reject malformed records.
            const expiry = entitlement?.expiresAt;
            if (entitlement !== undefined && (!record || entitlement.PK?.S !== `USER#${userId}` || entitlement.SK?.S !== "ENTITLEMENTS"
                || !(record.plan === "FREE" && ["FREE", "EXPIRED"].includes(record.subscriptionStatus)
                    || record.plan === "PREMIUM" && ["ACTIVE", "CANCELED", "GRACE_PERIOD", "EXPIRED"].includes(record.subscriptionStatus))
                || (record.subscriptionStatus === "CANCELED" && !record.expiresAt)
                || (expiry && !expiry.NULL && (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(expiry.S)
                    || !Number.isFinite(Date.parse(expiry.S)) || new Date(expiry.S.slice(0, 10)).toISOString().slice(0, 10) !== expiry.S.slice(0, 10))))) {
                throw new ApiError(503, "ENTITLEMENTS_UNAVAILABLE", "Cannot verify your plan.");
            }
            if ((review && !record) || !shouldShowAds(effectiveEntitlement(record, now))) {
                throw new ApiError(403, "REWARDED_AD_FREE_ONLY", "Rewarded ads are available only on the Free Plan.");
            }
            const daily = await read(dailyRewardKey(userId, date));
            const status = rewardStatus(profile, daily, date, timeZone, provider === "ADMOB" ? await admob.isAvailable(userId, session, now, review) : verifier.available);
            if (method === "GET" && !callback) {
                if (!eventId) {
                    if (provider === "ADMOB" && status.available && !session) {
                        const current = await read(attemptKey(userId));
                        if (current?.expiresAt?.S > now.toISOString() && current.status?.S === "READY") {
                            status.pendingClaimId = current.event.S;
                        } else if (current?.status?.S === "GRANTED" && current.expiresAt.S > now.toISOString()) {
                            status.lastGrantId = current.event.S;
                        }
                    }
                    return jsonResponse(200, status);
                }
                const receipt = await admob.claim(userId, eventId, await read(receiptKey(userId, eventId)), now, undefined, session, review);
                // A callback may have committed between the profile and receipt reads.
                if (receipt.status.S === "GRANTED") {
                    const fresh = await requireActivePlayer(event, client, TABLE_NAME, GetItemCommand);
                    Object.assign(status, rewardStatus(fresh.profile, await read(dailyRewardKey(userId, date)), date, timeZone, status.available));
                }
                return jsonResponse(200, { ...status, claimStatus: receipt.status.S,
                    ...(receipt.status.S === "GRANTED" ? { duplicate: false, originalGrantDate: receipt.grantDate.S } : {}) });
            }
            if (preparing) {
                if (!status.rewardedAdsRemainingToday) throw new ApiError(429, "AD_DAILY_LIMIT", "Daily ad rewards claimed.", status);
                const prepared = provider === "ADMOB" ? await admob.prepare(userId, now, platform, session, review) : verifier.prepare(userId, now);
                const transaction = { TransactItems: [
                    entitlementCondition(TABLE_NAME, userId, entitlement),
                    { ConditionCheck: { TableName: TABLE_NAME, Key: { PK: { S: `USER#${userId}` }, SK: { S: "PROFILE" } },
                        ConditionExpression: "attribute_exists(PK) AND #onboarded = :yes",
                        ExpressionAttributeNames: { "#onboarded": "onboardingCompleted" }, ExpressionAttributeValues: { ":yes": { BOOL: true } } } },
                    { Put: { TableName: TABLE_NAME, Item: prepared.item,
                        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)" } }
                ] };
                if (provider === "ADMOB" && !session) transaction.TransactItems.push(...reserveAttempt(TABLE_NAME, userId, prepared, now, daily, status));
                if (review) transaction.TransactItems.push(reviewCondition(TABLE_NAME, review, userId));
                if (session) transaction.TransactItems.push(qualificationWrite(TABLE_NAME, qualification, session, prepared.item.SK.S, new Date(), true));
                try { await client.send(new TransactWriteItemsCommand(transaction)); }
                catch (error) {
                    if (provider === "ADMOB" && ["TransactionCanceledException", "TransactionConflictException"].includes(error.name)) {
                        throw new ApiError(409, "AD_REWARD_CONFLICT", "Reward preparation conflicted. Check availability before retrying.");
                    }
                    throw error;
                }
                log("reward_prepare.success");
                return jsonResponse(201, { providerEventId: prepared.eventId, devSimulation: provider !== "ADMOB",
                    ...(provider === "ADMOB" ? { rewardCoins: status.rewardCoins, binding: prepared.binding, adUnitId: prepared.adUnitId } : {}) });
            }
            // An authenticated client can only claim DEV simulations, never an AdMob receipt.
            const receipt = callback ? await admob.claim(userId, eventId, await read(receiptKey(userId, eventId)), now, verified.adUnit, session, review)
                : verifier.verify({ userId, eventId, receipt: await read(receiptKey(userId, eventId)), now });
            if (callback && verified.adUnit !== receipt.adUnitId.S && verified.adUnit !== receipt.adUnitId.S.split("/")[1]) {
                log("admob_ssv.claim_rejected", { stage: "ad-unit", reason: "CLAIM_AD_UNIT_INVALID" });
                throw new ApiError(403, "AD_COMPLETION_UNVERIFIED", "Unexpected rewarded ad unit.");
            }
            const marker = callback && await read(transactionKey(verified.transactionId));
            if (marker) {
                if (marker.claimHash?.S !== receipt.SK.S || receipt.status.S !== "GRANTED") {
                    throw new ApiError(403, "AD_COMPLETION_UNVERIFIED", "Transaction does not match this attempt.");
                }
                if (session) qualificationLog("DUPLICATE");
                log("reward_transaction.duplicate", { remaining: status.rewardedAdsRemainingToday });
                return jsonResponse(200, { received: true, duplicate: true });
            }
            if (receipt.status.S === "GRANTED") {
                if (callback) throw new ApiError(403, "AD_COMPLETION_UNVERIFIED", "Attempt already consumed.");
                log("reward_transaction.duplicate", { remaining: status.rewardedAdsRemainingToday });
                return jsonResponse(200, { ...status, duplicate: true, originalGrantDate: receipt.grantDate.S });
            }
            if (!status.rewardedAdsRemainingToday) {
                log("reward_transaction.failed", { reason: "AD_DAILY_LIMIT", remaining: 0 });
                throw new ApiError(429, "AD_DAILY_LIMIT", "Daily ad rewards claimed.", status);
            }
            const settlement = new Date();
            if (settlement.toISOString().slice(0, 10) !== date) continue;
            try {
                const transaction = rewardTransaction({ tableName: TABLE_NAME, userId, profile, entitlement, receipt, daily, status, now: settlement });
                if (callback && !session) transaction.TransactItems.push(settleAttempt(TABLE_NAME, userId, receipt, settlement));
                if (callback) transaction.TransactItems.push({ Put: { TableName: TABLE_NAME,
                    Item: { ...transactionKey(verified.transactionId), claimHash: { S: receipt.SK.S }, grantedAt: { S: now.toISOString() } },
                    ConditionExpression: "attribute_not_exists(PK)" } });
                if (review) transaction.TransactItems.push(reviewCondition(TABLE_NAME, review, userId));
                if (session) transaction.TransactItems.push(qualificationWrite(TABLE_NAME, qualification, session, receipt.SK.S, new Date()));
                await client.send(new TransactWriteItemsCommand(transaction));
                if (session) qualificationLog("GRANTED");
                log("reward_transaction.success", { remaining: status.rewardedAdsRemainingToday - 1 });
                return jsonResponse(200, { ...status, coins: status.coins + status.rewardCoins,
                    rewardedAdsUsedToday: status.rewardedAdsUsedToday + 1,
                    rewardedAdsRemainingToday: status.rewardedAdsRemainingToday - 1, duplicate: false });
            } catch (error) {
                log("reward_transaction.failed", { reason: diagnosticReason(error), remaining: status.rewardedAdsRemainingToday });
                if (!["TransactionCanceledException", "TransactionConflictException"].includes(error.name)) throw error;
                // Re-read the durable receipt first on retry: a lost/duplicate success cannot grant twice.
            }
        }
        throw new ApiError(409, "AD_REWARD_CONFLICT", "Reward confirmation conflicted. Retry the same ad completion.");
    } catch (error) {
        if (qualification.enabled || !qualification.valid) qualificationLog("DENIED");
        if (preparing) log("reward_prepare.failed", { reason: diagnosticReason(error) });
        // Signature/claim rejections already have one specific diagnostic; don't duplicate it.
        if (callback && error.code !== "AD_COMPLETION_UNVERIFIED") log("admob_ssv.failed", { reason: diagnosticReason(error) });
        return handleApiError(error, "Rewarded ad request failed");
    }
};
