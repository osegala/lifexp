import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import ts from "typescript";
import { GOALS, PRIORITIES, starterSuggestions } from "../src/onboarding/catalog.ts";
import { ADVENTURE_KEY, newAdventure, readAdventure, adventureProgress, remainingMessage, recommendQuests, questInput, validateQuests, continuesAdventure, openQuestBuilder, addCustomQuest, removeAdditionalQuest } from "../src/onboarding/adventure.ts";
import { AdventureStore } from "../src/onboarding/AdventureStore.ts";
import { synchronizeAdventure } from "../src/onboarding/synchronize.ts";
import { DEFAULT_APPEARANCE, HAIR_STYLE_IDS, SKIN_COLORS, HAIR_COLORS } from "../src/avatar/appearance.ts";
import { adventureDestination } from "../src/auth/destination.ts";
import { validateTaskCreate } from "../../backend/layers/api-shared/nodejs/task-input.mjs";
import * as theme from "../src/theme/theme.ts";
import { normalizeDisplayName } from "../src/profile/displayName.ts";
import { apiError } from "../src/api/errors.ts";
import { apiRoutes } from "../src/api/routes.ts";
import { normalizeAppearance } from "../src/avatar/appearance.ts";
const require = createRequire(import.meta.url), runtime = require("react/jsx-runtime");
const tick = () => new Promise(setImmediate);
const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
function prepared() {
  const d = newAdventure("test-adventure-12345678"); d.goal = "habits"; d.priorities = ["reading", "water"];
  d.quests = starterSuggestions(d.priorities).map(q => ({ ...q, selected: true, requestId: `adventure-${d.id}-${q.id}` })); d.questsConfirmed = true; d.heroConfirmed = true;
  d.displayName = "Rowan"; d.appearance.hairColorId = "auburn";
  d.account = { email: "fixture@example.test", subject: "new-user", verified: true }; d.step = "sync";
  return d;
}
async function fixture(initial = prepared()) {
  const records = new Map(initial ? [[ADVENTURE_KEY, JSON.stringify(initial)]] : []), writes = [], requests = [], tasks = new Map();
  let failWrite = false, userId = "new-user", failTask = 0, lostTask = false, lostFinish = false, profileFailure = false;
  const store = new AdventureStore({ getItem: async key => records.get(key) ?? null,
    setItem: async (key, value) => { if (failWrite) throw new Error("storage"); writes.push(JSON.parse(value)); records.set(key, value); },
    removeItem: async key => { records.delete(key); } }, () => "generated-adventure-123");
  await store.load();
  const profile = { ...DEFAULT_APPEARANCE, onboardingCompleted: false, displayName: "Rowan" };
  const port = {
    currentUserId: () => userId,
    getProfile: async expected => { assert.equal(expected, userId); if (profileFailure) throw new Error("offline profile"); return { ...profile }; },
    patchProfile: async (expected, body) => {
      assert.equal(expected, userId); requests.push(["profile", structuredClone(body)]); Object.assign(profile, body);
      if (body.onboardingCompleted && lostFinish) { lostFinish = false; throw new Error("lost final response"); }
      return { ...profile };
    },
    createQuest: async (expected, body, key) => {
      assert.equal(expected, userId); requests.push(["quest", structuredClone(body), key]);
      const saved = store.getSnapshot().draft.quests.find(q => q.requestId === key);
      assert.deepEqual(questInput(saved), body, "exact inputs and key must already be durable");
      if (failTask > 0 && requests.filter(([kind]) => kind === "quest").length === failTask) throw new Error("network before commit");
      if (!tasks.has(key)) tasks.set(key, { id: `task-${tasks.size + 1}`, body: structuredClone(body) });
      assert.deepEqual(tasks.get(key).body, body);
      if (lostTask) { lostTask = false; throw new Error("lost task response"); }
      return tasks.get(key).id;
    },
    cacheAppearance: async () => {},
  };
  return { store, records, writes, requests, tasks, profile, port, sync: () => synchronizeAdventure(store, port),
    controls: { failWrite(value) { failWrite = value; }, account(value) { userId = value; },
      failTask(value) { failTask = value; }, lostTask() { lostTask = true; }, lostFinish() { lostFinish = true; }, profileFailure(value) { profileFailure = value; } } };
}

test("milestones begin at 12, reflect saved choices and reach 100 only after confirmed initialization", async () => {
  const f = await fixture(null); await f.store.update(d => d);
  assert.equal(adventureProgress(f.store.getSnapshot().draft), 12);
  const changes = [d => ({ ...d, goal: "focus" }), d => ({ ...d, priorities: ["reading"] }),
    d => ({ ...d, quests: recommendQuests(d), questsConfirmed: true }),
    d => ({ ...d, displayName: "Rowan", heroConfirmed: true }),
    d => ({ ...d, account: { email: "fixture@example.test", subject: "new-user", verified: false } })];
  for (const [index, change] of changes.entries()) {
    await f.store.update(change); assert.equal(adventureProgress(f.store.getSnapshot().draft), [30, 48, 64, 78, 92][index]);
  }
  assert.equal(remainingMessage(f.writes[3]), "Just 2 steps to go");
  assert.equal(remainingMessage(f.store.getSnapshot().draft), "One last step");
  f.controls.profileFailure(true); await assert.rejects(f.sync(), /offline/);
  assert.equal(adventureProgress(f.store.getSnapshot().draft), 92);
  f.controls.profileFailure(false); await f.sync(); assert.equal(adventureProgress(f.store.getSnapshot().draft), 100);
});

test("back navigation and restart preserve answers and actual milestones rather than screen index", async () => {
  const initial = prepared(); initial.account.subject = null; initial.step = "priorities";
  const f = await fixture(initial);
  const saved = f.store.getSnapshot().draft;
  const restored = readAdventure(f.records.get(ADVENTURE_KEY)); assert.deepEqual(restored, saved);
  assert.equal(adventureProgress(restored), 78); assert.deepEqual(restored.priorities, ["reading", "water"]);
  assert.equal(restored.quests[0].title, "Read for 5 minutes");
});

test("deterministic suggestions come only from selected priorities, with two to four modest quests", () => {
  assert.equal(GOALS.length, 7); assert.equal(PRIORITIES.length, 12);
  assert.deepEqual(starterSuggestions([]), []);
  for (const [priority] of PRIORITIES) {
    const quests = starterSuggestions([priority]); assert.equal(quests.length, 2);
    assert.ok(quests.every(q => q.priority === priority && ["QUICK", "SMALL"].includes(q.taskSize)));
    assert.deepEqual(quests, starterSuggestions([priority]));
  }
  assert.equal(starterSuggestions(PRIORITIES.map(([id]) => id)).length, 4);
  assert.deepEqual(starterSuggestions(["reading", "reading"]), starterSuggestions(["reading"]));
});

test("recommendation refresh preserves edited/custom quests, selection and retry identities", () => {
  const d = prepared(); d.account.subject = null; d.quests[0].title = "My edited chapter";
  d.quests.push({ ...d.quests[0], id: "custom-123", requestId: "custom-retry-key-123456", title: "My own next step" });
  d.priorities = ["cleaning"];
  const updated = recommendQuests(d);
  assert.equal(updated.find(q => q.id === "reading-0").title, "My edited chapter");
  assert.equal(updated.find(q => q.id === "custom-123").selected, true);
  assert.ok(updated.filter(q => q.priority === "cleaning").every(q => !q.selected));
});

test("one-time and daily payloads use the authenticated backend contract without gated date fields or client rewards", () => {
  for (const repeatType of ["NONE", "DAILY"]) {
    const d = prepared(); const quest = { ...d.quests[0], repeatType };
    const body = { ...questInput(quest), active: true, clientRequestId: quest.requestId };
    const valid = validateTaskCreate(body, { today: "2026-12-06" });
    assert.equal(valid.repeatType, repeatType); assert.deepEqual(valid.repeatDays, []);
    assert.equal(valid.clientRequestId, quest.requestId);
    for (const field of ["endDate", "dueDate", "recurrenceEndDate", "scheduleTimeZone", "xpReward", "coinReward", "completed"]) assert.equal(Object.hasOwn(body, field), false);
  }
});

test("one to three nonblank selected quests are required; deselected blank drafts never become backend tasks", () => {
  const d = prepared(); assert.equal(validateQuests(d).length, 2);
  d.quests.forEach(q => q.selected = false); assert.throws(() => validateQuests(d), /1–3/);
  d.quests[0].selected = true; d.quests[0].title = "   "; assert.throws(() => validateQuests(d), /name/);
  d.quests[0].title = "A real step"; assert.equal(validateQuests(d).length, 1);
});

test("malformed, oversized, unknown-version, invalid appearance and credential-bearing drafts fail closed", () => {
  assert.equal(readAdventure(null), null);
  for (const raw of ["invalid", "x".repeat(25_000), "null", "{}", JSON.stringify({ ...prepared(), version: 3 }),
    JSON.stringify({ ...prepared(), password: "fixture-only" }),
    JSON.stringify({ ...prepared(), appearance: { ...DEFAULT_APPEARANCE, hairId: "paid-unowned" } }),
    JSON.stringify({ ...prepared(), sync: { ...prepared().sync, completed: true } })]) assert.throws(() => readAdventure(raw));
});

