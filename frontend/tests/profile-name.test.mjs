import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { noticeImport, noticeJsxRuntime } from "./notice-test-support.mjs";
import { memoryCache, profile } from "./cache-test-support.mjs";
import * as theme from "../src/theme/theme.ts";

const tick = () => new Promise(setImmediate);
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
function fixture() {
  let cursor = 0, effects = [], state = [];
  const react = { useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
    return [state[index], value => { state[index] = typeof value === "function" ? value(state[index]) : value; }]; },
    useRef: initial => react.useState({ current: initial })[0], useCallback: fn => fn,
    useEffect(fn, dependencies) { const index = cursor++; if (!state[index] || dependencies.some((value, i) => value !== state[index][i])) { state[index] = dependencies; effects.push(fn); } } };
  const { cache } = memoryCache(); cache.set("owner", "profile", { ...profile, displayName: "Hero" });
  const auth = { user: { id: "owner", username: "Hero", timeZone: "UTC" }, refreshUser: async () => true,
    confirmDisplayName: (id, name) => { if (auth.user.id === id) auth.user = { ...auth.user, username: name }; } };
  const calls = [], notices = [];
  let save = async body => ({ data: { displayName: body.displayName } });
  const imports = { react, "react-native": { View: "View", Platform: {}, Alert: {}, Linking: {}, StyleSheet: { create: x => x } },
    "react/jsx-runtime": noticeJsxRuntime, "expo-router": { useFocusEffect() {}, router: {} },
    "@expo/vector-icons/MaterialCommunityIcons": "Icon", "../../src/context/AuthContext": { useAuth: () => auth },
    "../../src/components/ui/Primitives": { ScreenShell: "Screen", SurfaceCard: "Card", SectionHeader: "Header", UiText: "Text" },
    "../../src/components/ui/Indicators": { BadgePill: "Badge" }, "../../src/components/NotificationSettings": "Notifications",
    "../../src/components/XPBar": "XP", "../../src/components/LifeInput": "Input", "../../src/ads/native": { NativeAdPrivacyOptions: "Privacy" },
    "../../src/cache/playerData": { playerCache: cache }, "../../src/theme/theme": theme,
    "../../src/api/client": { api: { patch: async (route, body, config) => { calls.push({ route, body, config }); return save(body); } }, apiError: () => ({ message: "Save failed" }) },
    "../../src/api/routes": { apiRoutes: { me: "/me" } }, "../../src/storage/localAccountData": {}, "../../src/notifications/device": {},
    "../../src/feedback/notices": { showGameNotice: (...notice) => notices.push(notice) },
  };
  const exports = {};
  new Function("exports", "require", ts.transpileModule(readFileSync(new URL("../app/(tabs)/profile.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText)(exports, id => imports[id] ?? noticeImport(id, imports) ?? (() => { throw new Error(`Unmocked ${id}`); })());
  const render = () => { cursor = 0; const tree = exports.default(); const pending = effects; effects = []; pending.forEach(fn => fn()); return tree; };
  render();
  return { auth, cache, calls, notices, render, setSave: fn => { save = fn; },
    field: () => nodes(render()).find(n => n.type === "Input"),
    button: label => nodes(render()).find(n => n.props.title === label || n.props.accessibilityLabel === label),
  };
}

test("Profile previews shuffled/manual names without saving, retains drafts on refresh and saves normalized authenticated names", async () => {
  const f = fixture(); assert.equal(f.field().props.value, "Hero");
  f.button("Suggest a fantasy name").props.onPress(); const suggestion = f.field().props.value;
  assert.notEqual(suggestion, "Hero"); assert.equal(f.calls.length, 0);
  f.button("Suggest a fantasy name").props.onPress(); assert.notEqual(f.field().props.value, suggestion);
  f.field().props.onChangeText("  Mira   Dawnmere  "); f.auth.user = { ...f.auth.user, username: "Refreshed Hero", coins: 123 };
  f.render(); assert.equal(f.field().props.value, "  Mira   Dawnmere  ", "background refresh cannot discard an unsaved draft");
  await f.button("Save settings").props.onPress();
  assert.deepEqual(f.calls[0], { route: "/me", body: { displayName: "Mira Dawnmere" }, config: { expectedUserId: "owner" } });
  assert.equal(f.auth.user.username, "Mira Dawnmere"); assert.equal(f.auth.user.coins, 123);
});

test("invalid input, failed saves, same-tick duplicates and late old-account saves cannot overwrite a new account", async () => {
  const f = fixture(); f.field().props.onChangeText("<invalid>"); assert.equal(f.button("Save settings").props.disabled, true);
  await f.button("Save settings").props.onPress(); assert.equal(f.calls.length, 0);
  f.field().props.onChangeText("Saved draft"); f.setSave(async () => { throw new Error("offline"); });
  await f.button("Save settings").props.onPress(); assert.equal(f.field().props.value, "Saved draft"); assert.equal(f.auth.user.username, "Hero");
  let resolve; f.setSave(body => new Promise(r => { resolve = () => r({ data: { displayName: body.displayName } }); }));
  const press = f.button("Save settings").props.onPress; const pending = press(); press();
  assert.equal(f.calls.length, 2, "one previous failed call and one pending call");
  await f.cache.clearUser("owner"); f.auth.user = { id: "other", username: "Other Hero" }; f.render(); f.render();
  resolve(); await pending; await tick(); assert.equal(f.auth.user.username, "Other Hero"); assert.equal(f.field().props.value, "Other Hero");
});
