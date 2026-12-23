import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { ApiError } from "/opt/nodejs/http.mjs";

const client = new SecretsManagerClient({ maxAttempts: 1 });
const unavailable = () => new ApiError(503, "AD_PROVIDER_UNAVAILABLE", "Rewarded ads are unavailable.");
export const validClaimSecretArn = arn => typeof arn === "string"
    && /^arn:(aws|aws-us-gov|aws-cn):secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/.test(arn);
export const validClaimKey = key => typeof key === "string" && /^[A-Za-z0-9+/]{43}=$/.test(key)
    && Buffer.from(key, "base64").length === 32 && Buffer.from(key, "base64").toString("base64") === key;
let cached, pending;

async function fetchClaimKey(arn, signal) {
    try {
        const timeout = AbortSignal.timeout(2_000);
        const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const result = await client.send(new GetSecretValueCommand({ SecretId: arn, VersionStage: "AWSCURRENT" }), { abortSignal });
        if (result?.ARN !== arn || typeof result.SecretString !== "string" || result.SecretBinary != null) throw unavailable();
        const secret = JSON.parse(result.SecretString);
        if (!secret || Array.isArray(secret) || !validClaimKey(secret.claimKey) || abortSignal.aborted) throw unavailable();
        return secret.claimKey;
    } catch { throw unavailable(); } // Never log AWS errors, SecretString, or JSON parse details.
}

/** Diagnostics force a new SDK read; ordinary callers keep the validated warm cache/coalescing. */
export async function getAdMobClaimKey(arn, signal, { fresh = false } = {}) {
    if (!validClaimSecretArn(arn) || signal?.aborted) throw unavailable();
    if (fresh) return fetchClaimKey(arn, signal);
    if (cached?.arn === arn && cached.expiresAt > Date.now()) return cached.key;
    if (pending?.arn === arn) return pending.promise;
    const entry = { arn };
    pending = entry;
    entry.promise = (async () => {
        try {
            const key = await fetchClaimKey(arn, signal);
            if (pending === entry) cached = { arn, key, expiresAt: Date.now() + 5 * 60_000 };
            return key;
        }
        finally { if (pending === entry) pending = undefined; }
    })();
    return entry.promise;
}

// API Gateway always supplies an HTTP envelope; a body/query/header cannot select this operation.
export const isAdMobSecretDiagnostic = event => event !== null && typeof event === "object" && !Array.isArray(event)
    && Object.keys(event).length === 1 && event.operation === "admob-secret-read-check";

/** Only the Lambda Invoke IAM boundary exposes this operation. No DynamoDB client or player access. */
export async function runAdMobSecretDiagnostic(env) {
    if (env.ENVIRONMENT_NAME !== "prod" || env.ADMOB_SECRET_DIAGNOSTIC_ENABLED !== "true"
        || env.ADMOB_LIVE_ENABLED !== "false" || (env.ADMOB_CONTROLLED_TEST_ENABLED ?? "false") !== "false") {
        return { ok: false, code: "AD_SECRET_DIAGNOSTIC_DISABLED" };
    }
    try {
        await getAdMobClaimKey(env.ADMOB_CLAIM_SECRET_ARN, undefined, { fresh: true });
        return { ok: true, code: "AD_SECRET_READ_OK" };
    } catch { return { ok: false, code: "AD_SECRET_READ_FAILED" }; }
}