test("canonical free appearance fields cover every existing hair, skin and color without ownership mutations", () => {
  for (const hairId of [null, ...HAIR_STYLE_IDS]) for (const { id: hairColorId } of HAIR_COLORS) {
    const d = prepared(); d.appearance = { ...d.appearance, hairId, hairColorId };
    assert.deepEqual(readAdventure(JSON.stringify(d)).appearance, d.appearance);
  }
  for (const { id: skinColorId } of SKIN_COLORS) {
    const d = prepared(); d.appearance.skinColorId = skinColorId;
    assert.equal(readAdventure(JSON.stringify(d)).appearance.skinColorId, skinColorId);
  }
});

test("serialized draft edits do not lose rapid selections and persistence failure blocks a transition", async () => {
  const f = await fixture(null);
  await Promise.all([f.store.update(d => ({ ...d, goal: "focus" })),
    f.store.update(d => ({ ...d, priorities: [...d.priorities, "reading"] })),
    f.store.update(d => ({ ...d, priorities: [...d.priorities, "water"] }))]);
  assert.equal(f.store.getSnapshot().draft.goal, "focus"); assert.deepEqual(f.store.getSnapshot().draft.priorities, ["reading", "water"]);
  f.controls.failWrite(true); await assert.rejects(f.store.update(d => ({ ...d, step: "goal" })), /device/);
  assert.equal(f.store.getSnapshot().draft.step, "welcome"); assert.equal(f.requests.length, 0);
});

test("signup freezes exact quest payloads and account binding; confirmed IDs and appearance cannot be reset", async () => {
  const f = await fixture();
  for (const edit of [d => ({ ...d, account: { ...d.account, subject: "other" } }),
    d => ({ ...d, quests: d.quests.map(q => ({ ...q, title: "Changed after signup" })) })]) {
    await assert.rejects(f.store.update(edit), /cannot be replaced/);
  }
  await f.sync();
  await assert.rejects(f.store.update(d => ({ ...d, appearance: { ...d.appearance, hairColorId: "blue" } })), /cannot be replaced/);
  await assert.rejects(f.store.update(d => ({ ...d, sync: { ...d.sync, completed: false } })));
  assert.equal(f.store.getSnapshot().draft.sync.completed, true);
});

test("corrupt draft restore never clears storage or writes an account and supports explicit discard", async () => {
  const records = new Map([[ADVENTURE_KEY, "bad-json"]]);
  const store = new AdventureStore({ getItem: async k => records.get(k), setItem: async () => assert.fail(), removeItem: async k => records.delete(k) }, () => "id");
  await store.load(); assert.ok(store.getSnapshot().error); assert.equal(records.get(ADVENTURE_KEY), "bad-json");
  await assert.rejects(store.update(d => d), /Restore/); await store.discard();
  assert.equal(store.getSnapshot().error, null); assert.equal(records.size, 0);
});

test("sync confirms avatar and quests before the completion flag, with no reward/equip/purchase endpoints", async () => {
  const f = await fixture(); await f.sync();
  assert.deepEqual(f.requests.map(([kind]) => kind), ["profile", "quest", "quest", "profile"]);
  assert.deepEqual(f.requests[0][1], prepared().appearance); assert.deepEqual(f.requests.at(-1), ["profile", { onboardingCompleted: true }]);
  assert.ok(f.store.getSnapshot().draft.quests.every(q => q.serverId));
  assert.equal(f.profile.onboardingCompleted, true); assert.equal(f.store.getSnapshot().draft.sync.completed, true);
  const calls = f.requests.length; await f.sync(); assert.equal(f.requests.length, calls);
});

test("lost create response replays original key and input; exactly one server task survives", async () => {
  const f = await fixture(); f.controls.lostTask(); await assert.rejects(f.sync(), /lost task/);
  assert.equal(f.tasks.size, 1); assert.equal(f.store.getSnapshot().draft.sync.completed, false);
  const first = f.requests.find(([kind]) => kind === "quest"); await f.sync();
  assert.deepEqual(f.requests.filter(([kind]) => kind === "quest")[1], first);
  assert.equal(f.tasks.size, 2); assert.equal(f.requests.filter(([kind, body]) => kind === "profile" && body.hairId).length, 1);
});

test("partial failure resumes only unconfirmed quests and never prematurely marks setup complete", async () => {
  const f = await fixture(); f.controls.failTask(2); await assert.rejects(f.sync(), /before commit/);
  assert.ok(f.store.getSnapshot().draft.quests[0].serverId); assert.equal(f.profile.onboardingCompleted, false);
  f.controls.failTask(0); await f.sync(); assert.equal(f.tasks.size, 2);
  assert.equal(f.requests.filter(([kind, , key]) => kind === "quest" && key === prepared().quests[0].requestId).length, 1);
});

test("lost final completion response recovers from GET without resetting appearance or creating tasks again", async () => {
  const f = await fixture(); f.controls.lostFinish(); await assert.rejects(f.sync(), /lost final/);
  assert.equal(f.profile.onboardingCompleted, true); assert.equal(f.store.getSnapshot().draft.sync.completed, false);
  assert.equal(adventureProgress(f.store.getSnapshot().draft), 92);
  const requests = f.requests.length; await f.sync();
  assert.equal(f.requests.length, requests); assert.equal(adventureProgress(f.store.getSnapshot().draft), 100);
});

test("lost local checkpoint after avatar response retries by comparing server appearance rather than patching twice", async () => {
  const f = await fixture(); const patch = f.port.patchProfile;
  f.port.patchProfile = async (...args) => { const result = await patch(...args); f.controls.failWrite(true); return result; };
  await assert.rejects(f.sync(), /device/); assert.equal(f.store.getSnapshot().draft.sync.avatarSaved, false);
  f.controls.failWrite(false); f.port.patchProfile = patch; await f.sync();
  assert.equal(f.requests.filter(([kind, body]) => kind === "profile" && body.hairId).length, 1);
});

test("concurrent sync actions are rejected before duplicate submissions", async () => {
  const f = await fixture(); let release;
  const get = f.port.getProfile; f.port.getProfile = async id => { await new Promise(resolve => release = resolve); return get(id); };
  const first = f.sync(); await assert.rejects(f.sync(), /already saving/); release(); await first;
  assert.equal(f.tasks.size, 2);
});

test("wrong account, missing session, and mid-request account change cannot credit or initialize another user", async () => {
  for (const id of [null, "existing-other-user"]) {
    const f = await fixture(); f.controls.account(id); await assert.rejects(f.sync(), /Sign in|different account/);
    assert.equal(f.requests.length, 0);
  }
  const f = await fixture(), get = f.port.getProfile;
  f.port.getProfile = async id => { const result = await get(id); f.controls.account("other-user"); return result; };
  await assert.rejects(f.sync(), /different account/); assert.equal(f.requests.length, 0);
});

test("completed existing users and independently customized unfinished accounts are never overwritten", async () => {
  const completed = await fixture(); completed.profile.onboardingCompleted = true;
  await assert.rejects(completed.sync(), /already set up/); assert.equal(completed.requests.length, 0);
  const customized = await fixture(); customized.profile.hairColorId = "blue";
  await assert.rejects(customized.sync(), /saved look/); assert.equal(customized.requests.length, 0);
});

test("profile read/response validation fails closed without manufacturing saved appearance or completion", async () => {
  const f = await fixture(); delete f.profile.skinColorId;
  await assert.rejects(f.sync(), /confirm account/); assert.equal(f.requests.length, 0);
  const g = await fixture(); g.port.patchProfile = async () => ({});
  await assert.rejects(g.sync(), /were not confirmed/); assert.equal(g.store.getSnapshot().draft.sync.completed, false);
});

test("the chosen hero name is confirmed through supported PATCH me when an unfinished account has an older name", async () => {
  const f = await fixture(); f.profile.displayName = "Previous Name"; await f.sync();
  assert.equal(f.profile.displayName, "Rowan"); assert.equal(f.requests[0][1].displayName, "Rowan");
  const g = await fixture(); g.port.patchProfile = async () => ({ ...g.profile, ...prepared().appearance, displayName: "Unexpected" });
  await assert.rejects(g.sync(), /hero name were not confirmed/); assert.equal(g.tasks.size, 0);
});

test("routing only resumes the exact signup subject; completed legacy/existing accounts bypass personalization", () => {
  const draft = prepared();
  assert.equal(adventureDestination(null, null, null), "/adventure");
  assert.equal(adventureDestination("token", { id: "old", onboardingCompleted: true }, draft), "/(tabs)/dashboard");
  assert.equal(adventureDestination("token", { id: "old", onboardingCompleted: false }, draft), "/onboarding");
  assert.equal(adventureDestination("token", { id: "new-user", onboardingCompleted: false }, draft), "/adventure");
  assert.equal(continuesAdventure(draft, { id: "new-user", onboardingCompleted: true }), false);
  draft.sync.finishStarted = true;
  assert.equal(continuesAdventure(draft, { id: "new-user", onboardingCompleted: true }), true);
  draft.sync.entered = true;
  assert.equal(continuesAdventure(draft, { id: "new-user", onboardingCompleted: true }), false);
});

