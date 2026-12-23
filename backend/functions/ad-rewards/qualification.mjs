import { ApiError } from "/opt/nodejs/http.mjs";
import { validClaimSecretArn } from "./claim-secret.mjs";

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const denied = () => new ApiError(403, "AD_QUALIFICATION_UNAVAILABLE", "Reward qualification is unavailable.");
const isoTime = value => {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
};
const receiptHash = value => typeof value === "string" && /^AD_RECEIPT#[a-f0-9]{64}$/.test(value);

/** Server configuration only. Never infer qualification from a client, provider probe or billing state. */
export function rewardQualification(env) {
    const flag = env.ADMOB_CONTROLLED_TEST_ENABLED ?? "false", enabled = flag === "true";
    const userId = env.ADMOB_CONTROLLED_TEST_USER_ID, sessionId = env.ADMOB_CONTROLLED_TEST_SESSION_ID;
    const unit = env.ADMOB_IOS_REWARDED_UNIT_ID;
    const valid = flag === "false" || (enabled && env.ENVIRONMENT_NAME === "prod" && env.ADMOB_LIVE_ENABLED === "false"
        && env.ADMOB_SSV_ENABLED === "true" && validClaimSecretArn(env.ADMOB_CLAIM_SECRET_ARN)
        && uuid(userId) && uuid(sessionId) && /^ca-app-pub-9453537141674066\/\d{10}$/.test(unit ?? ""));
    return { enabled, valid, userId, sessionId, unit };
}

export function requireQualificationIdentity(config, userId) {
    if (!config.valid || (config.enabled && userId !== config.userId)) throw denied();
}

export const qualificationKey = config => ({ PK: { S: `USER#${config.userId}` }, SK: { S: `AD_TEST_SESSION#${config.sessionId}` } });

/** Strong reads are necessary, but only the transaction condition below closes the kill/credit race. */
export function requireQualificationSession(config, item, now) {
    requireQualificationIdentity(config, config.userId);
    const starts = isoTime(item?.startsAt?.S), ends = isoTime(item?.expiresAt?.S), time = now.getTime();
    if (!config.enabled || item?.PK?.S !== qualificationKey(config).PK.S || item?.SK?.S !== qualificationKey(config).SK.S
        || item?.subject?.S !== config.userId || item?.sessionId?.S !== config.sessionId || item?.adUnitId?.S !== config.unit
        || item?.enabled?.BOOL !== true || item.closed !== undefined || !Number.isFinite(time)
        || !(starts <= time && time < ends && ends - starts > 0 && ends - starts <= 15 * 60_000)
        || !["0", "1"].includes(item?.remainingGrants?.N)
        || (item.issuedClaimHash !== undefined && !receiptHash(item.issuedClaimHash?.S))
        || (item.remainingGrants.N === "0" && !receiptHash(item.issuedClaimHash?.S))) throw denied();
    return item;
}

/** One issuance reservation and one successful credit; neither operation can create a control item. */
export function qualificationWrite(tableName, config, session, claimHash, now, reserve = false) {
    requireQualificationSession(config, session, now);
    if (!receiptHash(claimHash) || session.remainingGrants.N !== "1"
        || (reserve ? session.issuedClaimHash !== undefined : session.issuedClaimHash?.S !== claimHash)) throw denied();
    return { Update: { TableName: tableName, Key: qualificationKey(config),
        UpdateExpression: reserve ? "SET #issued = :claim" : "SET #remaining = :zero",
        ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(#closed) AND #enabled = :on"
            + " AND #subject = :subject AND #session = :session AND #unit = :unit"
            + " AND #starts = :starts AND #ends = :ends AND #starts <= :now AND #ends > :now AND #remaining = :one"
            + (reserve ? " AND attribute_not_exists(#issued)" : " AND #issued = :claim"),
        ExpressionAttributeNames: { "#closed": "closed", "#enabled": "enabled", "#subject": "subject", "#session": "sessionId",
            "#unit": "adUnitId", "#starts": "startsAt", "#ends": "expiresAt", "#remaining": "remainingGrants", "#issued": "issuedClaimHash" },
        ExpressionAttributeValues: { ":on": { BOOL: true }, ":subject": { S: config.userId }, ":session": { S: config.sessionId },
            ":unit": { S: config.unit }, ":starts": session.startsAt, ":ends": session.expiresAt,
            ":now": { S: now.toISOString() }, ":one": { N: "1" }, ":claim": { S: claimHash },
            ...(reserve ? {} : { ":zero": { N: "0" } }) } } };
}
