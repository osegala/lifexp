import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import * as http from "../layers/api-shared/nodejs/http.mjs";
import * as entitlements from "../layers/api-shared/nodejs/entitlements.mjs";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", otherId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const secretArn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:evrenthia/v1-AbCd12";
const now = Date.parse("2026-10-08T16:00:00Z"), expiry = now + 30 * 86400_000;
const env = { TABLE_NAME: "local", ENVIRONMENT_NAME: "dev", REVENUECAT_SECRET_API_KEY: "sk_test_fixture_only",
  REVENUECAT_WEBHOOK_AUTHORIZATION: "fixture-webhook-authorization-not-a-real-secret",
  REVENUECAT_PROJECT_ID: "project", REVENUECAT_ENTITLEMENT_ID: "ent_premium", REVENUECAT_ENVIRONMENT: "sandbox",
  REVENUECAT_SANDBOX_USER_IDS: JSON.stringify([userId]),
  REVENUECAT_PRODUCTS: JSON.stringify([{ id: "monthly", appId: "app_ios", storeIdentifier: "premium.monthly", store: "app_store" }]) };
const entitlement = { id: "ent_premium", lookup_key: "premium", project_id: "project", state: "active" };
const subscription = (id = userId) => ({ customer_id: id, product_id: "monthly", store: "app_store", environment: "sandbox",
  gives_access: true, status: "active", auto_renewal_status: "will_renew", current_period_ends_at: expiry,
  entitlements: { items: [entitlement] } });

function load(file, imports, exports, request, clock) {
  const source = readFileSync(new URL(`../functions/billing/${file}.mjs`, import.meta.url), "utf8")
    .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, (_, members, path) => `const {${members}} = imports[${JSON.stringify(path)}];`)
    .replace(/export /g, "");
  class FixedDate extends Date { constructor(value) { super(value ?? now); } static now() { return clock ? clock() : now; } }
  return new Function("imports", "process", "Date", "fetch", `${source}\nreturn {${exports.join(",")}};`)(imports, { env: imports.env ?? env }, FixedDate, request);
}

function fixture(options = {}) {
  const items = new Map(), calls = [], writes = []; let beforeCommit, requestHook;
  const key = i => `${i.PK.S}/${i.SK.S}`;
  for (const id of [userId, otherId]) items.set(`USER#${id}/PROFILE`, { PK: { S: `USER#${id}` }, SK: { S: "PROFILE" }, coins: { N: "100" } });
  const f = { items, calls, writes, subscriptions: [subscription()], customer: { id: userId, project_id: "project" },
    product: { id: "monthly", type: "subscription", app_id: "app_ios", store_identifier: "premium.monthly" },
    secretCalls: [], secretValue: { ARN: secretArn, SecretString: JSON.stringify({ apiKey: "sk_v1_fixture" }) },
    secretError: null, secretRequest: null, clock: now,
    beforeCommit(fn) { beforeCommit = fn; }, onRequest(fn) { requestHook = fn; }, status: 200 };
  const request = async (url, config) => {
    calls.push({ url, config });
    const override = requestHook ? await requestHook(url) : undefined;
    if (override) return override;
    const data = url.includes("/entitlements/") ? entitlement : url.includes("/subscriptions?")
      ? { items: f.subscriptions } : url.includes("/products/") ? f.product : f.customer;
    return { ok: f.status === 200, status: f.status, json: async () => structuredClone(data) };
  };
  class GetItemCommand { constructor(input) { this.input = input; } }
  class TransactWriteItemsCommand extends GetItemCommand {}
  class DynamoDBClient {
    async send(command) {
      const i = command.input;
      if (!(command instanceof TransactWriteItemsCommand)) return { Item: structuredClone(items.get(key(i.Key))) };
      if (beforeCommit) { const fn = beforeCommit; beforeCommit = null; fn(); }
      const pass = i.TransactItems.every(entry => {
        const op = entry.ConditionCheck ?? entry.Put, current = items.get(key(op.Key ?? op.Item));
        if (op.ConditionExpression === "attribute_exists(PK)") return !!current;
        if (op.ConditionExpression === "attribute_not_exists(PK)") return !current;
        if (op.ConditionExpression === "attribute_not_exists(#revision)") return !current?.billingRevision;
        return JSON.stringify(current?.billingRevision) === JSON.stringify(op.ExpressionAttributeValues[":revision"]);
      });
      if (!pass) throw Object.assign(new Error("conflict"), { name: "TransactionCanceledException" });
      for (const entry of i.TransactItems) if (entry.Put) items.set(key(entry.Put.Item), structuredClone(entry.Put.Item));
      writes.push(i); return {};
    }
  }
  const imports = { env: { ...env, ...options }, "node:crypto": crypto, "/opt/nodejs/http.mjs": http,
    "/opt/nodejs/entitlements.mjs": entitlements, "@aws-sdk/client-dynamodb": { DynamoDBClient, GetItemCommand, TransactWriteItemsCommand } };
  class GetSecretValueCommand { constructor(input) { this.input = input; } }
  class SecretsManagerClient {
    constructor(config) { f.secretClientConfig = config; }
    async send(command, options) {
      f.secretCalls.push({ input: command.input, options });
      if (f.secretRequest) return f.secretRequest(command, options);
      if (f.secretError) throw f.secretError;
      return structuredClone(f.secretValue);
    }
  }
  imports["@aws-sdk/client-secrets-manager"] = { GetSecretValueCommand, SecretsManagerClient };
  imports["./v1-secret.mjs"] = load("v1-secret", imports, ["getRevenueCatV1Key", "validV1SecretArn"], request, () => f.clock);
  f.secretReader = imports["./v1-secret.mjs"].getRevenueCatV1Key;
  const logic = load("revenuecat", imports, ["verifyCustomer", "revenueCatConfig", "billingEventKey", "entitlementWrite", "webhookAuthorized", "revenueCatEventField", "sandboxAuthorized"], request);
  imports["./revenuecat.mjs"] = logic;
  const handler = load("index", imports, ["handler"], request).handler;
  f.call = async (body = {}, id = userId) => {
    const r = await handler({ rawPath: "/billing/sync", body: JSON.stringify(body),
      requestContext: { http: { method: "POST" }, authorizer: { jwt: { claims: { sub: id } } } } });
    return { status: r.statusCode, data: JSON.parse(r.body) };
  };
  f.webhook = async (overrides = {}, authorization = env.REVENUECAT_WEBHOOK_AUTHORIZATION) => {
    const event = { id: "event1", event_timestamp_ms: now, type: "RENEWAL", app_user_id: userId,
      app_id: "app_ios", environment: "SANDBOX", ...overrides };
    const r = await handler({ rawPath: "/webhooks/revenuecat", headers: { authorization }, body: JSON.stringify({ event }),
      requestContext: { http: { method: "POST" } } });
    return { status: r.statusCode, data: JSON.parse(r.body) };
  };
  f.logic = logic; return f;
}

