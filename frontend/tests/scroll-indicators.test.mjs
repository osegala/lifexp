import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

test("every production scroll/list explicitly hides both indicators without disabling scrolling", () => {
  const found = [];
  function audit(folder) {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      if (item.name === "dev") continue;
      const path = new URL(`${item.name}${item.isDirectory() ? "/" : ""}`, folder);
      if (item.isDirectory()) { audit(path); continue; }
      if (!item.name.endsWith(".tsx")) continue;
      const ast = ts.createSourceFile(fileURLToPath(path), readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      function visit(node) {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(ScrollView|FlatList|SectionList|VirtualizedList)$/.test(node.tagName.getText(ast))) {
          const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(prop => [prop.name.getText(ast), prop.initializer?.getText(ast)]));
          const label = `${path.pathname}:${ast.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
          assert.equal(attrs.get("showsVerticalScrollIndicator"), "{false}", label);
          assert.equal(attrs.get("showsHorizontalScrollIndicator"), "{false}", label);
          assert.notEqual(attrs.get("scrollEnabled"), "{false}", label);
          found.push(label);
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
    }
  }
  audit(new URL("../app/", import.meta.url)); audit(new URL("../src/", import.meta.url));
  assert.equal(found.length, 11, "audit must include the shared shell, creation modal, nested scrollers and virtualized lists");
});
