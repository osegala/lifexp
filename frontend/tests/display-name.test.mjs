import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDisplayName, suggestDisplayName } from "../src/profile/displayName.ts";
import { normalizeDisplayName as serverName, validateProfilePatch } from "../../backend/functions/update-me/logic.mjs";

test("display name normalization has frontend/server parity, Unicode names and explicit character/length bounds", () => {
  for (const input of ["  Mira   Dawnmere  ", "Éowyn", "O’Neal", "A-1.", "Li\u0301", "", "   ", "\nMira", "A\tB", "<script>", "A😀", "A\u202eB", "A\u200bB", ".", null, "A".repeat(101)]) {
    assert.equal(normalizeDisplayName(input), serverName(input));
  }
  assert.equal(serverName("  Mira\u00a0 Dawnmere  "), "Mira Dawnmere");
  assert.equal(serverName("A".repeat(100)), "A".repeat(100));
  for (const input of ["\nMira", "A\tB", "<script>", "A😀", "A\u202eB", "A\u200bB", ".", null, "A".repeat(101)]) {
    assert.equal(serverName(input), null);
    assert.throws(() => validateProfilePatch({ displayName: input }), { code: "INVALID_DISPLAY_NAME" });
  }
  assert.deepEqual(validateProfilePatch({ displayName: "  Mira  Dawnmere " }), { displayName: "Mira Dawnmere" });
  for (const field of ["email", "userId", "coins", "xp", "subscriptionStatus"]) assert.throws(() => validateProfilePatch({ [field]: "x" }));
});

test("curated offline suggestions are valid, bounded and change even with a repeated random sample", () => {
  const names = new Set(); let current = "";
  for (let i = 0; i < 144; i++) {
    const name = suggestDisplayName("", () => i / 144);
    assert.equal(normalizeDisplayName(name), name); names.add(name);
    const next = suggestDisplayName(current, () => 0); assert.notEqual(next, current); current = next;
  }
  assert.equal(names.size, 144);
  for (const sample of [-1, 1, NaN]) assert.ok(normalizeDisplayName(suggestDisplayName("", () => sample)));
});
