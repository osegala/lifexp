import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const routerRoot = dirname(require.resolve("expo-router/package.json"));
const queryPath = require.resolve("query-string");
const read = path => readFileSync(path, "utf8");

/** Execute the installed Router/linking/parser code; mock only platform services.
 * Poison the legacy decoder so a parser-wiring regression fails before a DoS.
 * This is a Node integration test, not an iPhone/Hermes test or a bundle build.
 */
function routerFixture(platform) {
  const cache = new Map();
  let decoderCalls = 0;
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }, localRequire = createRequire(file);
    cache.set(file, module);
    new Function("require", "module", "exports", "__dirname", "__filename", read(file))(id => {
      if (id === "react-native" || id === "expo-modules-core") return { Platform: { OS: platform } };
      if (id === "expo-linking") return { addEventListener: () => ({ remove() {} }), createURL: path => `frontend://${path}` };
      if (id === "decode-uri-component") return () => { decoderCalls++; throw new Error("Legacy decoder invoked"); };
      const target = localRequire.resolve(id);
      if (target === join(routerRoot, "build/react-navigation/native/index.js")) {
        return { ...require("expo-router/build/react-navigation/core/validatePathConfig"), getActionFromState() {} };
      }
      if (target === join(routerRoot, "build/fork/useLinking.js")) return { getInitialURLWithTimeout: async () => null };
      return target.startsWith(join(routerRoot, "build") + "/") || target === queryPath ? load(target) : localRequire(id);
    }, module, module.exports, dirname(file), file);
    return module.exports;
  }
  const leaf = route => ({ route, children: [] });
  const routes = { route: "", children: [
    { route: "(tabs)", children: ["dashboard", "tasks", "base", "avatar", "shop"].map(leaf) },
    ...["login", "register", "premium", "base-interior"].map(leaf),
  ] };
  const context = () => {}; context.keys = () => [];
  const linking = load(require.resolve("expo-router/build/getLinkingConfig"))
    .getLinkingConfig(routes, context, () => ({ segments: [] }), { metaOnly: true, skipGenerated: true });
  const focus = require("expo-router/build/fork/findFocusedRoute").findFocusedRoute;
  return { linking, focus, load, calls: () => decoderCalls,
    parse: path => linking.getStateFromPath(path, linking.config) };
}

for (const platform of ["ios", "android", "web"]) {
  test(`${platform}: installed Expo Router parses valid and malformed queries without invoking the legacy decoder`, () => {
    const f = routerFixture(platform);
    for (const name of ["dashboard", "tasks", "base", "avatar", "shop", "login", "register", "premium"]) {
      const state = f.parse(`/${name}?title=Caf%C3%A9+%E2%9C%A8&tag=one&tag=two&empty=&flag`);
      const route = f.focus(state);
      assert.equal(route.name, name);
      assert.equal(route.params.title, "Café ✨"); assert.deepEqual(route.params.tag, ["one", "two"]);
      assert.equal(route.params.empty, ""); assert.equal(route.params.flag, "");
      const again = f.focus(f.parse(f.linking.getPathFromState(state, f.linking.config)));
      assert.equal(again.name, name); assert.equal(again.params.title, route.params.title);
    }
    const malformed = "%DE%AD".repeat(10_000);
    const query = `value=${malformed}&${malformed}=key&mixed=%C2%GG&percent=%&encoded=%2525`;
    const params = f.focus(f.parse(`/tasks?${query}`)).params;
    const expected = new URLSearchParams(query);
    for (const [key, value] of expected) assert.equal(params[key], value);
    assert.equal(f.calls(), 0);
  });
}

test("the legacy fallback is still affected: the decoder trap detects its parse call", () => {
  const f = routerFixture("ios");
  const legacy = f.load(require.resolve("expo-router/build/react-navigation/core/getStateFromPath"));
  assert.throws(() => legacy.getStateFromPath("/tasks?probe=small", { screens: { tasks: "tasks" } }), /Legacy decoder invoked/);
  assert.equal(f.calls(), 1, "positive control: instrumentation must detect unsafe fallback use");
});

function runtimeSources() {
  return ["app", "src"].flatMap(directory => {
    const root = new URL(`../${directory}/`, import.meta.url);
    return readdirSync(root, { recursive: true }).filter(path => /\.tsx?$/.test(path) && !path.startsWith("dev/"))
      .map(path => ({ path: `${directory}/${path}`, source: read(new URL(path, root)) }));
  });
}

test("application runtime does not introduce a manual linking parser or directly import the advisory packages", () => {
  for (const { path, source } of runtimeSources()) {
    assert.doesNotMatch(source, /\bNavigationContainer\b|\bgetStateFromPath\b|["'](?:query-string|decode-uri-component|zod(?:\/[^"']*)?)["']/, path);
  }
});

test("only the two lint dependencies consume Zod after the Expo CLI patch", () => {
  const packages = JSON.parse(read(new URL("../package-lock.json", import.meta.url))).packages;
  const consumers = Object.entries(packages).filter(([, p]) => p.dependencies?.zod || p.peerDependencies?.zod).map(([path]) => path);
  assert.deepEqual(consumers.sort(), ["node_modules/eslint-plugin-react-hooks", "node_modules/zod-validation-error"]);
  const cli = require("expo/package.json").dependencies["@expo/cli"];
  assert.ok(cli, "Expo's CLI remains a dependency even though it is tooling, not native application code");
});