function hookFixture() {
  let cursor = 0; const state = [], effects = [];
  const react = { useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
    return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }]; },
    useRef: current => react.useState({ current })[0], useEffect(fn) { effects.push(fn); } };
  return { react, render(fn) { cursor = 0; const tree = fn(); while (effects.length) effects.shift()(); return tree; } };
}
function load(file, imports) {
  const exports = {};
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function("require", "exports", source)(id => { if (id === "react/jsx-runtime") return runtime; assert.ok(id in imports, id); return imports[id]; }, exports);
  return exports;
}
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
function registration(adventure) {
  const h = hookFixture(), calls = []; let signupFailure = false, loginFailure = false;
  const auth = {
    register: async (...args) => { calls.push(["signup"]); if (signupFailure) throw new Error("signup failure"); await args[4]?.("new-user"); return "CONFIRM_SIGN_UP"; },
    confirmAccount: async () => { calls.push(["confirm"]); },
    login: async (_email, _password, recovered) => { calls.push(["login"]); if (loginFailure) throw new Error("network");
      await recovered?.({ id: "new-user", email: "fixture@example.test", onboardingCompleted: false }); },
  };
  const Form = load("../src/components/AccountRegistrationForm.tsx", {
    react: h.react, "expo-router": { router: { replace: route => calls.push(["route", route]), push() {} } },
    "react-native": { View: "View", Text: "Text", StyleSheet: { create: x => x } },
    "../components/ui/AuthFrame": "Frame", "../components/LegalLinks": "Legal", "../components/LifeButton": "Button", "../components/LifeInput": "Input",
    "../context/AuthContext": { useAuth: () => auth }, "../context/GameFeedbackContext": { useGameFeedback: () => ({ newAccountDefaults: async () => calls.push(["defaults"]) }) },
    "../auth/cognito": { resendRegistrationCode: async () => calls.push(["resend"]) }, "../auth/errors": { authErrorMessage: () => "Try again" }, "../theme/theme": theme,
  }).default;
  const render = () => h.render(() => Form({ adventure }));
  return { calls, render, failSignup(v) { signupFailure = v; }, failLogin(v) { loginFailure = v; },
    fill(label, value) { const node = nodes(render()).find(n => n.type === "Input" && n.props.accessibilityLabel === label); assert.ok(node, label); node.props.onChangeText(value); },
    async press(title) { const node = nodes(render()).find(n => n.type === "Button" && n.props.title === title); assert.ok(node, title); await node.props.onPress(); } };
}

test("signup failure preserves prepared answers and never fabricates an account receipt or advances progress", async () => {
  const initial = prepared(); initial.step = "account"; initial.account = { email: "", subject: null, verified: false };
  const f = await fixture(initial);
  const a = f.store.getSnapshot().draft;
  const ui = registration({ ...a.account, displayName: a.displayName, onStart: async email => f.store.update(d => ({ ...d, account: { ...d.account, email } })),
    onCreated: async subject => f.store.update(d => ({ ...d, account: { ...d.account, subject } })), onVerified: async () => {} });
  ui.fill("Email", "fixture@example.test"); ui.fill("Password", "Fixture-only-123!"); ui.fill("Confirm password", "Fixture-only-123!");
  ui.failSignup(true); await ui.press("Create account"); assert.equal(adventureProgress(f.store.getSnapshot().draft), 78);
  assert.deepEqual(f.store.getSnapshot().draft.quests, a.quests);
  ui.failSignup(false); await ui.press("Create account"); assert.equal(adventureProgress(f.store.getSnapshot().draft), 92);
  assert.equal(f.store.getSnapshot().draft.account.subject, "new-user");
  assert.doesNotMatch(f.records.get(ADVENTURE_KEY), /Fixture-only|password|confirmationCode/);
});

test("restart verification asks for password again; confirmation succeeds once and failed sign-in is safely retryable", async () => {
  const receipts = [];
  const ui = registration({ displayName: "Rowan", email: "fixture@example.test", subject: "new-user", verified: false,
    onVerified: async () => receipts.push("verified") });
  assert.equal(nodes(ui.render()).find(n => n.props.accessibilityLabel === "Password").props.value, "");
  ui.fill("Email confirmation code", "123456"); await ui.press("Confirm Account"); assert.deepEqual(ui.calls, []);
  ui.fill("Password", "Fixture-only-123!"); ui.failLogin(true); await ui.press("Confirm Account");
  assert.equal(ui.calls.filter(([kind]) => kind === "confirm").length, 1);
  ui.failLogin(false); await ui.press("Sign in & continue");
  assert.equal(ui.calls.filter(([kind]) => kind === "confirm").length, 1); assert.equal(ui.calls.filter(([kind]) => kind === "login").length, 2);
  assert.ok(receipts.includes("verified"));
});

test("reopened verified account skips another email confirmation and permits code resend only before verification", async () => {
  const verified = registration({ displayName: "Rowan", email: "fixture@example.test", subject: "new-user", verified: true });
  verified.fill("Password", "Fixture-only-123!"); await verified.press("Sign in & continue");
  assert.equal(verified.calls.some(([kind]) => kind === "confirm"), false);
  assert.equal(nodes(verified.render()).some(n => n.props.title === "Resend verification code"), false);
  const pending = registration({ displayName: "Rowan", email: "fixture@example.test", subject: "new-user", verified: false });
  await pending.press("Resend verification code"); assert.deepEqual(pending.calls, [["resend"]]);
});

test("a lost signup receipt offers explicit verification/recovery and binds only the authenticated identity", async () => {
  const recovered = [];
  const ui = registration({ displayName: "Rowan", email: "fixture@example.test", subject: null, verified: false,
    onStart: async () => {}, onCreated: async () => assert.fail("must not create another account"), onVerified: async () => {},
    onRecover: async user => recovered.push(user) });
  await ui.press("Resume email verification"); ui.fill("Email confirmation code", "123456"); ui.fill("Password", "Fixture-only-123!");
  await ui.press("Confirm Account"); assert.deepEqual(ui.calls, [["confirm"], ["login"], ["route", "/"]]);
  assert.equal(recovered[0].id, "new-user"); assert.equal(recovered[0].onboardingCompleted, false);
});

test("Cognito signup receipt is captured before returning; missing subject cannot bind a personalized draft", async () => {
  const called = []; let result = { userId: "fixture-subject", nextStep: { signUpStep: "CONFIRM_SIGN_UP" } };
  const auth = load("../src/auth/cognito.ts", {
    "aws-amplify": { Amplify: { configure() {} } }, "../config/environment": { environment: {} },
    "aws-amplify/auth": { signUp: async () => result },
  }).cognitoAuth;
  assert.equal(await auth.signUp("Rowan", "fixture@example.test", "fixture-only", async subject => called.push(subject)), "CONFIRM_SIGN_UP");
  assert.deepEqual(called, ["fixture-subject"]);
  result = { nextStep: { signUpStep: "DONE" } };
  await assert.rejects(auth.signUp("Rowan", "fixture@example.test", "fixture-only", async () => assert.fail()), /identity/);
  assert.equal(await auth.signUp("Rowan", "fixture@example.test", "fixture-only"), "DONE", "legacy registration keeps its contract");
});

test("account deletion clears only its exact bound onboarding draft and preserves another account's draft", async () => {
  const f = await fixture(), removed = [];
  const clear = load("../src/storage/localAccountData.ts", {
    "expo-secure-store": { deleteItemAsync: async () => {} }, "react-native": { Platform: { OS: "ios" } },
    "../avatar/localAppearance": { clearLocalAppearance: async () => {} },
    "@react-native-async-storage/async-storage": { getItem: async key => f.records.get(key), removeItem: async key => { removed.push(key); f.records.delete(key); } },
    "../onboarding/progress": { progressKey: id => `legacy-${id}` }, "../onboarding/adventure": { ADVENTURE_KEY, readAdventure },
    "../cache/playerData": { playerCache: { clearUser: async () => {} } },
  }).clearLocalAccountData;
  await clear("different-user"); assert.equal(f.records.has(ADVENTURE_KEY), true);
  await clear("new-user"); assert.equal(f.records.has(ADVENTURE_KEY), false); assert.ok(removed.includes(ADVENTURE_KEY));
});

test("onboarding assets, account initialization and first victory reuse the existing app without rewards, billing or ads changes", () => {
  const screen = read("../src/components/onboarding/AdventureScreen.tsx"), hero = read("../src/components/onboarding/StarterHero.tsx");
  assert.match(screen, /router\.replace\("\/\(tabs\)\/tasks"\)/); assert.match(screen, /AccountRegistrationForm/);
  assert.match(hero, /AvatarRenderer.*cosmetics=\{\[\]\}/); assert.match(hero, /HAIR_STYLE_IDS, HAIR_COLORS, SKIN_COLORS/);
  assert.doesNotMatch(screen + read("../src/onboarding/synchronize.ts"), /completeTask|shopPurchase|inventoryEquip|adReward|billingSync|requestPermissions/);
  assert.match(read("../src/components/onboarding/AdventureFrame.tsx"), /assets\/onboarding\/welcome-landscape\.png/);
});

