import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    APPEARANCE_VALUES,
    BODY_TYPES,
    DEFAULT_APPEARANCE,
    EYE_COLOR_IDS,
    HAIR_COLOR_IDS,
    HAIR_IDS,
    normalizeAppearance,
    SKIN_COLOR_IDS
} from "../functions/update-me/appearance.mjs";
import { profilePutRequest } from "../functions/create-profile/logic.mjs";
import { ProfilePatchError, validateProfilePatch } from "../functions/update-me/logic.mjs";

test("appearance contract exposes the canonical body, hair, skin, hair-color, and eye allowlists", () => {
    assert.deepEqual(BODY_TYPES, ["BOY", "GIRL"]);
    assert.equal(HAIR_IDS.length, 20);
    assert.equal(SKIN_COLOR_IDS.length, 16);
    assert.equal(HAIR_COLOR_IDS.length, 20);
    assert.equal(EYE_COLOR_IDS.length, 12);
    assert.deepEqual(DEFAULT_APPEARANCE, {
        bodyType: "BOY",
        hairId: "avatar-v2/hair/windblown-layers",
        skinColorId: "skin_04",
        hairColorId: "brown",
        eyeColorId: "brown"
    });
});

test("legacy and malformed profiles normalize to safe appearance defaults", () => {
    assert.deepEqual(normalizeAppearance({}), DEFAULT_APPEARANCE);
    assert.deepEqual(normalizeAppearance({
        bodyType: { S: "GIRL" },
        hairId: { S: "paid/catalog/hair" },
        skinColorId: { S: "#ffffff" }
    }), {
        ...DEFAULT_APPEARANCE,
        bodyType: "GIRL"
    });
});

test("explicit bald remains null through JSON and DynamoDB while absent or invalid hair keeps the existing default", () => {
    assert.equal(normalizeAppearance({ hairId: null }).hairId, null);
    assert.equal(normalizeAppearance({ hairId: { NULL: true } }).hairId, null);
    assert.deepEqual(validateProfilePatch({ hairId: null }, APPEARANCE_VALUES), { hairId: null });
    for (const hairId of [undefined, "", "bald", false, {}, { NULL: false }]) {
        assert.equal(normalizeAppearance({ hairId }).hairId, DEFAULT_APPEARANCE.hairId);
    }
    assert.throws(() => validateProfilePatch({ hairId: null }, { ...APPEARANCE_VALUES, hairId: HAIR_IDS }),
        error => error.code === "INVALID_HAIR_ID", "older allowlists must not accept an unsupported NULL");
});

test("all 20 built-in hairstyles survive partial PATCH validation and stored-profile normalization", () => {
    const frontend = readFileSync(new URL("../../frontend/src/avatar/appearance.ts", import.meta.url), "utf8");
    const frontendIds = [...frontend.matchAll(/"(avatar-v2\/hair\/[^\"]+)"/g)].map(([, id]) => id);
    assert.deepEqual(frontendIds, HAIR_IDS, "client and server must accept the same hair IDs");
    assert.equal(new Set(HAIR_IDS).size, 20);
    for (const hairId of HAIR_IDS) {
        assert.deepEqual(validateProfilePatch({ hairId }, APPEARANCE_VALUES), { hairId });
        assert.equal(normalizeAppearance({ hairId: { S: hairId } }).hairId, hairId);
    }
});

test("new profiles explicitly store every appearance default", () => {
    const item = profilePutRequest("Evrenthia-Dev", {
        request: { userAttributes: { sub: "appearance-user" } }
    }).Item;
    assert.deepEqual(normalizeAppearance(item), DEFAULT_APPEARANCE);
});

test("profile patch accepts every appearance field independently", () => {
    for (const [field, values] of Object.entries(APPEARANCE_VALUES)) {
        assert.deepEqual(validateProfilePatch({ [field]: values.at(-1) }, APPEARANCE_VALUES), {
            [field]: values.at(-1)
        });
    }
    assert.deepEqual(validateProfilePatch({ skinColorId: "skin_08", eyeColorId: "green" }, APPEARANCE_VALUES), {
        skinColorId: "skin_08",
        eyeColorId: "green"
    });
});

test("profile patch rejects arbitrary bodies, assets, and raw colors", () => {
    const invalid = [
        ["bodyType", "ROBOT", "INVALID_BODY_TYPE"],
        ["hairId", "avatar-v2/hair/paid-hair", "INVALID_HAIR_ID"],
        ["skinColorId", "#ffffff", "INVALID_SKIN_COLOR"],
        ["hairColorId", "rainbow", "INVALID_HAIR_COLOR"],
        ["eyeColorId", "laser", "INVALID_EYE_COLOR"]
    ];
    for (const [field, value, code] of invalid) {
        assert.throws(
            () => validateProfilePatch({ [field]: value }, APPEARANCE_VALUES),
            (error) => error instanceof ProfilePatchError && error.code === code
        );
    }
});

test("GET and PATCH handlers share canonical normalization without touching progression or equipment", () => {
    const getMe = readFileSync(new URL("../functions/get-me/index.mjs", import.meta.url), "utf8");
    const updateMe = readFileSync(new URL("../functions/update-me/index.mjs", import.meta.url), "utf8");
    assert.match(getMe, /normalizeAppearance\(profile\)/);
    assert.match(updateMe, /validateProfilePatch\(body, APPEARANCE_VALUES\)/);
    assert.match(updateMe, /normalizeAppearance\(result\.Attributes\)/);
    assert.doesNotMatch(updateMe, /INVENTORY|EQUIPMENT|coins\s*=|xp\s*=/);
    assert.match(updateMe, /requireActivePlayer/);
});