test("authenticated billing sync writes verified Premium, exact customer, app/product and existing canonical record only", async () => {
  const f = fixture(), result = await f.call();
  assert.equal(result.status, 200); assert.equal(result.data.premium, true); assert.equal(result.data.source, "APPLE");
  assert.equal(result.data.adsEnabled, false); assert.equal(result.data.expiresAt, new Date(expiry).toISOString());
  assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).billingRevision.N, "1");
  assert.ok(f.calls.every(c => c.config.headers.Authorization === `Bearer ${env.REVENUECAT_SECRET_API_KEY}`));
  assert.ok(f.calls.some(c => c.url.includes(`/customers/${userId}`)));
  assert.equal(f.items.get(`USER#${otherId}/ENTITLEMENTS`), undefined);
});

test("DEV sandbox remains available with the deployment flag missing, false or true", async () => {
  for (const flag of [undefined, "false", "true"]) {
    const f = fixture({ REVENUECAT_SANDBOX_IN_PROD_ENABLED: flag });
    const result = await f.call();
    assert.equal(result.status, 200); assert.equal(result.data.premium, true);
    assert.equal(f.writes.length, 1);
  }
});

test("PROD sandbox fails closed without the exact string true and has no provider calls or writes", async () => {
  for (const flag of [undefined, "false", "TRUE", "True", "1", "yes", "", " true", "true ", true, 1, null]) {
    const f = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_SANDBOX_IN_PROD_ENABLED: flag });
    for (const result of [await f.call(), await f.webhook()]) {
      assert.equal(result.status, 503);
      assert.equal(result.data.error.code, "BILLING_UNAVAILABLE");
    }
    assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  }
});

test("explicit PROD sandbox opt-in permits verified sync and authenticated idempotent webhooks", async () => {
  const f = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true" });
  const result = await f.call();
  assert.equal(result.status, 200); assert.equal(result.data.premium, true);
  assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).source.S, "APPLE");
  assert.ok(f.calls.some(c => c.url.endsWith("/subscriptions?environment=sandbox&limit=100")));
  assert.equal((await f.webhook({}, "wrong")).status, 401);
  assert.equal((await f.webhook({ environment: "PRODUCTION" })).status, 400);
  assert.equal((await f.webhook({ app_id: "wrong" })).status, 400);
  assert.equal((await f.webhook()).status, 200);
  const calls = f.calls.length;
  assert.equal((await f.webhook()).status, 200);
  assert.equal(f.calls.length, calls); assert.equal(f.writes.length, 2);
});

test("sandbox opt-in cannot enable unknown or missing deployment environments", async () => {
  for (const environment of [undefined, "", "staging", "production", "PROD", "DEV"]) {
    const f = fixture({ ENVIRONMENT_NAME: environment, REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true" });
    const result = await f.call();
    assert.equal(result.status, 503); assert.equal(result.data.error.code, "BILLING_UNAVAILABLE");
    assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  }
});

test("PROD production verification ignores the sandbox flag and still rejects sandbox subscriptions", async () => {
  for (const flag of [undefined, "false", "true", "TRUE", "True", "1", "yes", "", true]) {
    const f = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_ENVIRONMENT: "production", REVENUECAT_SANDBOX_IN_PROD_ENABLED: flag });
    f.subscriptions[0].environment = "production";
    const result = await f.call();
    assert.equal(result.status, 200); assert.equal(result.data.premium, true);
    assert.ok(f.calls.some(c => c.url.endsWith("/subscriptions?environment=production&limit=100")));
    f.subscriptions[0].environment = "sandbox";
    assert.equal((await f.call()).data.premium, false);
  }
});

test("PROD sandbox opt-in never bypasses other RevenueCat configuration validation", async () => {
  const product = JSON.parse(env.REVENUECAT_PRODUCTS)[0];
  const invalidProducts = ["not-json", "null", "{}", "[]", JSON.stringify(Array(9).fill(product)), "[null]",
    ...["id", "appId", "storeIdentifier", "store"].map(field => JSON.stringify([{ ...product, [field]: "" }])),
    JSON.stringify([{ ...product, store: "unknown" }])];
  const invalidConfig = [
    ...["REVENUECAT_SECRET_API_KEY", "REVENUECAT_PROJECT_ID", "REVENUECAT_ENTITLEMENT_ID", "REVENUECAT_ENVIRONMENT"]
      .flatMap(field => [{ [field]: undefined }, { [field]: "" }]),
    { REVENUECAT_ENVIRONMENT: "SANDBOX" },
    ...[undefined, ...invalidProducts].map(REVENUECAT_PRODUCTS => ({ REVENUECAT_PRODUCTS })),
  ];
  for (const options of invalidConfig) {
    const f = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true", ...options });
    const result = await f.call();
    assert.equal(result.status, 503); assert.equal(result.data.error.code, "BILLING_UNAVAILABLE");
    assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  }
});