test("accessible progress, preferences, safe-area keyboard scrolling and motion fallback are explicit", () => {
  const frame = read("../src/components/onboarding/AdventureFrame.tsx"), hero = read("../src/components/onboarding/StarterHero.tsx");
  assert.match(frame, /<View accessible accessibilityRole="progressbar"/); assert.match(frame, /accessibilityValue=\{\{ min: 0, max: 100, now: percent/);
  assert.match(frame, /isReduceMotionEnabled/); assert.match(frame, /reduceMotionChanged/); assert.match(frame, /if \(reduce\) fill.setValue\(percent\)/);
  assert.match(frame, /<ScreenShell.*keyboardSafe/); assert.match(frame, /single \? "radio" : "checkbox"/);
  assert.match(hero, /accessibilityRole="radio"/); assert.match(hero, /width: 48, height: 48/);
  assert.match(frame, /feedback\.setupSelection\(\)/); assert.doesNotMatch(frame, /requestAnimationFrame|setInterval/);
});

async function adventureScreen() {
  const f = await fixture(null), h = hookFixture(), routes = [], invalidations = []; let customCounter = 0;
  const keyboard = { visible: false, dismissals: 0, dismiss() { this.visible = false; this.dismissals++; } };
  const auth = { token: null, user: null, refreshUser: async () => {
    auth.user = { ...auth.user, onboardingCompleted: f.profile.onboardingCompleted }; return true;
  }, triggerDashboardRefresh() {}, logout: async () => { auth.token = null; auth.user = null; } };
  const Screen = load("../src/components/onboarding/AdventureScreen.tsx", {
    react: h.react, "expo-router": { router: { replace: value => routes.push(value), push: value => routes.push(value) } },
    "react-native": { Keyboard: keyboard, ActivityIndicator: "Spinner", Image: "Image", View: "View", StyleSheet: { create: x => x } },
    "../../api/client": { apiError, api: {
      get: async (_route, cfg) => ({ data: await f.port.getProfile(cfg.expectedUserId) }),
      patch: async (_route, patch, cfg) => ({ data: await f.port.patchProfile(cfg.expectedUserId, patch) }),
      post: async (route, body, cfg) => { assert.equal(route, apiRoutes.tasks); const { clientRequestId, active, ...input } = body; assert.equal(active, true);
        return { data: { taskId: await f.port.createQuest(cfg.expectedUserId, input, clientRequestId) } }; },
    } }, "../../api/routes": { apiRoutes }, "../../avatar/appearance": { normalizeAppearance },
    "../../avatar/localAppearance": { setLocalAppearance: async () => {} }, "../../cache/playerData": { playerCache: { invalidate: (...args) => invalidations.push(args) } },
    "../../context/AuthContext": { useAuth: () => auth },
    "../../context/AdventureContext": { useAdventure: () => ({ ...f.store.getSnapshot(), store: f.store }), adventureId: () => `${++customCounter}-custom-id-12345678` },
    "../../onboarding/adventure": { ADVENTURE_STEPS: ["welcome", "goal", "priorities", "quests", "avatar", "account", "sync", "ready"], frozenAdventure: d => !!d.account.subject || !!d.sync.userId,
      newAdventure, recommendQuests, validateQuests, openQuestBuilder, addCustomQuest, removeAdditionalQuest }, "../../onboarding/catalog": { GOALS, PRIORITIES },
    "../../onboarding/synchronize": { synchronizeAdventure }, "../../profile/displayName": { normalizeDisplayName }, "../../theme/theme": theme,
    "../AccountRegistrationForm": "Registration", "../ui/Buttons": { PrimaryButton: "Button", SecondaryButton: "Button" },
    "../ui/Primitives": { ScreenShell: "Shell", SurfaceCard: "Card", UiText: "Text" },
    "./AdventureFrame": { __esModule: true, default: "Frame", AdventureChoice: "Choice", AdventureGarden: "Garden" },
    "./StarterHero": { __esModule: true, default: "Hero", StarterHeroPreview: "Preview" }, "./StarterQuests": "Quests", "./AdditionalQuests": "Additional",
    "./characterKeyboard": load("../src/components/onboarding/characterKeyboard.ts", { "react-native": { Keyboard: keyboard } }),
    "../../../assets/images/evrenthia-wordmark.png": "wordmark",
  }).default;
  const render = () => h.render(() => Screen());
  const all = () => { const tree = render(); return [...nodes(tree), ...nodes(tree.props.footer)]; };
  const child = name => all().find(n => n.type === name)?.props;
  return { ...f, auth, routes, invalidations, keyboard, render, child,
    async press(title) { const node = all().find(n => n.type === "Button" && n.props.title === title); assert.ok(node, title); assert.ok(!node.props.disabled, title);
      await node.props.onPress(); await tick(); render(); },
    async choice(label) { const node = all().find(n => n.type === "Choice" && n.props.label === label); assert.ok(node, label); node.props.onPress(); await tick(); },
  };
}

test("real new-flow controller supports back/edit/customization, pre-auth drafts and server-confirmed entry into Tasks", async () => {
  const ui = await adventureScreen(); assert.equal(ui.child("Frame").draft.step, "welcome");
  await ui.press("Begin My Adventure"); await ui.choice("Build better habits"); await ui.press("Continue");
  await ui.choice("Reading"); await ui.choice("Drinking water"); await ui.press("Continue");
  assert.equal(ui.child("Quests").draft.quests.length, 1); assert.equal(ui.requests.length, 0);
  ui.child("Quests").onChange("reading-0", { title: "Read my favorite book", repeatType: "DAILY" }); await tick();
  await ui.press("Back"); assert.deepEqual(ui.store.getSnapshot().draft.priorities, ["reading", "water"]);
  await ui.press("Continue"); assert.equal(ui.child("Quests").draft.quests[0].title, "Read my favorite book");
  await ui.press("Continue");
  ui.child("Hero").onName("Rowan Willowvale"); ui.child("Hero").onAppearance({ bodyType: "GIRL", hairColorId: "copper", hairId: null }); await tick();
  await ui.press("Continue"); const account = ui.child("Registration").adventure;
  assert.equal(adventureProgress(ui.store.getSnapshot().draft), 78); assert.equal(ui.requests.length, 0);
  await account.onStart("fixture@example.test"); await account.onCreated("new-user"); await account.onVerified();
  ui.auth.user = { id: "new-user", onboardingCompleted: false }; ui.auth.token = "fixture-only";
  ui.render(); assert.equal(ui.child("Frame").draft.step, "sync");
  await ui.press("Save hero & starter quests"); assert.equal(ui.child("Frame").draft.step, "ready");
  assert.equal(adventureProgress(ui.store.getSnapshot().draft), 100);
  assert.equal(ui.tasks.size, 1); assert.equal(ui.profile.bodyType, "GIRL"); assert.equal(ui.profile.hairId, null);
  assert.equal(ui.profile.displayName, "Rowan Willowvale");
  assert.ok(ui.invalidations.some(([, keys]) => keys.includes("tasks")));
  await ui.press("Begin My First Quest"); assert.deepEqual(ui.routes, ["/(tabs)/tasks"]);
  assert.equal(ui.store.getSnapshot().draft, null); assert.equal(ui.records.has(ADVENTURE_KEY), false);
});

test("rapid typed edits and custom quest selection remain durable without network calls", async () => {
  const ui = await adventureScreen(); await ui.store.update(d => ({ ...d, goal: "focus", priorities: ["reading"], quests: recommendQuests({ ...d, priorities: ["reading"] }), step: "quests" }));
  ui.child("Quests").onMore(); await tick();
  ui.child("Additional").onAdd(); await tick();
  const custom = ui.store.getSnapshot().draft.quests.at(-1);
  ui.child("Additional").onChange(custom.id, { title: "S" });
  ui.child("Additional").onChange(custom.id, { title: "Sketch" });
  ui.child("Additional").onChange(custom.id, { title: "Sketch for 5 minutes", repeatType: "NONE" }); await tick();
  assert.equal(ui.store.getSnapshot().draft.quests.at(-1).title, "Sketch for 5 minutes");
  assert.deepEqual(ui.requests, []); await ui.press("Save and Return"); await ui.press("Continue");
  assert.equal(ui.child("Frame").draft.step, "avatar");
});

test("account/time-zone refresh errors block daily initialization until the existing session recovery succeeds", async () => {
  const ui = await adventureScreen(); await ui.store.update(() => prepared());
  ui.auth.user = { id: "new-user", onboardingCompleted: false }; ui.auth.token = "fixture-only";
  ui.auth.sessionError = "Time zone could not be confirmed";
  await ui.press("Save hero & starter quests"); assert.deepEqual(ui.requests, []);
  assert.equal(ui.store.getSnapshot().draft.sync.completed, false);
  ui.auth.sessionError = null; await ui.press("Save hero & starter quests"); assert.equal(ui.tasks.size, 2);
});

test("new first quest is personalized to selection order, with One-time default even for water and sleep", () => {
  for (const [priority] of PRIORITIES) {
    const d = { ...newAdventure("new-first-quest-1234"), priorities: [priority] };
    const quests = recommendQuests(d);
    assert.equal(quests.length, 1); assert.equal(quests[0].priority, priority);
    assert.equal(quests[0].repeatType, "NONE"); assert.equal(quests[0].selected, true);
    assert.equal(quests[0].title, starterSuggestions([priority])[0].title);
  }
  const d = { ...newAdventure("selection-order-123"), priorities: ["exercise", "reading"] };
  assert.equal(recommendQuests(d)[0].title, "Move your body for 10 minutes");
});

test("optional builder persists edits across restart, back and save, without inflating progress or duplicate drafts", async () => {
  const ui = await adventureScreen();
  await ui.store.update(d => ({ ...d, goal: "focus", priorities: ["reading"], step: "quests", quests: recommendQuests({ ...d, priorities: ["reading"] }) }));
  const before = adventureProgress(ui.store.getSnapshot().draft);
  ui.child("Quests").onMore(); await tick();
  assert.equal(ui.child("Frame").title, "Create More Quests");
  assert.equal(adventureProgress(ui.store.getSnapshot().draft), before);
  const id = ui.child("Additional").onAdd(); await tick();
  assert.equal(readAdventure(ui.records.get(ADVENTURE_KEY)).questBuilderOpen, true);
  ui.child("Additional").onChange(id, { title: "Sketch a tree", repeatType: "DAILY", taskSize: "NORMAL" }); await tick();
  await ui.store.update(d => addCustomQuest(d, id)); // Same action identity is a no-op.
  assert.equal(ui.store.getSnapshot().draft.quests.length, 2);
  await ui.press("Back"); assert.ok(ui.child("Quests"));
  assert.equal(adventureProgress(ui.store.getSnapshot().draft), before);
  ui.child("Quests").onMore(); await tick();
  await ui.press("Save and Return");
  const restored = readAdventure(ui.records.get(ADVENTURE_KEY));
  assert.deepEqual(restored.quests[1], { ...restored.quests[1], title: "Sketch a tree", repeatType: "DAILY", taskSize: "NORMAL" });
  assert.equal(restored.questBuilderOpen, false); assert.deepEqual(ui.requests, []);
  ui.child("Quests").onMore(); await tick(); ui.child("Additional").onRemove(id); await tick();
  assert.equal(ui.store.getSnapshot().draft.quests.length, 1);
  await ui.press("Save and Return"); await ui.press("Continue"); assert.ok(ui.child("Hero"));
});

test("builder boundaries reject unfinished, excessive and account-bound changes while preserving legacy v2 quests", () => {
  let d = prepared(); d.account.subject = null; d.step = "quests";
  const legacy = readAdventure(JSON.stringify(d)), before = adventureProgress(legacy);
  d = openQuestBuilder(legacy); assert.equal(adventureProgress(d), before);
  assert.deepEqual(d.quests, legacy.quests); assert.equal(d.quests.length, 2);
  assert.throws(() => removeAdditionalQuest(d, d.quests[0].id), /first quest/);
  d = addCustomQuest({ ...d, questsConfirmed: false, heroConfirmed: false }, "custom-third");
  assert.throws(() => addCustomQuest(d, "custom-fourth"), /name/);
  d.quests[2].title = "A third meaningful goal";
  assert.throws(() => addCustomQuest(d, "custom-fourth"), /up to 3/);
  assert.throws(() => openQuestBuilder(prepared()), /not editable/);
  assert.throws(() => readAdventure(JSON.stringify({ ...legacy, questBuilderOpen: "yes" })));
  assert.throws(() => readAdventure(JSON.stringify({ ...prepared(), questBuilderOpen: true })));
});

test("first quest fields use real Task effort values and explicit recurrence edits without a scene", () => {
  const h = hookFixture(), changes = [], d = newAdventure("first-fields-123456"); d.priorities = ["reading"]; const quest = recommendQuests(d)[0];
  const imports = { "react-native": { View: "View", StyleSheet: { create: x => x } },
    "../../tasks/scheduling": { TASK_SIZE_OPTIONS: [{ value: "QUICK", label: "Quick" }, { value: "SMALL", label: "Small" }, { value: "NORMAL", label: "Normal" }, { value: "CHALLENGING", label: "Challenging" }, { value: "BIG", label: "Big" }] },
    "../../context/GameFeedbackContext": { useGameFeedback: () => ({ setupSelection() {} }) }, "../../theme/theme": theme,
    "../LifeInput": "Input", "../ui/Buttons": { SecondaryButton: "Button" }, "../ui/Primitives": { FilterChip: "Chip", SurfaceCard: "Card", UiText: "Text" } };
  const mod = load("../src/components/onboarding/StarterQuests.tsx", imports);
  const tree = h.render(() => mod.QuestFields({ quest, disabled: false, guided: true, onChange: p => changes.push(p) }));
  const items = nodes(tree);
  items.find(n => n.type === "Input").props.onChangeText("My first quest");
  for (const label of ["Daily", "One-time", "Quick", "Small", "Normal", "Challenging", "Big"]) items.find(n => n.type === "Chip" && n.props.label === label).props.onPress();
  assert.deepEqual(changes, [{ title: "My first quest" }, { repeatType: "DAILY" }, { repeatType: "NONE" }, ...["QUICK", "SMALL", "NORMAL", "CHALLENGING", "BIG"].map(taskSize => ({ taskSize }))]);
  assert.doesNotMatch(read("../src/components/onboarding/StarterQuests.tsx"), /AdventureGarden|Image|landscape/);
});

test("welcome fades reveal real parchment at both boundaries while preserving an undimmed image center", () => {
  const frame = read("../src/components/onboarding/AdventureFrame.tsx");
  assert.match(frame, /maskType="alpha"/); assert.match(frame, /offset="0" stopColor="white" stopOpacity="0"/);
  assert.match(frame, /offset="1" stopColor="white" stopOpacity="0"/);
  assert.match(frame, /offset="0.2" stopColor="white" stopOpacity="1"/);
  assert.match(frame, /offset="0.72" stopColor="white" stopOpacity="1"/);
  assert.doesNotMatch(frame, /borderTopWidth/);
});

test("hero uses the actual shared sprite rig on a sage floor with centered base controls and no shadow or fallback aura", () => {
  const hero = read("../src/components/onboarding/StarterHero.tsx"), renderer = read("../src/components/AvatarRenderer.tsx");
  assert.match(hero, /cosmetics=\{\[\]\} showBackground=\{false\} grounded/);
  assert.doesNotMatch(hero, /AdventureGarden|DEFAULT_AVATAR_SCENE/);
  assert.match(hero, /backgroundColor: "#B8C5AD"/); assert.match(hero, /characterChoices: \{ justifyContent: "center"/);
  assert.match(renderer, /!grounded && <View style=\{styles.shadow\}/);
  assert.match(renderer, /: !grounded && \(/);
  assert.match(renderer, /groundedStage: \{ width: "100%", height: "100%", aspectRatio: undefined/);
  assert.doesNotMatch(renderer, /groundedCanvas/);
  assert.match(renderer, /grounded = false/); // All existing game renderers preserve their presentation.
});

test("additional editor stays open after a restored blank draft receives its first character, and removal never touches the first quest", () => {
  const h = hookFixture(); let d = { ...newAdventure("restored-builder-123"), goal: "focus", priorities: ["reading"], step: "quests" };
  d.quests = recommendQuests(d); d = addCustomQuest(openQuestBuilder(d), "custom-editor");
  const Additional = load("../src/components/onboarding/AdditionalQuests.tsx", { react: h.react,
    "react-native": { View: "View", StyleSheet: { create: x => x } }, "../../tasks/scheduling": { TASK_SIZE_OPTIONS: [{ value: "QUICK", label: "Quick" }] },
    "../../theme/theme": theme, "../ui/Buttons": { SecondaryButton: "Button" }, "../ui/Primitives": { SurfaceCard: "Card", UiText: "Text" },
    "./StarterQuests": { QuestFields: "Fields" } }).default;
  const render = () => nodes(h.render(() => Additional({ draft: d, disabled: false,
    onChange(id, patch) { d = { ...d, quests: d.quests.map(q => q.id === id ? { ...q, ...patch } : q) }; },
    onAdd() { assert.fail("cannot add while blank"); }, onRemove(id) { d = removeAdditionalQuest(d, id); } })));
  let items = render(); assert.equal(items.find(n => n.props.title === "Add a Quest").props.disabled, true);
  items.find(n => n.type === "Fields").props.onChange({ title: "S" });
  items = render(); assert.equal(items.find(n => n.type === "Fields").props.quest.title, "S");
  items.find(n => n.type === "Fields").props.onChange({ title: "Sketch for 5 minutes" });
  assert.equal(render().find(n => n.type === "Fields").props.quest.title, "Sketch for 5 minutes");
  assert.equal(render().filter(n => n.props.title === "Remove").length, 1);
  render().find(n => n.props.title === "Remove").props.onPress();
  assert.equal(d.quests.length, 1); assert.equal(d.quests[0].id, "reading-0");
});

test("opening and closing the optional branch preserves already confirmed quest and hero milestones", async () => {
  const d = prepared(); d.account.subject = null; d.step = "quests";
  const f = await fixture(d), before = adventureProgress(d);
  await f.store.update(openQuestBuilder);
  await f.store.update(d => ({ ...d, questBuilderOpen: false }));
  assert.equal(adventureProgress(f.store.getSnapshot().draft), before);
  assert.deepEqual(f.store.getSnapshot().draft.quests, d.quests);
  assert.deepEqual(f.requests, []);
});

test("Back with an unfinished extra quest can reopen the builder to repair or remove it", async () => {
  const ui = await adventureScreen();
  await ui.store.update(d => ({ ...d, goal: "focus", priorities: ["reading"], step: "quests", quests: recommendQuests({ ...d, priorities: ["reading"] }) }));
  ui.child("Quests").onMore(); await tick(); const id = ui.child("Additional").onAdd(); await tick();
  await ui.press("Back"); await ui.press("Continue");
  assert.equal(ui.child("Frame").draft.step, "quests"); // Blank tasks never synchronize.
  ui.child("Quests").onMore(); await tick(); assert.ok(ui.child("Additional"));
  ui.child("Additional").onRemove(id); await tick(); await ui.press("Save and Return");
  await ui.press("Continue"); assert.ok(ui.child("Hero")); assert.deepEqual(ui.requests, []);
});

test("three tutorial quests synchronize once with stable keys after returning from builder and a lost create response", async () => {
  const ui = await adventureScreen();
  await ui.store.update(d => ({ ...d, goal: "focus", priorities: ["reading"], step: "quests", quests: recommendQuests({ ...d, priorities: ["reading"] }) }));
  ui.child("Quests").onMore(); await tick();
  for (const title of ["Sketch a tree", "Walk outside"]) {
    const id = ui.child("Additional").onAdd(); await tick(); ui.child("Additional").onChange(id, { title }); await tick();
  }
  await ui.press("Save and Return"); ui.child("Quests").onMore(); await tick(); await ui.press("Back"); await ui.press("Continue");
  ui.child("Hero").onName("Rowan"); await tick(); await ui.press("Continue");
  const account = ui.child("Registration").adventure;
  await account.onStart("fixture@example.test"); await account.onCreated("new-user"); await account.onVerified();
  ui.auth.user = { id: "new-user", onboardingCompleted: false }; ui.auth.token = "fixture-only";
  ui.controls.lostTask(); await ui.press("Save hero & starter quests");
  assert.equal(ui.store.getSnapshot().draft.sync.completed, false);
  await ui.press("Save hero & starter quests"); assert.equal(ui.tasks.size, 3);
  assert.equal(new Set(ui.store.getSnapshot().draft.quests.map(q => q.serverId)).size, 3);
  assert.equal(ui.store.getSnapshot().draft.sync.completed, true);
});

test("Welcome keeps the exact approved clean artwork with responsive focal framing and the unchanged game scene", () => {
  const asset = readFileSync(new URL("../assets/onboarding/welcome-landscape.png", import.meta.url));
  assert.equal(createHash("sha256").update(asset).digest("hex"), "c6f80f6481e719242cb7641d0508da636958361d1736810ba77c55deef419e39");
  assert.equal(asset.readUInt32BE(16), 1199); assert.equal(asset.readUInt32BE(20), 1312);
  const frame = read("../src/components/onboarding/AdventureFrame.tsx");
  assert.match(frame, /maxHeight: width \* 1312 \/ 1199/);
  assert.match(frame, /minHeight: 220/);
  assert.match(frame, /preserveAspectRatio="xMidYMin slice"/);
  assert.doesNotMatch(frame, /DEFAULT_AVATAR_SCENE|xMidYMid slice|height < 700/);
  assert.match(frame, /accessible=\{false\} pointerEvents="none"/);
  assert.match(read("../src/avatar/scene.ts"), /assets\/avatar\/v2\/backgrounds\/castle-garden\.png/);
});

test("onboarding measures its real viewport and content, preserving safe-area padding and overflow fallback", () => {
  const h = hookFixture(); h.react.useEffect = () => {};
  const Frame = load("../src/components/onboarding/AdventureFrame.tsx", {
    react: { ...h.react, createContext: value => ({ Provider: "Provider", value }), useContext: c => c.value },
    "react-native": { AccessibilityInfo: {}, Animated: {}, Platform: { OS: "ios" }, ScrollView: "Scroll", Text: "Text", View: "View", StyleSheet: { create: x => x }, useWindowDimensions: () => ({ height: 844, width: 390, fontScale: 1 }) },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 59, bottom: 34 }) },
    "react-native-svg": { __esModule: true, default: "Svg", Defs: "Defs", Image: "Image", LinearGradient: "Gradient", Mask: "Mask", Rect: "Rect", Stop: "Stop" },
    "../../context/GameFeedbackContext": { useGameFeedback: () => ({ setupSelection() {} }) },
    "../../onboarding/adventure": { adventureProgress, remainingMessage }, "../../theme/theme": theme,
    "../ui/Primitives": { ScreenShell: "Shell", UiPressable: "Pressable", UiText: "Text" }, "../ui/ButtonSurface": "Surface", "../ui/PageBackground": "Background",
  }).default;
  const draft = newAdventure("measured-layout-123");
  const render = () => nodes(h.render(() => Frame({ draft, title: "A title", subtitle: "Instructions", children: "Content", footer: "Actions" }))).find(n => n.type === "Shell").props;
  let shell = render();
  assert.equal(shell.contentContainerStyle[1].minHeight, 844);
  assert.equal(shell.contentContainerStyle[1].paddingTop, 67); assert.equal(shell.contentContainerStyle[1].paddingBottom, 42);
  assert.equal(shell.scrollEnabled, undefined); // Real overflow is never disabled or hidden.
  shell.onLayout({ nativeEvent: { layout: { height: 500 } } }); shell = render();
  assert.equal(shell.contentContainerStyle[1].minHeight, 500); // Also responds to keyboard avoidance / rotation.
  shell.onContentSizeChange(390, 900); shell = render(); assert.equal(shell.bounces, true);
  let reset = 0; shell.scrollRef.current = { scrollTo({ y }) { assert.equal(y, 0); reset++; } };
  shell.onContentSizeChange(390, 500); shell = render(); assert.equal(shell.bounces, false); assert.equal(reset, 1);
  draft.step = "quests"; shell = render(); assert.equal(shell.contentContainerStyle[1], false, "quest builder retains its original scroll layout");
});

test("character customization expands and collapses without losing selected body, hair, skin or the compact preview", () => {
  const h = hookFixture(); let appearance = { ...DEFAULT_APPEARANCE }, selections = 0;
  const Hero = load("../src/components/onboarding/StarterHero.tsx", {
    react: h.react, "react-native": { Keyboard: { dismiss() {} }, View: "View", ScrollView: "Scroll", Platform: { OS: "ios" }, StyleSheet: { create: x => x } },
    "../../avatar/appearance": { HAIR_STYLE_IDS, HAIR_COLORS, SKIN_COLORS },
    "../../context/GameFeedbackContext": { useGameFeedback: () => ({ setupSelection() { selections++; } }) },
    "../../theme/theme": theme, "../AvatarRenderer": "Renderer", "../LifeInput": "Input",
    "../ui/Buttons": { SecondaryButton: "Button" }, "../ui/Primitives": { FilterChip: "Chip", SurfaceCard: "Card", UiPressable: "Pressable", UiText: "Text" },
    "./AdventureFrame": { useAdventureLayout: () => ({ fit: true, compact: true }) },
    "./CharacterOptionsScroll": "Scroll",
    "./characterKeyboard": load("../src/components/onboarding/characterKeyboard.ts", { "react-native": { Keyboard: { dismiss() {} } } }),
  }).default;
  const render = () => nodes(h.render(() => Hero({ appearance, displayName: "Rowan", disabled: false,
    onAppearance(patch) { appearance = { ...appearance, ...patch }; }, onName() {} })));
  const preview = render().find(n => typeof n.type === "function");
  assert.equal(preview.props.expanded, false);
  const options = render().find(n => n.type === "Scroll");
  assert.equal(options.props.expanded, false);
  assert.equal(nodes(options).some(n => n.type === preview.type), false, "preview is outside the only scroller");
  render().find(n => n.props.title === "Customize hair & skin").props.onPress();
  assert.equal(render().find(n => typeof n.type === "function").props.expanded, true);
  render().find(n => n.type === "Chip" && n.props.label === "Girl").props.onPress();
  render().find(n => n.type === "Chip" && n.props.label === "Windblown Layers").props.onPress();
  for (const [title, field, value] of [["Hair color", "hairColorId", "auburn"], ["Skin tone", "skinColorId", "skin_14"]]) {
    const palette = render().find(n => n.props.title === title);
    const controls = nodes(palette.type(palette.props));
    const choice = controls.find(n => n.props.accessibilityRole === "radio" &&
      n.props.accessibilityLabel === `${title}: ${(title === "Hair color" ? HAIR_COLORS : SKIN_COLORS).find(c => c.id === value).name}`);
    choice.props.onPress();
    assert.equal(render().find(n => n.type === preview.type).props.appearance[field], value, "pinned preview receives current selection immediately");
  }
  const chosen = { ...appearance };
  render().find(n => n.props.title === "Keep this look / close options").props.onPress();
  assert.equal(render().find(n => typeof n.type === "function").props.expanded, false);
  assert.deepEqual(appearance, chosen); assert.equal(appearance.bodyType, "GIRL"); assert.equal(selections, 4);
  assert.equal(render().some(n => n.props.title === "See all 20 hairstyles"), false);
  assert.equal(render().find(n => n.type === "Input").props.value, "Rowan");
  let focusScroll;
  render().find(n => n.type === "Scroll").props.scrollRef.current = { scrollTo(value) { focusScroll = value; } };
  const name = render().find(n => n.type === "Input"); name.props.onFocus();
  assert.deepEqual(focusScroll, { y: 0, animated: false }, "name focus reveals the top of its keyboard-safe options viewport");
  assert.equal(render().find(n => n.type === preview.type).key, preview.key, "same preview element identity across expand/collapse");
  for (const bodyType of ["BOY", "GIRL"]) {
    render().find(n => n.type === "Chip" && n.props.label === (bodyType === "BOY" ? "Boy" : "Girl")).props.onPress();
    const element = render().find(n => n.type === preview.type);
    const renderer = nodes(element.type(element.props)).find(n => n.type === "Renderer");
    assert.equal(renderer.props.bodyType, bodyType);
    assert.equal(renderer.props.grounded, true); assert.equal(renderer.props.showBackground, false);
    assert.deepEqual(renderer.props.cosmetics, []);
  }
});

test("character frame fixes navigation outside the sole options scroller and makes room for the name keyboard", () => {
  const h = hookFixture(), effects = [], listeners = new Map(); let removed = 0;
  const Frame = load("../src/components/onboarding/AdventureFrame.tsx", {
    react: { ...h.react, useEffect: fn => effects.push(fn), createContext: value => ({ Provider: "Provider", value }), useContext: c => c.value },
    "react-native": { AccessibilityInfo: {}, Animated: {}, Platform: { OS: "ios" }, Keyboard: {
      addListener(name, fn) { listeners.set(name, fn); return { remove() { removed++; } }; },
    }, KeyboardAvoidingView: "KeyboardFrame", ScrollView: "Scroll", Text: "Text", View: "View", StyleSheet: { create: x => x }, useWindowDimensions: () => ({ height: 667, width: 375, fontScale: 1 }) },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 20, bottom: 0 }) },
    "react-native-svg": { __esModule: true, default: "Svg", Defs: "Defs", Image: "Image", LinearGradient: "Gradient", Mask: "Mask", Rect: "Rect", Stop: "Stop" },
    "../../context/GameFeedbackContext": { useGameFeedback: () => ({ setupSelection() {} }) },
    "../../onboarding/adventure": { adventureProgress, remainingMessage }, "../../theme/theme": theme,
    "../ui/Primitives": { ScreenShell: "Shell", UiPressable: "Pressable", UiText: "Text" },
    "../ui/ButtonSurface": "Surface", "../ui/PageBackground": "Background",
  }).default;
  const draft = { ...newAdventure("fixed-character-123"), step: "avatar" };
  const render = () => h.render(() => Frame({ draft, title: "Your adventurer", subtitle: "Choose a look", children: "Hero", footer: "Continue / Back" }));
  let tree = render(), all = nodes(tree);
  assert.equal(all.some(n => n.type === "Shell" || n.type === "Scroll"), false, "no outer scroll view to compete with controls");
  assert.equal(all.find(n => n.type === "KeyboardFrame").props.behavior, "padding");
  const content = all.find(n => n.props.testID === "adventure-character-frame");
  assert.equal(content.props.children[1], "Hero");
  assert.equal(content.props.children[2].props.testID, "adventure-actions");
  const cleanup = effects[1]();
  listeners.get("keyboardWillShow")(); tree = render();
  assert.equal(tree.props.value.keyboardOpen, true);
  assert.equal(nodes(tree).find(n => n.props.testID === "adventure-character-frame").props.children[0], false);
  assert.equal(nodes(tree).find(n => n.props.testID === "adventure-actions").props.children, "Continue / Back");
  listeners.get("keyboardWillHide")(); tree = render(); assert.equal(tree.props.value.keyboardOpen, false);
  cleanup(); assert.equal(removed, 2, "keyboard subscriptions are cleaned up");
});

