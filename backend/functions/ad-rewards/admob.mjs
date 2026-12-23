import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { ApiError } from "/opt/nodejs/http.mjs";
import { REWARDED_AD_COINS } from "./logic.mjs";
import { receiptKey } from "./verification.mjs";
import { devDiagnostics, ssvDiagnostics } from "./diagnostics.mjs";
import { getAdMobClaimKey, validClaimKey } from "./claim-secret.mjs";
import { activeReview, reviewBinding, reviewMode } from "./review-access.mjs";
import { rewardQualification, requireQualificationIdentity, requireQualificationSession } from "./qualification.mjs";

const reject = () => new ApiError(403, "AD_COMPLETION_UNVERIFIED", "The rewarded ad completion could not be verified.");
const unavailable = () => new ApiError(503, "AD_PROVIDER_UNAVAILABLE", "Rewarded ads are unavailable.");
const GOOGLE_KEYS = "https://www.gstatic.com/admob/reward/verifier-keys.json";
export const transactionKey = id => ({ PK: { S: `AD_TRANSACTION#${createHash("sha256").update(id).digest("hex")}` }, SK: { S: "GRANTED" } });

export function admobVerifier(env, request = fetch) {
    const log = devDiagnostics(env.ENVIRONMENT_NAME);
    const diagnose = ssvDiagnostics(env.ENVIRONMENT_NAME);
    const units = { IOS: env.ADMOB_IOS_REWARDED_UNIT_ID, ANDROID: env.ADMOB_ANDROID_REWARDED_UNIT_ID };
    const allowedUnits = Object.values(units).filter(v => /^ca-app-pub-\d+\/\d+$/.test(v ?? ""));
    const ssvEnabled = env.ADMOB_SSV_ENABLED === "true" && allowedUnits.length > 0;
    const qualification = rewardQualification(env);
    const reviewing = reviewMode(env);
    // Old public verifiers must also reject review tickets after a code rollback.
    const claimContext = Buffer.from(reviewing ? "EVRENTHIA_APP_REVIEW_COINS_V1" : "EVRENTHIA_ADMOB_COINS_V1");
    const rewardsEnabled = ssvEnabled && qualification.valid
        && (qualification.enabled || (env.ENVIRONMENT_NAME === "dev" && env.DEV_REWARDED_ADS_ENABLED === "true")
            || (env.ENVIRONMENT_NAME === "prod" && env.ADMOB_LIVE_ENABLED === "true"));
    const claimKey = async () => {
        // An ARN takes precedence. Never fall back to an environment key on a secret-fetch failure.
        const key = env.ADMOB_CLAIM_SECRET_ARN ? await getAdMobClaimKey(env.ADMOB_CLAIM_SECRET_ARN) : env.ADMOB_CLAIM_SECRET;
        if (!validClaimKey(key)) throw unavailable();
        return Buffer.from(key, "base64");
    };
    let keys = new Map(), fetchedAt = 0, fetching;
    const requireAvailable = async review => {
        if (!rewardsEnabled && !(reviewing && activeReview(review))) throw unavailable();
        const secret = await claimKey();
        if (reviewing && !activeReview(review)) throw unavailable();
        return secret;
    };
    const decodeClaim = async (eventId, callback, review) => {
        const secret = await requireAvailable(review);
        let reason = "CLAIM_FORMAT_INVALID";
        try {
            if (typeof eventId !== "string" || !/^adm:[A-Za-z0-9_-]{40,1000}$/.test(eventId)) throw reject();
            reason = "CLAIM_AUTH_FAILED";
            const bytes = Buffer.from(eventId.slice(4), "base64url");
            const decipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
            decipher.setAAD(claimContext);
            decipher.setAuthTag(bytes.subarray(12, 28));
            const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
            reason = "CLAIM_JSON_INVALID";
            const claim = JSON.parse(plaintext);
            reason = "CLAIM_REQUIRED_FIELD_MISSING";
            const required = typeof claim?.userId === "string" && Boolean(claim.userId) && typeof claim?.binding === "string";
            if (!required) throw reject();
            reason = "CLAIM_TIMESTAMP_INVALID";
            if (!Number.isSafeInteger(claim.expires)) throw reject();
            reason = "CLAIM_QUALIFICATION_INVALID";
            requireQualificationIdentity(qualification, claim.userId);
            if (qualification.enabled ? claim.qualificationSessionId !== qualification.sessionId
                || typeof claim.qualificationExpiresAt !== "string"
                : claim.qualificationSessionId !== undefined || claim.qualificationExpiresAt !== undefined) throw reject();
            if (reviewing ? claim.userId !== review.subject.S || claim.review !== reviewBinding(review)
                || claim.expires > Date.parse(review.expiresAt.S) : claim.review !== undefined) throw reject();
            return claim;
        } catch {
            if (callback) log("admob_ssv.claim_rejected", { stage: "decode", reason });
            throw reject();
        }
    };
    return {
        async isAvailable(userId, session, now = new Date(), review) {
            if (reviewing) {
                if (!activeReview(review) || review.subject.S !== userId) return false;
                await requireAvailable(review);
                return true;
            }
            if (!rewardsEnabled) return false;
            requireQualificationIdentity(qualification, userId);
            if (qualification.enabled) {
                requireQualificationSession(qualification, session, now);
                if (session.remainingGrants.N !== "1" || session.issuedClaimHash !== undefined) return false;
            }
            // Preserve the legacy missing-key status response during staged deployment.
            if (!env.ADMOB_CLAIM_SECRET_ARN && !validClaimKey(env.ADMOB_CLAIM_SECRET)) return false;
            await claimKey();
            return true;
        },
        async prepare(userId, now, platform, session, review) {
            if (reviewing && (platform !== "IOS" || !activeReview(review) || review.subject.S !== userId)) throw unavailable();
            requireQualificationIdentity(qualification, userId);
            if (qualification.enabled) {
                requireQualificationSession(qualification, session, now);
                if (platform !== "IOS" || session.remainingGrants.N !== "1" || session.issuedClaimHash !== undefined) throw reject();
            }
            const secret = await requireAvailable(review);
            const unit = units[platform];
            if (!/^ca-app-pub-\d+\/\d+$/.test(unit ?? "")) throw unavailable();
            const expires = Math.min(now.getTime() + 10 * 60_000, qualification.enabled ? Date.parse(session.expiresAt.S)
                : reviewing ? Date.parse(review.expiresAt.S) : Infinity);
            const binding = randomUUID(), iv = randomBytes(12);
            const scopeFields = qualification.enabled ? { qualificationSessionId: qualification.sessionId,
                qualificationExpiresAt: session.expiresAt.S } : reviewing ? { review: reviewBinding(review) } : {};
            const cipher = createCipheriv("aes-256-gcm", secret, iv);
            cipher.setAAD(claimContext);
            const encrypted = Buffer.concat([cipher.update(JSON.stringify({ userId, binding, expires, ...scopeFields })), cipher.final()]);
            const eventId = `adm:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url")}`;
            return { eventId, binding, adUnitId: unit, item: { ...receiptKey(userId, eventId), providerEventId: { S: eventId },
                rewardCoins: { N: String(REWARDED_AD_COINS) }, provider: { S: "ADMOB" }, binding: { S: binding }, adUnitId: { S: unit }, status: { S: "READY" },
                expiresAt: { S: new Date(expires).toISOString() }, ...(qualification.enabled ? {
                    qualificationSessionId: { S: qualification.sessionId }, qualificationExpiresAt: session.expiresAt } : {}) } };
        },
        async claim(userId, eventId, receipt, now, callbackAdUnit, session, review) {
            const claim = await decodeClaim(eventId, callbackAdUnit !== undefined, review);
            requireQualificationIdentity(qualification, userId);
            if (qualification.enabled) {
                requireQualificationSession(qualification, session, now);
                if (session.issuedClaimHash?.S !== receipt?.SK?.S || claim.qualificationExpiresAt !== session.expiresAt.S
                    || receipt?.qualificationSessionId?.S !== qualification.sessionId
                    || receipt?.qualificationExpiresAt?.S !== session.expiresAt.S) throw reject();
            }
            const valid = !(claim.userId !== userId || receipt?.PK?.S !== `USER#${userId}` || receipt?.providerEventId?.S !== eventId
                || receipt?.rewardCoins?.N !== String(REWARDED_AD_COINS) || receipt?.provider?.S !== "ADMOB" || receipt?.binding?.S !== claim.binding
                || !["READY", "GRANTED"].includes(receipt.status?.S)
                || (receipt.status.S !== "GRANTED" && !(claim.expires > now.getTime() && Date.parse(receipt.expiresAt?.S) > now.getTime())));
            if (!valid && callbackAdUnit !== undefined) {
                log("admob_ssv.claim_rejected", { stage: "receipt", reason:
                    claim.userId !== userId ? "CLAIM_USER_INVALID" : !receipt ? "CLAIM_RECEIPT_MISSING"
                    : receipt.PK?.S !== `USER#${userId}` ? "CLAIM_USER_INVALID"
                    : receipt.providerEventId?.S !== eventId ? "CLAIM_EVENT_INVALID"
                    : receipt.provider?.S !== "ADMOB" ? "CLAIM_PROVIDER_INVALID"
                    : receipt.binding?.S !== claim.binding ? "CLAIM_BINDING_INVALID"
                    : !["READY", "GRANTED"].includes(receipt.status?.S) ? "CLAIM_STATUS_INVALID" : "CLAIM_EXPIRED" });
            }
            if (!valid) throw reject();
            return receipt;
        },
        async verifyCallback(rawQuery, now, readReview) {
            let signatureVerified = false, reason = "PROVIDER_UNAVAILABLE";
            try {
                // Signed URL probes need no claim key or live rewards. Claims still require available below.
                if (!ssvEnabled) throw unavailable();
                reason = "CALLBACK_FORMAT_INVALID";
                if (typeof rawQuery !== "string" || rawQuery.length > 5000) throw reject();
                // Match Google's URI.getQuery(): percent-decode once, preserving order and literal '+'.
                let decodedQuery;
                try { decodedQuery = decodeURIComponent(rawQuery); } catch { throw reject(); }
                reason = "CALLBACK_ORDER_INVALID";
                const signatureIndex = decodedQuery.indexOf("&signature=");
                if (signatureIndex <= 0) throw reject();
                const signedContent = Buffer.from(decodedQuery.slice(0, signatureIndex), "utf8");
                // The signature is already percent-decoded; signature/key_id must be the final two parameters.
                reason = "SIGNATURE_FORMAT_INVALID";
                const match = decodedQuery.slice(signatureIndex + 1).match(/^signature=([A-Za-z0-9_=-]+)&key_id=(\d+)$/);
                if (!match) throw reject();
                const parameters = new URLSearchParams(rawQuery);
                reason = "DUPLICATE_PARAMETERS";
                if ([...parameters.keys()].some((k, i, all) => all.indexOf(k) !== i)) throw reject();
                reason = "MISSING_REWARD_FIELDS";
                for (const field of ["ad_network", "ad_unit", "reward_amount", "reward_item", "timestamp", "transaction_id"]) {
                    if (!parameters.get(field)) throw reject();
                }
                if (!/^\d{13}$/.test(parameters.get("timestamp"))) throw reject();
                const timestamp = Number(parameters.get("timestamp"));
                reason = "TIMESTAMP_INVALID";
                if (!Number.isSafeInteger(timestamp) || timestamp > now.getTime() + 60_000 || timestamp < now.getTime() - 10 * 60_000) throw reject();
                const keyId = match[2];
                reason = "KEYS_UNAVAILABLE";
                if (now.getTime() - fetchedAt >= 6 * 60 * 60_000 || (!keys.has(keyId) && now.getTime() - fetchedAt > 60_000)) {
                    if (!fetching) fetching = (async () => {
                        try {
                            const response = await request(GOOGLE_KEYS, { signal: AbortSignal.timeout(4000), redirect: "error" });
                            if (!response.ok) throw unavailable();
                            const data = await response.json();
                            if (!Array.isArray(data.keys) || data.keys.length > 20) throw unavailable();
                            const updated = new Map();
                            for (const entry of data.keys) {
                                const key = createPublicKey(entry.pem);
                                if (key.asymmetricKeyType !== "ec") throw unavailable();
                                updated.set(String(entry.keyId), key);
                            }
                            keys = updated; fetchedAt = now.getTime();
                        } catch { throw unavailable(); }
                        finally { fetching = undefined; }
                    })();
                    await fetching;
                }
                const publicKey = keys.get(keyId);
                reason = "KEY_ID_UNKNOWN";
                if (!publicKey) throw reject();
                let valid = false;
                reason = "ECDSA_INVALID";
                try {
                    const signature = Buffer.from(match[1], "base64url");
                    valid = verify("sha256", signedContent, { key: publicKey, dsaEncoding: "der" }, signature);
                } catch { /* Invalid signature. */ }
                if (!valid) throw reject();
                signatureVerified = true;
                const eventId = parameters.get("custom_data");
                // Only absent/empty claim data is a signed probe; non-empty invalid claims still fail closed.
                if (eventId === null || eventId === "") {
                    const adUnit = parameters.get("ad_unit");
                    // Google's signed URL test can use a sample numeric unit/reward, not our production contract.
                    // This no-claim acknowledgement never reaches reward validation or player state.
                    reason = !/^\d{1,30}$/.test(adUnit) && !allowedUnits.includes(adUnit) ? "PROBE_AD_UNIT_INVALID"
                        : !/^[1-9]\d{0,8}$/.test(parameters.get("reward_amount")) ? "PROBE_REWARD_AMOUNT_INVALID"
                        : !parameters.get("reward_item").trim() || parameters.get("reward_item").length > 100 ? "PROBE_REWARD_ITEM_INVALID"
                        : parameters.get("transaction_id").length > 200 ? "PROBE_TRANSACTION_ID_INVALID" : null;
                    if (reason) throw reject();
                    diagnose("PROBE_ACCEPTED", true);
                    return { probe: true }; // Handler returns before any player/receipt/transaction read or write.
                }
                reason = rewardsEnabled ? "CLAIM_VALIDATION_FAILED" : "REWARDING_DISABLED";
                const claim = await decodeClaim(eventId, true, reviewing ? await readReview() : undefined);
                const bindingValid = parameters.get("user_id") === claim.binding;
                const rewardAmountValid = parameters.get("reward_amount") === String(REWARDED_AD_COINS), rewardItemValid = parameters.get("reward_item") === "coins";
                const transactionIdValid = /^[A-Za-z0-9_.:-]{1,200}$/.test(parameters.get("transaction_id"));
                const claimReason = !bindingValid ? "CLAIM_BINDING_INVALID" : !rewardAmountValid ? "REWARD_AMOUNT_INVALID"
                    : !rewardItemValid ? "REWARD_ITEM_INVALID" : !transactionIdValid ? "TRANSACTION_ID_INVALID" : null;
                if (claimReason) {
                    reason = claimReason;
                    log("admob_ssv.claim_rejected", { stage: "callback", reason: claimReason });
                    throw reject();
                }
                return { userId: claim.userId, eventId, adUnit: parameters.get("ad_unit"), transactionId: parameters.get("transaction_id") };
            } catch (error) {
                diagnose(reason, signatureVerified);
                if (!signatureVerified) log("admob_ssv.signature_failed", { reason });
                throw error;
            }
        }
    };
}