test("client body fields cannot enable sandbox in PROD", async () => {
  const f = fixture({ ENVIRONMENT_NAME: "prod" });
  for (const body of [
    { REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true" }, { RevenueCatSandboxInProdEnabled: "true" },
    { sandboxInProdEnabled: true }, { environment: "sandbox" }, { testFlight: true },
  ]) {
    const result = await f.call(body);
    assert.equal(result.status, 400); assert.equal(result.data.error.code, "VALIDATION_ERROR");
  }
  // Provider payload fields likewise cannot substitute for deployment configuration.
  const webhook = await f.webhook({ REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true" });
  assert.equal(webhook.status, 503); assert.equal(webhook.data.error.code, "BILLING_UNAVAILABLE");
  assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
});

test("FREE, expired, refunded/revoked, pending, wrong product and sandbox in production cannot grant Premium", async () => {
  for (const patch of [{ gives_access: false }, { current_period_ends_at: now - 1 }, { pending_payment: true, gives_access: false },
    { product_id: "unapproved" }, { environment: "production" }, { entitlements: { items: [] } }]) {
    const f = fixture(); f.subscriptions = [{ ...subscription(), ...patch }];
    assert.equal((await f.call()).data.premium, false); assert.equal(f.items.get(`USER#${userId}/PROFILE`).coins.N, "100");
  }
  const empty = fixture(); empty.subscriptions = []; assert.equal((await empty.call()).data.plan, "FREE");
});

test("canceled paid-through and product/environment-verified grace remain Premium; no unknown grace expiry is invented", async () => {
  const f = fixture({ REVENUECAT_V1_SECRET_ARN: secretArn }); f.subscriptions[0].auto_renewal_status = "will_not_renew";
  const canceled = (await f.call()).data; assert.equal(canceled.premium, true); assert.equal(canceled.subscriptionStatus, "CANCELED"); assert.equal(canceled.autoRenew, false);
  f.subscriptions[0].status = "in_grace_period"; f.subscriptions[0].current_period_ends_at = now - 1;
  assert.equal((await f.call()).status, 503);
  f.customer.active_entitlements = { items: [{ entitlement_id: "ent_premium", expires_at: now + 86400_000 }] };
  assert.equal((await f.call()).status, 503); // An unscoped V2 aggregate is insufficient.
  f.onRequest(url => url.includes("/v1/subscribers/") ? response(graceInfo("sandbox")) : undefined);
  assert.equal((await f.call()).data.subscriptionStatus, "GRACE_PERIOD");
});

test("client cannot submit premium/expiration/product/platform/other identity and missing JWT is rejected", async () => {
  const f = fixture();
  for (const body of [{ premium: true }, { expiresAt: "2099-01-01" }, { productId: "monthly" }, { platform: "IOS" }, { userId: otherId }]) assert.equal((await f.call(body)).status, 400);
  assert.equal((await f.call({}, null)).status, 401); assert.equal(f.writes.length, 0); assert.equal(f.calls.length, 0);
});

test("wrong RevenueCat customer/subscription/app/product and unavailable/missing verification fail closed", async () => {
  for (const mutate of [f => { f.customer.id = otherId; }, f => { f.subscriptions[0].customer_id = otherId; },
    f => { f.product.app_id = "wrong"; }, f => { f.product.store_identifier = "wrong"; }, f => { f.status = 503; }]) {
    const f = fixture(); mutate(f); assert.equal((await f.call()).status, 503); assert.equal(f.writes.length, 0);
  }
  for (const options of [{ REVENUECAT_SECRET_API_KEY: "" }, { REVENUECAT_PRODUCTS: "[]" }, { ENVIRONMENT_NAME: "prod" }]) assert.equal((await fixture(options).call()).status, 503);
});

test("webhook authorization is mandatory before any provider/database mutation, even with valid-looking events", async () => {
  const f = fixture(); for (const secret of [undefined, "", "wrong"]) assert.equal((await f.webhook({}, secret ?? "")).status, 401);
  assert.equal(f.writes.length, 0); assert.equal(f.calls.length, 0);
  assert.equal((await f.webhook({ environment: "PRODUCTION" })).status, 400);
  assert.equal((await f.webhook({ app_id: "wrong" })).status, 400);
});

test("valid lifecycle webhooks refetch authoritative state; duplicate and older events never regress it", async () => {
  const f = fixture(); assert.equal((await f.webhook()).status, 200); const calls = f.calls.length;
  assert.equal((await f.webhook()).status, 200); assert.equal(f.calls.length, calls); assert.equal(f.writes.length, 1);
  f.subscriptions = [];
  assert.equal((await f.webhook({ id: "stale", event_timestamp_ms: now - 100 })).status, 200);
  assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).plan.S, "PREMIUM");
  assert.equal((await f.webhook({ id: "refund", type: "CANCELLATION", event_timestamp_ms: now + 1 })).status, 200);
  assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).plan.S, "FREE");
});

test("concurrent sync cannot overwrite a newer webhook snapshot; it re-reads provider state", async () => {
  const f = fixture();
  f.beforeCommit(() => {
    f.items.set(`USER#${userId}/ENTITLEMENTS`, { PK: { S: `USER#${userId}` }, SK: { S: "ENTITLEMENTS" },
      billingRevision: { N: "1" }, plan: { S: "FREE" }, lastRevenueCatEventAt: { N: String(now) } });
    f.subscriptions = [];
  });
  assert.equal((await f.call()).data.premium, false); assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).billingRevision.N, "2");
});

test("transfer refreshes both existing identities; late events cannot recreate deleted profiles or touch inventory", async () => {
  const f = fixture();
  f.items.set(`USER#${userId}/INV#item`, { owned: { BOOL: true } });
  f.subscriptions = []; f.customer = { id: userId, project_id: "project" };
  f.onRequest(url => { if (url.includes(`/customers/${otherId}`)) f.customer = { id: otherId, project_id: "project" }; });
  assert.equal((await f.webhook({ type: "TRANSFER", environment: undefined, transferred_from: [userId], transferred_to: [otherId] })).status, 200);
  assert.equal((await f.webhook({ type: "TRANSFER", transferred_from: "bad", transferred_to: [otherId] })).status, 400);
  assert.equal(f.items.get(`USER#${userId}/ENTITLEMENTS`).plan.S, "FREE");
  assert.equal(f.items.get(`USER#${otherId}/ENTITLEMENTS`).plan.S, "FREE");
  assert.equal(f.items.get(`USER#${userId}/INV#item`).owned.BOOL, true);
  f.items.delete(`USER#${userId}/PROFILE`);
  assert.equal((await f.webhook({ id: "after-delete" })).status, 200);
  assert.equal(f.items.has(`USER#${userId}/PROFILE`), false);
});