test("character buttons dismiss before acting once, preserve haptics/name/scroll and never refocus the input", () => {
  const h = hookFixture(), layout = { fit: true, compact: true, keyboardOpen: false };
  // Model effect dependencies: closing the keyboard must not re-run the
  // customization-only scroll reset as it would in the simple legacy fixture.
  const effect = h.react.useEffect;
  h.react.useEffect = (fn, deps) => {
    const previous = h.react.useRef(null);
    if (!previous.current || deps.some((value, i) => value !== previous.current[i])) {
      previous.current = deps; effect(fn);
    }
  };
  let appearance = { ...DEFAULT_APPEARANCE }, name = "Rowan Willowvale", haptics = 0, dismissals = 0, edits = 0;
  let scrollTop = 0, scrollResets = 0;
  const keyboard = { dismiss() { dismissals++; layout.keyboardOpen = false; } };
  const module = load("../src/components/onboarding/StarterHero.tsx", {
    react: h.react, "react-native": { Keyboard: keyboard,
      View: "View", ScrollView: "Scroll", Platform: { OS: "ios" }, StyleSheet: { create: x => x } },
    "../../avatar/appearance": { HAIR_STYLE_IDS, HAIR_COLORS, SKIN_COLORS },
    "../../context/GameFeedbackContext": { useGameFeedback: () => ({ setupSelection() { assert.equal(layout.keyboardOpen, false); haptics++; } }) },
    "../../theme/theme": theme, "../AvatarRenderer": "Renderer", "../LifeInput": "Input",
    "../ui/Buttons": { SecondaryButton: "Button" }, "../ui/Primitives": { FilterChip: "Chip", SurfaceCard: "Card", UiPressable: "Pressable", UiText: "Text" },
    "./AdventureFrame": { useAdventureLayout: () => layout },
    "./CharacterOptionsScroll": "Scroll",
    "./characterKeyboard": load("../src/components/onboarding/characterKeyboard.ts", { "react-native": { Keyboard: keyboard } }),
  });
  const render = () => nodes(h.render(() => module.default({ appearance, displayName: name, disabled: false,
    onAppearance(patch) { assert.equal(layout.keyboardOpen, false); appearance = { ...appearance, ...patch }; edits++; },
    onName(value) { name = value; } })));
  const options = () => render().find(n => n.type === "Scroll").props;
  options().scrollRef.current = { scrollTo({ y }) { scrollTop = y; scrollResets++; } };
  const previewStyle = () => module.StarterHeroPreview({ appearance, expanded: !!render().find(n => n.props.title === "Keep this look / close options") }).props.style;
  const activate = (element, changesAppearance = false) => {
    layout.keyboardOpen = true; assert.deepEqual(previewStyle().at(-1), { minHeight: 80, maxHeight: 96 });
    const before = { dismissals, haptics, edits };
    element.props.onPress(); // Same semantic onPress used by touch and VoiceOver.
    assert.equal(dismissals, before.dismissals + 1, "one dismissal per action");
    assert.equal(haptics, before.haptics + (changesAppearance ? 1 : 0), "existing selection haptic fires only once");
    assert.equal(edits, before.edits + (changesAppearance ? 1 : 0));
    render(); render();
    assert.equal(layout.keyboardOpen, false, "rerenders do not refocus the name");
    assert.equal(previewStyle().at(-1), false, "keyboard-only preview sizing is removed");
    assert.equal(render().find(n => n.type === "Input").props.value, name);
  };
  render().find(n => n.type === "Input").props.onChangeText("Rowan Oak");
  assert.equal(layout.keyboardOpen, false, "editing the controlled field is not a button action");
  const input = render().find(n => n.type === "Input").props;
  assert.equal(input.returnKeyType, "done"); assert.equal(input.submitBehavior, "blurAndSubmit");
  layout.keyboardOpen = true; const doneCount = dismissals, previousHaptics = haptics;
  input.onSubmitEditing(); assert.equal(dismissals, doneCount + 1); assert.equal(layout.keyboardOpen, false);
  assert.equal(name, "Rowan Oak"); assert.equal(haptics, previousHaptics); assert.equal(edits, 0, "Done does not save or advance the form");
  for (const [label, bodyType] of [["Girl", "GIRL"], ["Boy", "BOY"]]) {
    activate(render().find(n => n.props.label === label), true); assert.equal(appearance.bodyType, bodyType);
  }
  activate(render().find(n => n.props.title === "Customize hair & skin"));
  assert.ok(render().find(n => n.props.title === "See all 20 hairstyles"));
  scrollTop = 180; const resets = scrollResets;
  activate(render().find(n => n.props.label === "Side Swept Layers"), true);
  assert.equal(appearance.hairId.split("/").at(-1), "side-swept-layers");
  for (const [title, field, value] of [["Hair color", "hairColorId", "auburn"], ["Skin tone", "skinColorId", "skin_14"]]) {
    const palette = render().find(n => n.props.title === title);
    const choice = nodes(palette.type(palette.props)).find(n => n.props.accessibilityRole === "radio" &&
      n.props.accessibilityLabel === `${title}: ${(title === "Hair color" ? HAIR_COLORS : SKIN_COLORS).find(c => c.id === value).name}`);
    activate(choice, true); assert.equal(appearance[field], value);
  }
  activate(render().find(n => n.props.title === "See all 20 hairstyles"));
  for (const choice of render().filter(n => n.type === "Chip" && !["Boy", "Girl"].includes(n.props.label))) activate(choice, true);
  for (const [title, field, colors] of [["Hair color", "hairColorId", HAIR_COLORS], ["Skin tone", "skinColorId", SKIN_COLORS]]) {
    for (const color of colors) {
      const palette = render().find(n => n.props.title === title);
      const control = nodes(palette.type(palette.props)).find(n => n.props.accessibilityLabel === `${title}: ${color.name}`);
      activate(control, true); assert.equal(appearance[field], color.id);
    }
  }
  activate(render().find(n => n.props.title === "Show fewer hairstyles"));
  assert.equal(scrollTop, 180); assert.equal(scrollResets, resets, "keyboard changes and selections do not reset expanded options");
  assert.equal(options().expanded, true);
  const selected = { ...appearance };
  activate(render().find(n => n.props.title === "Keep this look / close options"));
  assert.deepEqual(appearance, selected); assert.equal(name, "Rowan Oak");
});

