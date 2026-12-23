import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { ApiError } from "/opt/nodejs/http.mjs";

const client = new SecretsManagerClient({ maxAttempts: 1 });
const unavailable = () => new ApiError(503, "BILLING_UNAVAILABLE", "Store verification is unavailable. Please retry.");
export const validV1SecretArn = arn => typeof arn === "string"
    && /^arn:(aws|aws-us-gov|aws-cn):secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/.test(arn);
let cached, pending;

/** Cache only validated AWSCURRENT credentials in warm-process memory; never serve an expired entry on failure. */
export async function getRevenueCatV1Key(arn, signal) {
    if (!validV1SecretArn(arn) || signal?.aborted) throw unavailable();
    if (cached?.arn === arn && cached.expiresAt > Date.now()) return cached.key;
    if (pending?.arn === arn) return pending.promise;
    const entry = { arn };
    pending = entry;
    entry.promise = (async () => {
        try {
            const timeout = AbortSignal.timeout(3_000);
            const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
            const result = await client.send(new GetSecretValueCommand({ SecretId: arn, VersionStage: "AWSCURRENT" }), { abortSignal });
            if (result?.ARN !== arn || typeof result.SecretString !== "string" || result.SecretBinary != null) throw unavailable();
            const secret = JSON.parse(result.SecretString);
            if (!secret || Array.isArray(secret) || typeof secret.apiKey !== "string"
                || !/^sk_[A-Za-z0-9_-]+$/.test(secret.apiKey) || secret.apiKey.length > 1024) throw unavailable();
            if (abortSignal.aborted) throw unavailable();
            if (pending === entry) cached = { arn, key: secret.apiKey, expiresAt: Date.now() + 5 * 60_000 };
            return secret.apiKey;
        } catch { throw unavailable(); } // Do not retain/log AWS errors, SecretString, or JSON parse details.
        finally { if (pending === entry) pending = undefined; }
    })();
    return entry.promise;
}