test("billing endpoints use JWT only for sync; backend secrets are NoEcho and never frontend config", () => {
  const template = readFileSync(new URL("../template.yaml", import.meta.url), "utf8");
  const block = template.split("  BillingFunction:\n")[1].split("  GetPreferencesFunction:\n")[0];
  assert.match(block, /Path: \/billing\/sync\n\s+Method: POST\n\s+Auth:\n\s+Authorizer: EvrenthiaCognito/);
  const webhook = block.split("        RevenueCatWebhook:\n")[1];
  assert.match(webhook, /Type: HttpApi[\s\S]*Path: \/webhooks\/revenuecat\n\s+Method: POST/);
  assert.doesNotMatch(webhook, /\bAuth:/);
  assert.match(template, /RevenueCatSecretApiKey:\n\s+Type: String\n\s+NoEcho: true/);
  assert.doesNotMatch(block, /dynamodb:(?:DeleteItem|Scan|\*)/);
});

const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => structuredClone(data) });
const dualOptions = { ENVIRONMENT_NAME: "prod", REVENUECAT_ENVIRONMENT: "dual", REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true" };
const production = (patch = {}) => ({ ...subscription(), environment: "production", ...patch });
const graceInfo = environment => ({ subscriber: { original_app_user_id: userId,
  entitlements: { premium: { product_identifier: "premium.monthly" } },
  subscriptions: { "premium.monthly": { store: "app_store", is_sandbox: environment === "sandbox",
    expires_date: new Date(now - 1).toISOString(), grace_period_expires_date: new Date(now + 86400_000).toISOString(), refunded_at: null } } } });
function dualFixture(options = {}) {
  const f = fixture({ ...dualOptions, ...options });
  f.byEnvironment = { production: [], sandbox: [subscription()] };
  f.onRequest(url => url.includes("/subscriptions?")
    ? response({ items: f.byEnvironment[new URL(url).searchParams.get("environment")] }) : undefined);
  return f;
}
const stored = f => f.items.get(`USER#${userId}/ENTITLEMENTS`);

test("dual sync independently verifies enrolled sandbox and production; public DTO has no new fields", async () => {
  const f = dualFixture();
  const sandbox = await f.call();
  assert.equal(sandbox.status, 200); assert.equal(sandbox.data.premium, true);
  assert.equal(stored(f).revenueCatEnvironment.S, "sandbox");
  assert.deepEqual(f.calls.filter(c => c.url.includes("/subscriptions?")).map(c => new URL(c.url).searchParams.get("environment")), ["production", "sandbox"]);
  assert.deepEqual(Object.keys(sandbox.data).sort(), Object.keys(entitlements.freeEntitlement()).sort());
  f.byEnvironment.production = [production()]; f.byEnvironment.sandbox[0].current_period_ends_at = expiry + 86400_000;
  const count = f.calls.length;
  assert.equal((await f.call()).data.premium, true);
  assert.equal(stored(f).revenueCatEnvironment.S, "production");
  assert.equal(f.calls.slice(count).some(c => c.url.includes("environment=sandbox")), false);
});

test("PROD sandbox requires both exact deployment gate and exact subject enrollment; DEV remains usable", async () => {
  for (const options of [{ REVENUECAT_SANDBOX_USER_IDS: "[]" }, { REVENUECAT_SANDBOX_USER_IDS: JSON.stringify([otherId]) },
    { REVENUECAT_SANDBOX_IN_PROD_ENABLED: "false" }, { REVENUECAT_SANDBOX_IN_PROD_ENABLED: "TRUE" }]) {
    const f = dualFixture(options);
    assert.equal((await f.call()).data.premium, false);
    assert.equal(f.calls.some(c => c.url.includes("environment=sandbox")), false);
    const before = f.calls.length, writes = f.writes.length;
    assert.equal((await f.webhook()).status, 200);
    assert.equal(f.calls.length, before); assert.equal(f.writes.length, writes);
    f.byEnvironment.production = [production()];
    assert.equal((await f.call()).data.premium, true);
  }
  const dev = dualFixture({ ENVIRONMENT_NAME: "dev", REVENUECAT_SANDBOX_USER_IDS: "[]", REVENUECAT_SANDBOX_IN_PROD_ENABLED: "false" });
  assert.equal((await dev.call()).data.premium, true);
  const legacy = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true", REVENUECAT_SANDBOX_USER_IDS: "[]" });
  assert.equal((await legacy.call()).data.premium, false); // No broad backdoor through the legacy sandbox mode.
});

test("dual invalid configuration fails before provider reads/writes; enrollment never accepts wildcards or mutable flags", async () => {
  for (const ids of ["not json", "{}", "null", '["*"]', JSON.stringify([null]), JSON.stringify(["anonymous"]),
    JSON.stringify([userId.toUpperCase()]), JSON.stringify(Array(33).fill(userId))]) {
    const f = dualFixture({ REVENUECAT_SANDBOX_USER_IDS: ids });
    assert.equal((await f.call()).status, 503); assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
  }
  for (const options of [{ REVENUECAT_ENVIRONMENT: "DUAL" }, { ENVIRONMENT_NAME: "staging" },
    { REVENUECAT_PROJECT_ID: "" }, { REVENUECAT_V1_SECRET_ARN: "sk_never_accept_an_inline_key" }]) {
    const f = dualFixture(options); assert.equal((await f.call()).status, 503); assert.equal(f.writes.length, 0);
  }
  const f = dualFixture({ REVENUECAT_SANDBOX_USER_IDS: "[]" });
  for (const body of [{ environment: "sandbox" }, { testFlight: true }, { sandboxUserIds: [userId] }, { userId: otherId }, { premium: true }]) {
    assert.equal((await f.call(body)).status, 400);
  }
  assert.equal(f.calls.length, 0); assert.equal(f.writes.length, 0);
});

test("both environments reject expired, revoked, pending, wrong product/store/entitlement and cross-environment records", async () => {
  for (const environment of ["production", "sandbox"]) {
    for (const patch of [{ current_period_ends_at: now }, { gives_access: false }, { status: "incomplete", pending_payment: true, gives_access: false },
      { status: "expired", gives_access: false }, { product_id: "unapproved" }, { store: "test_store" },
      { entitlements: { items: [{ ...entitlement, id: "another" }] } }, { entitlements: { items: [{ ...entitlement, state: "inactive" }] } },
      { entitlements: { items: [{ ...entitlement, project_id: "another" }] } }, { environment: environment === "sandbox" ? "production" : "sandbox" }]) {
      const f = dualFixture(); f.byEnvironment = { production: [], sandbox: [] };
      f.byEnvironment[environment] = [{ ...subscription(), environment, ...patch }];
      const result = await f.call(); assert.equal(result.status, 200); assert.equal(result.data.premium, false);
    }
    for (const mutate of [f => { f.customer.id = otherId; }, f => { f.customer.project_id = "wrong"; },
      f => { f.byEnvironment[environment][0].customer_id = otherId; }, f => { f.product.app_id = "wrong"; }, f => { f.product.store_identifier = "wrong"; }]) {
      const f = dualFixture(); f.byEnvironment[environment] = [{ ...subscription(), environment }]; mutate(f);
      assert.equal((await f.call()).status, 503); assert.equal(f.writes.length, 0);
    }
  }
});

test("production precedence survives sandbox expiration/refund/renewal, duplicate and cross-environment out-of-order callbacks", async () => {
  const f = dualFixture(); f.byEnvironment.production = [production()];
  assert.equal((await f.webhook({ id: "sandbox-newer", event_timestamp_ms: now + 10 })).status, 200);
  f.byEnvironment.sandbox = [];
  assert.equal((await f.webhook({ id: "production-older", environment: "PRODUCTION", event_timestamp_ms: now + 1 })).status, 200);
  assert.equal(stored(f).revenueCatEnvironment.S, "production");
  assert.equal(stored(f).lastRevenueCatProductionEventAt.N, String(now + 1));
  assert.equal(stored(f).lastRevenueCatSandboxEventAt.N, String(now + 10));
  assert.equal(stored(f).lastRevenueCatEventAt.N, String(now + 10));
  const calls = f.calls.length;
  assert.equal((await f.webhook({ id: "production-older", environment: "PRODUCTION", event_timestamp_ms: now + 1 })).status, 200);
  assert.equal((await f.webhook({ id: "production-stale", environment: "PRODUCTION", event_timestamp_ms: now })).status, 200);
  assert.equal(f.calls.length, calls);
  assert.equal((await f.webhook({ id: "sandbox-expired", type: "EXPIRATION", event_timestamp_ms: now + 11 })).status, 200);
  assert.equal(stored(f).plan.S, "PREMIUM"); assert.equal(stored(f).revenueCatEnvironment.S, "production");
  f.byEnvironment.production = [];
  assert.equal((await f.webhook({ id: "production-refunded", type: "REFUND", environment: "PRODUCTION", event_timestamp_ms: now + 2 })).status, 200);
  assert.equal(stored(f).plan.S, "FREE");
});

test("legacy unscoped watermark cannot suppress the first production verification in dual mode", async () => {
  const f = dualFixture();
  f.items.set(`USER#${userId}/ENTITLEMENTS`, { billingRevision: { N: "4" }, lastRevenueCatEventAt: { N: String(now + 100) }, plan: { S: "FREE" } });
  f.byEnvironment.production = [production()];
  assert.equal((await f.webhook({ environment: "PRODUCTION" })).status, 200);
  assert.equal(stored(f).plan.S, "PREMIUM"); assert.equal(stored(f).billingRevision.N, "5");
  assert.equal(stored(f).lastRevenueCatEventAt.N, String(now + 100));
});

test("provider errors, rate limits, malformed JSON, missing list and network failures cannot grant or overwrite prior state", async () => {
  for (const fail of [() => response({}, 401), () => response({}, 429), () => response({}, 503),
    () => { throw new Error("network timeout"); }, () => ({ ok: true, json: async () => { throw new Error("invalid JSON"); } }),
    () => response({}), () => response(null)]) {
    for (const environment of ["production", "sandbox"]) {
      const f = dualFixture(); assert.equal((await f.call()).status, 200);
      const before = structuredClone(stored(f)), writes = f.writes.length;
      f.onRequest(url => {
        if (url.includes(`/subscriptions?environment=${environment}`)) return fail();
        if (url.includes("/subscriptions?")) return response({ items: [] });
      });
      assert.equal((await f.call()).status, 503);
      assert.deepEqual(stored(f), before); assert.equal(f.writes.length, writes);
    }
  }
  const paid = dualFixture(); paid.byEnvironment.production = [production()];
  paid.onRequest(url => {
    if (url.includes("environment=sandbox")) throw new Error("sandbox offline");
    if (url.includes("environment=production")) return response({ items: [production()] });
  });
  assert.equal((await paid.call()).data.premium, true);
});

test("dual resolves multiple historical subscriptions within each environment and canceled paid-through/restored purchases", async () => {
  const f = dualFixture();
  f.byEnvironment.production = [production({ gives_access: false }), production({ current_period_ends_at: now - 1 }),
    production({ auto_renewal_status: "will_not_renew" }), production({ current_period_ends_at: expiry + 1000 })];
  assert.equal((await f.call()).data.expiresAt, new Date(expiry + 1000).toISOString());
  f.byEnvironment.production.pop();
  assert.equal((await f.call()).data.subscriptionStatus, "CANCELED");
  f.byEnvironment.production = [];
  assert.equal((await f.call()).data.premium, true); // Existing verified purchase is restored by the same sync endpoint.
  assert.equal(stored(f).revenueCatEnvironment.S, "sandbox");
});

test("V2 pagination rebinds omitted filters and refuses environment/customer/host escape, cycles or incomplete pages", async () => {
  const path = `/v2/projects/project/customers/${userId}/subscriptions`;
  const f = dualFixture();
  f.onRequest(url => url.includes("/subscriptions?") ? response(new URL(url).searchParams.has("starting_after")
    ? { items: [production()] } : { items: [], next_page: `${path}?starting_after=cursor` }) : undefined);
  assert.equal((await f.call()).data.premium, true);
  assert.ok(f.calls.some(c => c.url.includes("starting_after=cursor") && c.url.includes("environment=production")));
  for (const next_page of [`${path}?environment=sandbox&starting_after=cursor`, `https://evil.invalid${path}?starting_after=x`,
    `/v2/projects/project/customers/${otherId}/subscriptions?starting_after=x`, `${path}?environment=production&environment=sandbox`,
    `${path}?starting_after=x#fragment`, `${path}?unexpected=1&starting_after=x`, `${path}?limit=100`]) {
    const bad = dualFixture(); bad.onRequest(url => url.includes("/subscriptions?") ? response({ items: [production()], next_page }) : undefined);
    assert.equal((await bad.call()).status, 503); assert.equal(bad.writes.length, 0);
  }
  const endless = dualFixture(); let page = 0;
  endless.onRequest(url => url.includes("/subscriptions?") ? response({ items: [production()], next_page: `${path}?starting_after=${++page}` }) : undefined);
  assert.equal((await endless.call()).status, 503); assert.equal(page, 5); assert.equal(endless.writes.length, 0);
});

test("grace is verified against the same product, paid period, customer, store and environment without borrowing aggregate expiry", async () => {
  for (const environment of ["production", "sandbox"]) {
    const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn });
    f.customer.active_entitlements = { items: [{ entitlement_id: "ent_premium", expires_at: expiry + 999999 }] };
    const s = { ...subscription(), environment, status: "in_grace_period", current_period_ends_at: now - 1 };
    f.onRequest(url => url.includes("/v1/subscribers/") ? response(graceInfo(environment)) : url.includes("/subscriptions?")
      ? response({ items: new URL(url).searchParams.get("environment") === environment ? [s] : [] }) : undefined);
    const r = await f.call(); assert.equal(r.status, 200); assert.equal(r.data.subscriptionStatus, "GRACE_PERIOD");
    assert.equal(r.data.expiresAt, new Date(now + 86400_000).toISOString());
    assert.equal(stored(f).revenueCatEnvironment.S, environment);
    assert.equal(f.calls.find(c => c.url.includes("/v1/")).config.headers.Authorization, "Bearer sk_v1_fixture");
    assert.ok(f.calls.filter(c => c.url.includes("/v2/")).every(c => c.config.headers.Authorization === `Bearer ${env.REVENUECAT_SECRET_API_KEY}`));
    const before = structuredClone(stored(f));
    for (const mutate of [v => { v.subscriber.original_app_user_id = otherId; }, v => { v.subscriber.subscriptions["premium.monthly"].is_sandbox = environment !== "sandbox"; },
      v => { v.subscriber.subscriptions["premium.monthly"].expires_date = new Date(now - 100).toISOString(); },
      v => { v.subscriber.subscriptions["premium.monthly"].store = "test_store"; }, v => { v.subscriber.subscriptions["premium.monthly"].refunded_at = new Date(now).toISOString(); },
      v => { v.subscriber.entitlements.premium.product_identifier = "other"; }, v => { v.subscriber.subscriptions["premium.monthly"].grace_period_expires_date = null; },
      v => { v.subscriber.subscriptions["premium.monthly"].grace_period_expires_date = new Date(now - 1).toISOString(); }]) {
      const v1 = graceInfo(environment); mutate(v1);
      f.onRequest(url => url.includes("/v1/subscribers/") ? response(v1) : url.includes("/subscriptions?")
        ? response({ items: new URL(url).searchParams.get("environment") === environment ? [s] : [] }) : undefined);
      assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before);
    }
  }
});