test("character Continue and Back dismiss on the same tap without changing names, validation or other steps", async () => {
  const heroDraft = (d, displayName) => ({ ...d, goal: "habits", priorities: ["reading"], step: "avatar", displayName,
    quests: recommendQuests({ ...d, priorities: ["reading"] }), questsConfirmed: true });
  for (const action of ["Continue", "Back"]) {
    const ui = await adventureScreen();
    await ui.store.update(d => heroDraft(d, "Rowan Oak"));
    ui.keyboard.visible = true;
    const navigation = ui.press(action);
    assert.equal(ui.keyboard.visible, false, "dismissal is synchronous with the press, before navigation finishes");
    await navigation;
    assert.equal(ui.keyboard.visible, false); assert.equal(ui.keyboard.dismissals, 1);
    assert.equal(ui.child("Frame").draft.step, action === "Continue" ? "account" : "quests");
    assert.equal(ui.store.getSnapshot().draft.displayName, "Rowan Oak");
    assert.deepEqual(ui.requests, [], "navigation performs no account/task API requests");
    ui.render(); assert.equal(ui.keyboard.visible, false);
  }
  const invalid = await adventureScreen();
  await invalid.store.update(d => heroDraft(d, ""));
  invalid.keyboard.visible = true; await invalid.press("Continue");
  assert.equal(invalid.keyboard.dismissals, 1); assert.equal(invalid.keyboard.visible, false);
  assert.equal(invalid.child("Frame").draft.step, "avatar", "keyboard dismissal never bypasses name validation");
  const otherStep = await adventureScreen(); await otherStep.press("Begin My Adventure");
  assert.equal(otherStep.keyboard.dismissals, 0, "dismissal remains scoped to Character Creation");
});

