import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import * as theme from "../src/theme/theme.ts";

const require = createRequire(import.meta.url);
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
function field(OS, tone) {
  let cursor = 0; const state = [];
  const react = {
    useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }]; },
    useRef(current) { const i = cursor++; if (!(i in state)) state[i] = { current }; return state[i]; },
  };
  const imports = { react, "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { Platform: { OS }, TextInput: "TextInput", View: "View", Pressable: "Pressable", StyleSheet: { create: x => x } },
    "@expo/vector-icons/MaterialCommunityIcons": "Icon", "../theme/theme": theme,
    "../utils/focus": { isFocusVisible: () => true }, "./ui/FantasyMaterial": "Material" };
  const code = ts.transpileModule(readFileSync(new URL("../src/components/LifeInput.tsx", import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)(id => { assert.ok(id in imports, id); return imports[id]; }, exports);
  let value = "Fixture-only-123!", edits = 0;
  const render = (extra = {}) => { cursor = 0; return exports.default({ tone, secureTextEntry: true,
    value, onChangeText: next => { edits++; value = next; }, ...extra }); };
  const input = extra => nodes(render(extra)).find(n => n.type === "TextInput");
  const toggle = extra => nodes(render(extra)).find(n => n.type === "Pressable");
  return { input, toggle, render, edits: () => edits };
}

test("password eyes start hidden, preserve text/ref/focus and toggle independently on iOS, Android and web", () => {
  for (const OS of ["ios", "android", "web"]) for (const tone of ["legacy", "parchment"]) {
    const password = field(OS, tone), confirmation = field(OS, tone);
    assert.equal(password.input().props.secureTextEntry, true);
    assert.equal(confirmation.input().props.secureTextEntry, true);
    assert.equal(password.toggle().props.accessibilityLabel, "Show password");
    const ref = password.input().props.ref; let focusCalls = 0, prevented = 0;
    ref.current = { isFocused: () => true, focus: () => { focusCalls++; } };
    password.toggle().props.onPressIn({ preventDefault() { prevented++; } });
    password.toggle().props.onPress();
    assert.equal(password.input().props.ref, ref, "keep the same mounted input");
    assert.equal(password.input().props.value, "Fixture-only-123!");
    assert.equal(password.input().props.secureTextEntry, false);
    assert.equal(password.toggle().props.accessibilityLabel, "Hide password");
    assert.equal(password.toggle().props["aria-pressed"], true);
    assert.equal(confirmation.input().props.secureTextEntry, true);
    assert.equal(focusCalls, 1); assert.equal(prevented, OS === "web" ? 1 : 0);
    password.toggle().props.onPress();
    assert.equal(password.input().props.secureTextEntry, true);
    assert.equal(password.edits(), 0, "visibility is never a password edit");
    assert.equal(password.input().props.autoCapitalize, "none");
    assert.equal(password.input().props.autoCorrect, false);
    assert.ok(password.toggle().props.style.minHeight >= 44 && password.toggle().props.style.width >= 44);
    assert.equal(password.toggle({ editable: false }).props.disabled, true);
    assert.equal(nodes(password.render({ secureTextEntry: false })).some(n => n.type === "Pressable"), false);
  }
});

test("login, both registration fields and recovery new-password fields use the shared secure input", () => {
  for (const [file, count] of [["../app/login.tsx", 1], ["../src/components/AccountRegistrationForm.tsx", 3], ["../src/components/PasswordRecovery.tsx", 1]]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let found = 0;
    function visit(node) {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(ast) === "LifeInput"
        && node.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === "secureTextEntry")) found++;
      ts.forEachChild(node, visit);
    }
    visit(ast); assert.equal(found, count, file);
  }
});