test("dual transfer reconciles production for both identities; authenticated webhooks and deletion/concurrency safeguards remain", async () => {
  const f = dualFixture();
  f.onRequest(url => {
    const id = url.includes(otherId) ? otherId : userId;
    if (url.includes("/subscriptions?")) return response({ items: url.includes("environment=production") ? [{ ...production(), customer_id: id }] : [] });
    if (url.includes("/customers/")) return response({ id, project_id: "project" });
  });
  assert.equal((await f.webhook({ type: "TRANSFER", environment: undefined, transferred_from: [userId], transferred_to: [otherId] })).status, 200);
  for (const id of [userId, otherId]) assert.equal(f.items.get(`USER#${id}/ENTITLEMENTS`).revenueCatEnvironment.S, "production");
  const writes = f.writes.length;
  assert.equal((await f.webhook({}, "forged")).status, 401);
  assert.equal((await f.webhook({ environment: "production" })).status, 400);
  assert.equal((await f.webhook({ app_id: "wrong" })).status, 400);
  f.items.delete(`USER#${userId}/PROFILE`);
  assert.equal((await f.webhook({ id: "late", environment: "PRODUCTION" })).status, 200);
  assert.equal(f.writes.length, writes); assert.equal(f.items.has(`USER#${userId}/PROFILE`), false);
});

