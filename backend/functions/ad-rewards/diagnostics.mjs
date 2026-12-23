/** Only pass constructed metadata here, never events, records, query values or Error objects. */
export const devDiagnostics = environment => (event, fields = {}) => {
    if (environment === "dev") console.info({ event, ...fields });
};

const ssvReasons = new Set(["PROBE_ACCEPTED", "PROVIDER_UNAVAILABLE", "CALLBACK_FORMAT_INVALID", "CALLBACK_ORDER_INVALID",
    "SIGNATURE_FORMAT_INVALID", "DUPLICATE_PARAMETERS", "MISSING_REWARD_FIELDS", "TIMESTAMP_INVALID", "KEYS_UNAVAILABLE",
    "KEY_ID_UNKNOWN", "ECDSA_INVALID", "PROBE_AD_UNIT_INVALID", "PROBE_REWARD_AMOUNT_INVALID", "PROBE_REWARD_ITEM_INVALID",
    "PROBE_TRANSACTION_ID_INVALID", "REWARDING_DISABLED", "CLAIM_VALIDATION_FAILED", "CLAIM_BINDING_INVALID",
    "REWARD_AMOUNT_INVALID", "REWARD_ITEM_INVALID", "TRANSACTION_ID_INVALID"]);

/** Fixed reason/boolean only. Never accept request metadata, Error objects or callback values. */
export const ssvDiagnostics = environment => (reason, signatureVerified) => {
    if (environment !== "prod") return;
    const record = { event: "admob_ssv.verification", reason: ssvReasons.has(reason) ? reason : "INTERNAL_ERROR",
        signature_verified: signatureVerified === true };
    if (record.reason === "PROBE_ACCEPTED") console.info(record);
    else console.warn(record);
};

const safeReasons = new Set([
    "UNAUTHORIZED", "ACCOUNT_NOT_FOUND", "ONBOARDING_REQUIRED", "REWARDED_AD_FREE_ONLY",
    "METHOD_NOT_ALLOWED", "VALIDATION_ERROR", "AD_PROVIDER_UNAVAILABLE", "AD_COMPLETION_UNVERIFIED",
    "AD_DAILY_LIMIT", "AD_REWARD_CONFLICT", "AD_QUALIFICATION_UNAVAILABLE", "TransactionCanceledException", "TransactionConflictException",
    "ProvisionedThroughputExceededException", "ThrottlingException"
]);
export const diagnosticReason = error => safeReasons.has(error?.code) ? error.code
    : safeReasons.has(error?.name) ? error.name : "INTERNAL_ERROR";

/** Fixed outcomes only: no account, session, claim, transaction or SDK details. */
export const qualificationDiagnostics = environment => outcome => {
    if (environment === "prod") console.info({ event: "admob_qualification", outcome:
        ["GRANTED", "DUPLICATE", "DENIED"].includes(outcome) ? outcome : "DENIED" });
};