test("customization hints and alpha fades follow real measurements without rerendering on every scroll tick", () => {
  const h = hookFixture(); let updates = 0;
  const state = h.react.useState;
  h.react.useState = initial => { const [value, set] = state(initial); return [value, next => { updates++; set(next); }]; };
  const module = load("../src/components/onboarding/CharacterOptionsScroll.tsx", {
    react: h.react, "react-native": { View: "View", ScrollView: "Scroll", Platform: { OS: "ios" }, StyleSheet: { create: x => x } },
    "@react-native-masked-view/masked-view": "Mask",
    "react-native-svg": { __esModule: true, default: "Svg", Defs: "Defs", LinearGradient: "Gradient", Rect: "Rect", Stop: "Stop" },
    "../../theme/theme": theme, "../ui/Primitives": { UiText: "Text" },
  });
  const { optionsScrollEdges, OPTIONS_EDGE_FADE } = module;
  for (const [viewport, content, offset, expected] of [
    [0, 500, 0, [false, false]], [200, 180, 0, [false, false]], [200, 200, 0, [false, false]],
    [200, 500, -20, [false, true]], [200, 500, 150, [true, true]], [200, 500, 330, [true, false]],
    [NaN, 500, 0, [false, false]], [200, Infinity, 0, [false, false]],
  ]) assert.deepEqual(Object.values(optionsScrollEdges(viewport, content, offset)), expected);
  let expanded = true;
  const scrollRef = { current: null }, child = { type: "FixtureOptions", props: { children: "all choices" } };
  const render = () => nodes(h.render(() => module.default({ expanded, keyboardOpen: false, compact: true, scrollRef, children: child })));
  const scroll = () => render().find(n => n.type === "Scroll").props;
  const mask = () => render().find(n => n.type === "Mask").props;
  const hint = () => render().find(n => n.props.testID === "character-options-hint");
  const hintText = () => nodes(hint()).find(n => n.type === "Text").props.children;
  const opacity = () => nodes(mask().maskElement).filter(n => n.type === "Stop").map(n => n.props.stopOpacity);
  const move = y => scroll().onScroll({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 200 }, contentSize: { height: 500 } } });
  assert.equal(hintText(), "", "unknown sizes never guess overflow");
  scroll().onLayout({ nativeEvent: { layout: { height: 200 } } }); scroll().onContentSizeChange(350, 500);
  assert.equal(hintText(), "More options ↓"); assert.deepEqual(opacity(), [1, "1", "1", 0]);
  const gutterHeight = hint().props.style.height;
  move(150); assert.deepEqual(opacity(), [0, "1", "1", 0]);
  const afterBoundary = updates; move(155); move(160); assert.equal(updates, afterBoundary, "interior scroll events update refs without React updates");
  assert.equal(scroll().children, child, "the options subtree stays mounted");
  move(300); assert.equal(hintText(), "↑ Options above"); assert.deepEqual(opacity(), [0, "1", "1", 1]);
  assert.equal(hint().props.style.height, gutterHeight, "hint changes cannot resize or jump the viewport");
  assert.equal(hint().props.pointerEvents, "none"); assert.equal(hint().props.accessibilityElementsHidden, true);
  assert.equal(mask().maskElement.props.pointerEvents, "none"); assert.equal(mask().maskElement.props.accessibilityElementsHidden, true);
  assert.equal(scroll().keyboardShouldPersistTaps, "handled"); assert.equal(scroll().decelerationRate, "normal");
  const handlers = scroll(); assert.equal(handlers.onScrollEndDrag, handlers.onScroll); assert.equal(handlers.onMomentumScrollEnd, handlers.onScroll);
  assert.equal(scroll().removeClippedSubviews, false); assert.equal(scroll().scrollEnabled, undefined);
  assert.equal(scroll().showsVerticalScrollIndicator, false); assert.equal(scroll().showsHorizontalScrollIndicator, false);
  assert.ok(scroll().contentContainerStyle.at(-1).paddingBottom > OPTIONS_EDGE_FADE);
  scroll().onLayout({ nativeEvent: { layout: { height: 600 } } });
  assert.equal(hintText(), ""); assert.deepEqual(opacity(), [1, "1", "1", 1]);
  assert.equal(nodes(mask().maskElement).filter(n => n.type === "Stop")[1].props.offset, OPTIONS_EDGE_FADE / 600, "resize preserves the small physical fade length");
  scroll().onLayout({ nativeEvent: { layout: { height: 200 } } }); scroll().onContentSizeChange(350, 180);
  assert.equal(hintText(), "", "collapsing a choice group remeasures actual content");
  expanded = false;
  assert.equal(hint(), undefined); assert.deepEqual(opacity(), [1, "1", "1", 1]);
  assert.equal(scroll().contentContainerStyle.at(-1), false, "default layout gets no extra padding");
});

test("standing sprite viewport retains negative headroom, exact shared anchors and uniform bottom alignment", () => {
  const layers = read("../src/components/CharacterSpriteLayers.tsx"), renderer = read("../src/components/AvatarRenderer.tsx");
  assert.match(layers, /viewBox=\{grounded \? "0 -64 1254 1272" : "0 -64 1254 1318"\}/);
  assert.match(layers, /preserveAspectRatio=\{grounded \? "xMidYMax meet" : "xMidYMid meet"\}/);
  assert.equal(-64 + 1272, 1208, "standing viewport ends at the common foot anchor");
  assert.match(renderer, /tintColors=\{tintColors\} grounded=\{grounded\}/);
  assert.doesNotMatch(renderer, /groundedCanvas|top: `.*1254 - 1208/);
});