test("paginated subscription entitlements stay bound to the validated subscription and active filter", async () => {
  const f = dualFixture(), path = "/v2/projects/project/subscriptions/sub_verified/entitlements";
  f.onRequest(url => {
    if (url.includes("/subscriptions?")) return response({ items: [production({ id: "sub_verified",
      entitlements: { items: [], next_page: `${path}?starting_after=cursor` } })] });
    if (url.includes("/subscriptions/sub_verified/entitlements?")) {
      assert.equal(new URL(url).searchParams.get("status"), "active");
      return response({ items: [entitlement] });
    }
  });
  assert.equal((await f.call()).data.premium, true);
  for (const next_page of ["/v2/projects/project/subscriptions/other/entitlements?starting_after=x", `${path}?status=inactive&starting_after=x`]) {
    const bad = dualFixture(); bad.onRequest(url => url.includes("/subscriptions?")
      ? response({ items: [production({ id: "sub_verified", entitlements: { items: [], next_page } })] }) : undefined);
    assert.equal((await bad.call()).status, 503); assert.equal(bad.writes.length, 0);
  }
});

test("missing/ambiguous grace proof preserves prior paid state, but cannot block another verified production subscription", async () => {
  for (const options of [{}, { REVENUECAT_V1_SECRET_ARN: secretArn }]) {
    const f = dualFixture(options); f.byEnvironment.production = [production()];
    assert.equal((await f.call()).data.premium, true); const before = structuredClone(stored(f));
    const grace = production({ status: "in_grace_period", current_period_ends_at: now - 1 });
    f.onRequest(url => url.includes("/v1/subscribers/") ? response({}, 429)
      : url.includes("/subscriptions?") ? response({ items: url.includes("environment=production") ? [grace] : [subscription()] }) : undefined);
    assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before);
    assert.equal(f.calls.slice(-2).some(c => c.url.includes("environment=sandbox")), false);
    f.onRequest(url => url.includes("/v1/subscribers/") ? response({}, 503)
      : url.includes("/subscriptions?") ? response({ items: [grace, production()] }) : undefined);
    assert.equal((await f.call()).data.premium, true); assert.equal(stored(f).revenueCatEnvironment.S, "production");
  }
});

