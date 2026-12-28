import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import * as http from "../layers/api-shared/nodejs/http.mjs";
import * as leveling from "../layers/api-shared/nodejs/leveling.mjs";
import * as achievements from "../layers/progression-shared/nodejs/achievements.mjs";
import * as buildings from "../layers/progression-shared/nodejs/building-effects.mjs";
import * as shop from "../functions/get-shop/logic.mjs";
import * as purchase from "../functions/purchase-item/logic.mjs";
import * as entitlements from "../layers/api-shared/nodejs/entitlements.mjs";

// Resolve each bundle separately so ApiError and its handler use the same class.
const taskModules = {};
for (const name of ["get-tasks", "complete-task"]) {
    const source = readFileSync(new URL(`../functions/${name}/index.mjs`, import.meta.url), "utf8");
    taskModules[name] = {};
    for (const [, path] of source.matchAll(/from "(\.\/[a-z-]+\.mjs)"/g)) {
        taskModules[name][path] = await import(`../functions/${name}/${path}`);
    }
}

// Execute production handlers and transaction expressions locally. No AWS SDK,
// credentials, sockets or production accounts participate in this fixture.
export function taskFixture({ environment } = {}) {
    let now = "2026-12-03T17:00:00Z";
    const items = new Map(), calls = [];
    const key = item => `${item.PK.S}|${item.SK.S}`;
    const put = (sk, fields = {}, user = "owner") => {
        const item = { PK: { S: `USER#${user}` }, SK: { S: sk }, ...fields };
        items.set(key(item), item); return item;
    };
    const get = (sk, user = "owner") => items.get(`USER#${user}|${sk}`);
    const profile = put("PROFILE", { timeZone: { S: "America/New_York" }, xp: { N: "0" }, coins: { N: "0" },
        worldPoints: { N: "0" }, tasksCompleted: { N: "0" } });
    const controls = { beforeTransaction: null, afterQuery: null, incompleteLedger: false, failLedger: false, maxLedgerConcurrency: 0, queryPageSize: 2 };
    let ledgerConcurrency = 0;
    const sdk = Object.fromEntries(["GetItemCommand", "QueryCommand", "TransactWriteItemsCommand"].map(name =>
        [name, class { constructor(input) { this.input = input; this.name = name; } }]));

    function passes(write) {
        const current = items.get(key(write.Key ?? write.Item)), names = write.ExpressionAttributeNames ?? {}, values = write.ExpressionAttributeValues ?? {};
        const field = name => names[name] ?? name;
        const expression = write.ConditionExpression.replace(/attribute_(not_)?exists\((#?\w+)\)|(#\w+)\s*(<>|>=|=)\s*(:\w+)/g,
            (_, absent, name, left, operator, right) => {
                if (name) return String(absent ? current?.[field(name)] === undefined : current?.[field(name)] !== undefined);
                const value = current?.[field(left)];
                if (operator === ">=") return String(value !== undefined && Number(value.N) >= Number(values[right].N));
                const equal = value !== undefined && JSON.stringify(value) === JSON.stringify(values[right]);
                return String(value !== undefined && (operator === "=" ? equal : !equal));
            }).replace(/\bAND\b/g, "&&").replace(/\bOR\b/g, "||");
        assert.match(expression, /^(?:true|false|\s|\(|\)|&&|\|\|)+$/, "fixture must evaluate every transaction condition");
        return new Function(`return (${expression});`)();
    }
    sdk.DynamoDBClient = class {
        async send(command) {
            const input = command.input;
            calls.push(command);
            if (command.name === "GetItemCommand") return { Item: structuredClone(items.get(key(input.Key))) };
            if (command.name === "QueryCommand") {
                const v = input.ExpressionAttributeValues, ledger = input.KeyConditionExpression.includes("BETWEEN");
                if (ledger) {
                    ledgerConcurrency++;
                    controls.maxLedgerConcurrency = Math.max(controls.maxLedgerConcurrency, ledgerConcurrency);
                    await new Promise(setImmediate);
                    ledgerConcurrency--;
                    if (controls.failLedger) throw new Error("Local injected read failure");
                }
                const rows = [...items.values()].filter(item => item.PK.S === v[":pk"].S && (ledger
                    ? item.SK.S >= v[":from"].S && item.SK.S <= v[":to"].S
                    : item.SK.S.startsWith((v[":prefix"] ?? v[":task"]).S)))
                    .sort((a, b) => a.SK.S < b.SK.S ? -1 : a.SK.S > b.SK.S ? 1 : 0);
                const remaining = input.ExclusiveStartKey ? rows.filter(row => row.SK.S > input.ExclusiveStartKey.SK.S) : rows;
                const limit = input.Limit ?? controls.queryPageSize, page = remaining.slice(0, limit);
                controls.afterQuery?.(input);
                return { Items: structuredClone(page),
                    LastEvaluatedKey: remaining.length > limit || ledger && controls.incompleteLedger
                        ? { PK: { S: v[":pk"].S }, SK: page.at(-1)?.SK ?? { S: v[":from"].S } } : undefined };
            }
            assert.equal(command.name, "TransactWriteItemsCommand");
            await controls.beforeTransaction?.(input);
            // Validate ALL conditions before committing ANY write, including the reward marker.
            if (!input.TransactItems.every(entry => passes(entry.Put ?? entry.Update ?? entry.ConditionCheck))) {
                throw Object.assign(new Error("Conditional transaction rejected"), { name: "TransactionCanceledException" });
            }
            for (const entry of input.TransactItems) {
                if (entry.ConditionCheck) continue;
                if (entry.Put) { items.set(key(entry.Put.Item), structuredClone(entry.Put.Item)); continue; }
                const write = entry.Update, values = write.ExpressionAttributeValues, names = write.ExpressionAttributeNames;
                const current = structuredClone(items.get(key(write.Key)) ?? write.Key);
                const sections = [...write.UpdateExpression.matchAll(/\b(SET|ADD) (.*?)(?=\s(?:SET|ADD) |$)/g)];
                assert.ok(sections.length > 0, "fixture must apply the transaction expression");
                for (const [, operation, expression] of sections) for (const action of expression.split(", ")) {
                    if (operation === "SET") {
                        const [name, value] = action.split(" = "); current[names[name]] = structuredClone(values[value]);
                    } else {
                        const [name, value] = action.split(" ");
                        current[names[name]] = { N: String(Number(current[names[name]]?.N ?? 0) + Number(values[value].N)) };
                    }
                }
                items.set(key(current), current);
            }
            return {};
        }
    };
    const imports = { "node:crypto": crypto, "@aws-sdk/client-dynamodb": sdk,
        "/opt/nodejs/http.mjs": http,
        "/opt/nodejs/achievements.mjs": achievements, "/opt/nodejs/building-effects.mjs": buildings,
        "/opt/nodejs/leveling.mjs": leveling, "/opt/nodejs/entitlements.mjs": entitlements };
    const handlers = {};
    for (const name of ["get-tasks", "complete-task", "get-shop", "purchase-item"]) {
        const source = readFileSync(new URL(`../functions/${name}/index.mjs`, import.meta.url), "utf8")
            .replace(/import\s*\{([^}]+)\}\s*from\s*"([^"]+)";/g, (_, members, path) =>
                `const {${members.replace(/\bas\b/g, ":")}} = imports[${JSON.stringify(path)}];`)
            .replace("export const handler", "const handler");
        const Clock = class extends Date { constructor(value = now) { super(value); } };
        handlers[name] = new Function("imports", "Date", "process", `${source}\nreturn handler;`)({ ...imports, ...taskModules[name],
            "./logic.mjs": name === "get-shop" ? shop : purchase }, Clock, { env: { TABLE_NAME: "local-only", ENVIRONMENT_NAME: environment } });
    }
    async function call(name, { query, taskId, body, user = "owner" } = {}) {
        const result = await handlers[name]({ requestContext: { authorizer: { jwt: { claims: user ? { sub: user } : {} } } },
            queryStringParameters: query, pathParameters: { taskId }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: result.statusCode, ...JSON.parse(result.body) };
    }
    return { items, calls, controls, profile, put, get, setNow: value => { now = value; },
        task: (id = "read", fields = {}, user = "owner") => put(`TASK#${id}`, { taskId: { S: id }, title: { S: id },
            taskSize: { S: "NORMAL" }, repeatType: { S: "DAILY" }, active: { BOOL: true },
            createdAt: { S: "2026-01-01T12:00:00Z" }, updatedAt: { S: "2026-01-01T12:00:00Z" }, ...fields }, user),
        read: query => call("get-tasks", { query }), call,
        complete: (taskId = "read", body, user) => call("complete-task", { taskId, body, user }) };
}