test("dual verification retries a transaction conflict with fresh provider state and respects deletion during commit", async () => {
  const f = dualFixture(); f.byEnvironment.production = [production()];
  f.beforeCommit(() => {
    f.items.set(`USER#${userId}/ENTITLEMENTS`, { billingRevision: { N: "1" }, plan: { S: "FREE" } });
    f.byEnvironment.production = []; f.byEnvironment.sandbox = [];
  });
  assert.equal((await f.call()).data.premium, false); assert.equal(stored(f).billingRevision.N, "2");
  assert.equal(f.calls.filter(c => c.url.includes("environment=production")).length, 2);
  const deleted = dualFixture(); deleted.byEnvironment.production = [production()];
  deleted.beforeCommit(() => deleted.items.delete(`USER#${userId}/PROFILE`));
  assert.equal((await deleted.call()).status, 403); assert.equal(deleted.writes.length, 0); assert.equal(stored(deleted), undefined);
});

test("verified absence is FREE; malformed active proof cannot clear the last successful state", async () => {
  const f = dualFixture(); f.byEnvironment.production = [production()];
  assert.equal((await f.call()).data.premium, true); const before = structuredClone(stored(f));
  for (const patch of [{ entitlements: null }, { entitlements: { items: [null] } }, { gives_access: undefined },
    { current_period_ends_at: null }, { current_period_ends_at: 9e15 }]) {
    f.byEnvironment.production = [production(patch)];
    assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before);
  }
  for (const next_page of [false, 0, ""]) {
    f.onRequest(url => url.includes("/subscriptions?") ? response({ items: [production()], next_page }) : undefined);
    assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before);
  }
  f.onRequest(url => url.endsWith(`/customers/${userId}`) ? response(null) : undefined);
  assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before);
  f.onRequest(url => url.endsWith(`/customers/${userId}`) ? response({}, 404) : undefined);
  assert.equal((await f.call()).data.premium, false);
});

test("V1 credential stays in Secrets Manager memory cache, coalesces reads, refreshes AWSCURRENT and binds to the full ARN", async () => {
  const f = fixture(); let release;
  f.secretRequest = async () => new Promise(resolve => { release = resolve; });
  const first = f.secretReader(secretArn), second = f.secretReader(secretArn);
  assert.equal(f.secretCalls.length, 1);
  assert.deepEqual(f.secretCalls[0].input, { SecretId: secretArn, VersionStage: "AWSCURRENT" });
  assert.equal(f.secretClientConfig.maxAttempts, 1);
  assert.ok(f.secretCalls[0].options.abortSignal instanceof AbortSignal);
  release(f.secretValue);
  assert.deepEqual(await Promise.all([first, second]), ["sk_v1_fixture", "sk_v1_fixture"]);
  f.secretRequest = null;
  f.clock += 5 * 60_000 - 1;
  assert.equal(await f.secretReader(secretArn), "sk_v1_fixture"); assert.equal(f.secretCalls.length, 1);
  f.clock++;
  f.secretValue.SecretString = JSON.stringify({ apiKey: "sk_rotated_fixture" });
  assert.equal(await f.secretReader(secretArn), "sk_rotated_fixture"); assert.equal(f.secretCalls.length, 2);
  const otherArn = secretArn.replace("v1-AbCd12", "v1-other-XyZ123");
  f.secretValue.ARN = otherArn;
  assert.equal(await f.secretReader(otherArn), "sk_rotated_fixture"); assert.equal(f.secretCalls.length, 3);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.secretReader(otherArn, controller.signal), e => e.code === "BILLING_UNAVAILABLE");
  assert.equal(f.secretCalls.length, 3);
});

function graceRequests(url) {
  if (url.includes("/v1/subscribers/")) return response(graceInfo("production"));
  if (url.includes("/subscriptions?")) return response({ items: url.includes("environment=production")
    ? [production({ status: "in_grace_period", current_period_ends_at: now - 1 })] : [subscription()] });
}

test("secret access/decryption/throttle/missing failures return safe 503, leave valid entitlements/event claims untouched, and retry without negative caching", async () => {
  for (const name of ["AccessDeniedException", "DecryptionFailure", "ResourceNotFoundException", "ThrottlingException", "AbortError"]) {
    const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn }); f.byEnvironment.production = [production()];
    assert.equal((await f.call()).data.premium, true); assert.equal(f.secretCalls.length, 0);
    const before = structuredClone(stored(f)), items = structuredClone([...f.items]);
    f.onRequest(graceRequests); f.secretError = Object.assign(new Error("sk_error_must_never_escape"), { name });
    const errors = [], original = console.error;
    console.error = (...args) => errors.push(args);
    try {
      for (const result of [await f.call(), await f.webhook({ environment: "PRODUCTION" })]) {
        assert.equal(result.status, 503);
        assert.deepEqual(result.data, { error: { code: "BILLING_UNAVAILABLE", message: "Store verification is unavailable. Please retry." } });
      }
    } finally { console.error = original; }
    assert.deepEqual(errors, []); assert.deepEqual(stored(f), before); assert.deepEqual([...f.items], items);
    assert.equal(f.writes.length, 1); assert.equal(f.secretCalls.length, 2);
    assert.equal(f.calls.some(c => c.url.includes("/v1/subscribers/")), false);
    assert.equal(f.calls.some(c => c.url.includes("environment=sandbox")), false);
    f.secretError = null;
    const recovered = await f.call(); assert.equal(recovered.data.subscriptionStatus, "GRACE_PERIOD");
    assert.equal(f.secretCalls.length, 3); assert.ok(!JSON.stringify(recovered).includes("sk_v1_fixture"));
  }
});

test("expired V1 cache is not used during an outage and does not authorize fresh grace or mutate a previous paid record", async () => {
  const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn });
  f.onRequest(graceRequests);
  assert.equal((await f.call()).data.subscriptionStatus, "GRACE_PERIOD");
  const before = structuredClone(stored(f));
  f.clock += 5 * 60_000;
  f.secretError = new Error("secret retrieval offline");
  assert.equal((await f.call()).status, 503); assert.deepEqual(stored(f), before); assert.equal(f.writes.length, 1);
  assert.equal(f.secretCalls.length, 2);
});

test("binary/malformed/wrong-ARN/invalid V1 secret payloads never grant Premium or appear in responses", async () => {
  const payloads = [undefined, null, "sk_raw_is_not_the_JSON_contract", '{"apiKey":"sk_parse_error', "null", "[]", "{}",
    ...[null, 1, "", "appl_wrong", " sk_whitespace", "sk_new\nline", "sk_", `sk_${"a".repeat(1024)}`].map(apiKey => JSON.stringify({ apiKey }))];
  for (const SecretString of payloads) {
    const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn }); f.onRequest(graceRequests);
    f.secretValue = { ARN: secretArn, SecretString };
    const result = await f.call(); assert.equal(result.status, 503); assert.equal(f.writes.length, 0);
    assert.equal(result.data.error.code, "BILLING_UNAVAILABLE");
  }
  for (const secretValue of [{ ARN: secretArn, SecretBinary: new Uint8Array([1, 2, 3]) },
    { ARN: `${secretArn}-other`, SecretString: JSON.stringify({ apiKey: "sk_wrong_arn" }) }]) {
    const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn }); f.onRequest(graceRequests); f.secretValue = secretValue;
    assert.equal((await f.call()).status, 503); assert.equal(f.writes.length, 0);
  }
});

test("all single/dual modes retain ordinary verified purchases without secret access; inline legacy credentials are never a fallback", async () => {
  for (const environment of ["production", "sandbox", "dual"]) {
    const f = fixture({ ENVIRONMENT_NAME: "prod", REVENUECAT_ENVIRONMENT: environment,
      REVENUECAT_SANDBOX_IN_PROD_ENABLED: "true", REVENUECAT_V1_SECRET_ARN: secretArn });
    f.subscriptions = [{ ...subscription(), environment: environment === "dual" ? "production" : environment }];
    f.secretError = new Error("unavailable");
    assert.equal((await f.call()).data.premium, true); assert.equal(f.secretCalls.length, 0);
  }
  const inline = dualFixture({ REVENUECAT_V1_SECRET_API_KEY: "sk_legacy_must_not_be_used" }); inline.onRequest(graceRequests);
  assert.equal((await inline.call()).status, 503); assert.equal(inline.secretCalls.length, 0); assert.equal(inline.writes.length, 0);
  for (const arn of ["sk_inline", "secret-name-only", secretArn.replace(/-[^-]+$/, ""), `${secretArn}:apiKey`, `${secretArn}*`]) {
    const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: arn });
    assert.equal((await f.call()).status, 503); assert.equal(f.secretCalls.length, 0); assert.equal(f.writes.length, 0);
  }
});

test("Secrets Manager read respects the provider abort budget and its own three-second timeout without leaking SDK errors", async () => {
  const f = dualFixture({ REVENUECAT_V1_SECRET_ARN: secretArn });
  f.byEnvironment.production = [production()]; assert.equal((await f.call()).data.premium, true);
  const before = structuredClone(stored(f)); f.onRequest(graceRequests);
  f.secretRequest = (_command, { abortSignal }) => new Promise((_resolve, reject) => {
    const watchdog = setTimeout(() => reject(new Error("read did not abort")), 4500);
    abortSignal.addEventListener("abort", () => { clearTimeout(watchdog); reject(new Error("sk_timeout_error_hidden")); }, { once: true });
  });
  const started = performance.now();
  const result = await f.call();
  assert.equal(result.status, 503); assert.ok(performance.now() - started < 4300);
  assert.deepEqual(stored(f), before); assert.equal(f.writes.length, 1);
  assert.equal(f.secretCalls[0].options.abortSignal.aborted, true);
  const controller = new AbortController();
  const lookup = f.secretReader(secretArn, controller.signal); controller.abort();
  await assert.rejects(lookup, error => error.code === "BILLING_UNAVAILABLE" && !error.message.includes("sk_"));
});
