import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { PNG } from "pngjs";
import ts from "typescript";

import * as appearance from "../src/avatar/appearance.ts";
import { avatarTintMatrix, grayscaleTintMatrix } from "../src/avatar/colorize.ts";
import * as colorize from "../src/avatar/colorize.ts";
import * as spriteLayout from "../src/avatar/spriteLayout.ts";
import { HAIR_COLOR_IDS as serverHairColors, normalizeAppearance as serverAppearance } from "../../backend/functions/update-me/appearance.mjs";

const originals = [
  ["close-waves", "cadad82945dd866a329321cf28284d1785b086e52862d63de2f32d2c892471f1"],
  ["tapered-coils", "ce343b93c65f3c4f07637023adba5d182aa018cc3f539ce1235eb835f21e6980"],
  ["cornrows", "a6756641f093a0f9c347ff64d2c0e6d089aa2a40981c58d1a6ebdb42b0bae25f"],
  ["loc-updo", "5992c5bb2c77c2fb256f44993169331acb2071313d5133791dd18dd49ae0b39c"],
  ["two-strand-twists", "d95e5e817c2c8c857a50a2ee36f498cd7a6109de1a862b8dcc9f9f8af4eaae48"],
  ["rounded-curls", "d3e218ae9102ebdf2f04c9cc03c9b806ea785b1ba3079268dc4174e9dccba87d"],
  ["box-braids", "012ab2a572002e95a42b4a70643c71026f7aaad535d0e08e9af0c5aea2d59918"],
  ["twin-puffs", "e13be1b48fa0b6cbff698e9b24e9582db6be477fc562299f075bc3a2a458b249"],
  ["bantu-knots", "147552ac3d21f54b9a3a8b9bec6107bd129c154c40fc1e2f93cfbe697f2be9a1"],
  ["half-up-twists", "0f0b8c44a3b7c7929453ef0c465189371a899e419a3ba2c8a99834ebd4e142d8"],
];
const read = relative => readFileSync(new URL(relative, import.meta.url), "utf8");
const require = createRequire(import.meta.url);
function load(relative, require) {
  const exports = {};
  new Function("exports", "require", "__DEV__", ts.transpileModule(read(relative), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText)(exports, require, false);
  return exports;
}
const registry = load("../src/avatar/assetRegistry.ts", path => path.endsWith(".json")
  ? JSON.parse(read(`../src/avatar/${path}`)) : path);
const apply = (matrix, pixel) => [0, 5, 10, 15].map(offset => pixel.reduce(
  (sum, value, index) => sum + value * matrix[offset + index], matrix[offset + 4],
));

test("palette refinements preserve every saved color ID, neutral options and reviewed hair/audio bytes", () => {
  assert.deepEqual(appearance.HAIR_COLORS.map(c => c.id), serverHairColors);
  assert.equal(new Set(appearance.HAIR_COLORS.map(c => c.color)).size, 20);
  for (const [id, color] of [["platinum", "#E5DED0"], ["silver", "#B8BDC5"], ["gray", "#73757C"],
    ["blue", "#356DB2"], ["teal", "#278A85"], ["green", "#4F8B4B"], ["purple", "#7552A3"], ["pink", "#C65D88"], ["deep_red", "#722B38"]]) {
    assert.equal(appearance.HAIR_COLORS.find(c => c.id === id).color, color);
  }
  for (const { path, sha256 } of JSON.parse(read("./fixtures/appearance-audio-assets.json"))) {
    assert.equal(createHash("sha256").update(readFileSync(new URL(`../${path}`, import.meta.url))).digest("hex"), sha256, path);
  }
});

test("every original hair source retains alpha edges and ordered strand shading with every color on both filter paths", () => {
  const sources = new Set(appearance.HAIR_STYLE_IDS.flatMap(id => registry.getEquippedCharacterSprites([], id, "HAIR")
    .filter(s => s.tint === "hair").map(s => s.source)));
  assert.equal(sources.size, 20);
  for (const source of sources) {
    const png = PNG.sync.read(readFileSync(new URL(`../src/avatar/${source}`, import.meta.url)));
    let edge, transparent, shadow, highlight;
    const light = p => .2126 * p[0] + .7152 * p[1] + .0722 * p[2];
    for (let i = 0; i < png.data.length; i += 4) {
      const alpha = png.data[i + 3];
      if (alpha === 0 && !transparent) transparent = [...png.data.subarray(i, i + 4)].map(v => v / 255);
      if (alpha > 0 && alpha < 255 && !edge) edge = [...png.data.subarray(i, i + 4)].map(v => v / 255);
      if (alpha !== 255) continue;
      const pixel = [...png.data.subarray(i, i + 4)].map(v => v / 255);
      if (!shadow || light(pixel) < light(shadow)) shadow = pixel;
      if (!highlight || light(pixel) > light(highlight)) highlight = pixel;
    }
    assert.ok(transparent && edge && shadow && highlight, source);
    assert.ok(light(highlight) > light(shadow), `${source}: source strand contrast`);
    for (const { color } of appearance.HAIR_COLORS) for (const space of ["sRGB", "linearRGB"]) {
      const matrix = avatarTintMatrix("hair", color, space);
      for (const pixel of [transparent, edge, shadow, highlight]) {
        const tinted = apply(matrix, pixel);
        assert.equal(tinted[3], pixel[3], `${source} ${color}: exact alpha`);
        assert.ok(tinted.every(v => v >= 0 && v <= 1), "no clipped highlights or lifted opaque edges");
      }
      assert.ok(light(apply(matrix, highlight)) > light(apply(matrix, shadow)), `${source} ${color}: painted shading stays ordered`);
    }
  }
});

test("new hairstyle PNGs are byte-identical imports with full-canvas RGBA and preserved alpha", () => {
  assert.deepEqual(appearance.HAIR_STYLE_IDS.slice(10), originals.map(([slug]) => `avatar-v2/hair/${slug}`));
  for (const [slug, hash] of originals) {
    const buffer = readFileSync(new URL(`../assets/avatar/v2/hair/${slug}.png`, import.meta.url));
    assert.equal(createHash("sha256").update(buffer).digest("hex"), hash, slug);
    assert.equal(buffer[25], 6, "RGBA PNG, not a flattened background");
    const png = PNG.sync.read(buffer);
    assert.equal(png.width, 1254);
    assert.equal(png.height, 1254);
    assert.ok(png.data.some((value, index) => index % 4 === 3 && value === 0));
    assert.ok(png.data.some((value, index) => index % 4 === 3 && value > 0 && value < 255));
  }
});

test("all 20 built-in styles resolve to assets, with existing hat clipping retained", () => {
  assert.equal(appearance.DEFAULT_APPEARANCE.hairId, "avatar-v2/hair/windblown-layers");
  assert.deepEqual(registry.getCosmeticAssetIds("hair"), [...appearance.HAIR_STYLE_IDS]);
  for (const hairId of appearance.HAIR_STYLE_IDS) {
    const resolved = registry.getEquippedCharacterSprites([], hairId, "HAIR");
    assert.ok(resolved.length > 0, hairId);
    assert.ok(resolved.some(sprite => sprite.layer === "hairFront"));
    for (const sprite of resolved) {
      assert.ok(readFileSync(new URL(`../src/avatar/${sprite.source}`, import.meta.url)).length > 0);
      assert.equal(sprite.tint, sprite.key.endsWith("-details") ? undefined : "hair");
      assert.equal(sprite.fullOutfit, undefined);
      if (sprite.frame) {
        assert.ok(sprite.frame.destination.width > 0 && sprite.frame.destination.height > 0);
        assert.equal(sprite.frame.crop.sourceWidth, 1254);
        assert.equal(sprite.frame.crop.sourceHeight, 1254);
      }
    }
  }
  for (const hat of ["starlight-hat", "frostbound-hat", "celestial-acolyte-hat"]) {
    const parts = registry.getEquippedCharacterSprites([
      { id: hat, type: "HAT", imageUrl: `avatar-v2/hats/${hat}` },
    ], hat, "HAT");
    assert.ok(parts.length > 0);
    assert.equal(Boolean(parts[0].hairClip), hat !== "celestial-acolyte-hat");
  }
});

test("AvatarRenderer includes every hairstyle on both bodies without changing body sprites", () => {
  const imports = {
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { View: "View", Text: "Text", Image: "Image", StyleSheet: { create: value => value } },
    "../avatar/assetRegistry": registry,
    "../avatar/cosmeticCatalog": load("../src/avatar/cosmeticCatalog.ts", require),
    "../avatar/appearance": appearance,
    "../theme/theme": load("../src/theme/theme.ts", require),
    "./CharacterSpriteLayers": { default: "CharacterSpriteLayers", __esModule: true },
  };
  const Avatar = load("../src/components/AvatarRenderer.tsx", id => {
    assert.ok(id in imports, `Unexpected renderer import: ${id}`);
    return imports[id];
  }).default;
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes)
    : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  for (const bodyType of ["BOY", "GIRL"]) {
    let baselineBody;
    for (const hairId of [null, ...appearance.HAIR_STYLE_IDS]) {
      const tree = Avatar({ bodyType, hairId, cosmetics: [], hairColorId: "purple" });
      const { sprites, tintColors } = nodes(tree).find(node => node.type === "CharacterSpriteLayers").props;
      const hair = sprites.filter(sprite => sprite.layer.startsWith("hair"));
      assert.deepEqual(hair.map(sprite => sprite.key).sort(),
        registry.getEquippedCharacterSprites([], hairId, "HAIR").map(sprite => sprite.key).sort());
      const body = sprites.filter(sprite => sprite.key.startsWith(`base-body:${bodyType}`));
      assert.ok(body.length > 0, bodyType);
      baselineBody ??= body;
      assert.deepEqual(body, baselineBody, "a hairstyle must not move or clip the body");
      assert.equal(tintColors.hair, appearance.HAIR_COLORS.find(color => color.id === "purple").color);
    }
    for (const cosmetics of [undefined, [{ id: "starlight-hat", type: "HAT", imageUrl: "avatar-v2/hats/starlight-hat" }]]) {
      const tree = Avatar({ bodyType, hairId: null, cosmetics, hatId: cosmetics?.[0].id, skinColorId: "skin_16" });
      const { sprites, tintColors } = nodes(tree).find(node => node.type === "CharacterSpriteLayers").props;
      assert.equal(sprites.filter(sprite => sprite.layer.startsWith("hair")).length, 0, "bald must not restore starter hair");
      assert.ok(sprites.some(sprite => sprite.region === "head"));
      assert.equal(tintColors.skin, appearance.SKIN_COLORS.at(-1).color);
      if (cosmetics) assert.ok(sprites.some(sprite => sprite.layer === "headwear"));
    }
    const legacy = nodes(Avatar({ bodyType })).find(node => node.type === "CharacterSpriteLayers").props;
    assert.ok(legacy.sprites.some(sprite => sprite.layer.startsWith("hair")), "undefined keeps the existing starter preview");
  }
});

test("each skin palette change creates a fresh native SVG filter graph for both bodies and equipped cosmetics", () => {
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  for (const OS of ["ios", "android"]) {
    const imports = { "react/jsx-runtime": require("react/jsx-runtime"), react: { useId: () => ":skin-preview:" },
      "react-native": { Platform: { OS } }, "../avatar/spriteLayout": spriteLayout, "../avatar/colorize": colorize,
      "react-native-svg": { __esModule: true, default: "Svg", ...Object.fromEntries(
        ["ClipPath", "Defs", "FeColorMatrix", "FeComposite", "Filter", "G", "Image", "Path", "Rect", "Use"].map(name => [name, name])) } };
    const Layers = load("../src/components/CharacterSpriteLayers.tsx", id => { assert.ok(id in imports, id); return imports[id]; }).default;
    for (const bodyType of ["BOY", "GIRL"]) {
      const cosmetics = [{ id: "forest-tunic", type: "TOP", imageUrl: "forest-tunic.png" },
        { id: "starlight-hat", type: "HAT", imageUrl: "avatar-v2/hats/starlight-hat" }];
      const clothing = registry.getEquippedCharacterSprites(cosmetics, "forest-tunic", "TOP");
      const sprites = [...registry.resolveSpriteSet(`base-body:${bodyType}`, registry.getBaseBodySprites(bodyType, clothing)),
        ...clothing, ...registry.getEquippedCharacterSprites([], appearance.HAIR_STYLE_IDS[0], "HAIR"),
        ...registry.getEquippedCharacterSprites(cosmetics, "starlight-hat", "HAT")];
      const keys = new Set();
      for (const { color } of appearance.SKIN_COLORS) {
        const tintColors = { skin: color, hair: "#684735", eyes: "#76503A" };
        const tree = Layers({ sprites, tintColors });
        const filter = nodes(tree).find(n => n.type === "Filter" && n.props.id.endsWith("-tint-skin"));
        assert.deepEqual(nodes(filter).find(n => n.type === "FeColorMatrix").props.values,
          avatarTintMatrix("skin", color, OS === "android" ? "sRGB" : "linearRGB"));
        assert.equal(tree.key, Layers({ sprites, tintColors }).key, "unchanged palettes must retain their native graph");
        keys.add(tree.key);
        const skinLayers = sprites.flatMap((sprite, index) => sprite.tint === "skin" ? [index] : []);
        assert.ok(skinLayers.length > 1, "face and other visible body regions share the tint");
        for (const index of skinLayers) assert.equal(nodes(tree).find(n => n.props.id === `skin-preview-sprite-${Array.from(sprites[index].key, c => c.codePointAt(0).toString(16)).join("-")}-image`).props.filter,
          "url(#skin-preview-tint-skin)");
        assert.ok(nodes(tree).some(n => n.type === "Filter" && n.props.id.endsWith("-neutral-details")));
      }
      assert.equal(keys.size, 16, "every palette choice replaces stale native filter definitions immediately");
    }
  }
});

test("close-fitting styles shrink around their hairlines; Box Braids preserves the complete source silhouette", () => {
  const fitting = [
    ["close-waves", 674, 0.196, 0.15],
    ["tapered-coils", 725, 0.18816, 0.15936],
    ["cornrows", 529, 0.2352, 0.17472],
    ["bantu-knots", 518, 0.3, 0.243],
  ];
  for (const [slug, anchorY, sx, sy] of fitting) {
    const parts = registry.getEquippedCharacterSprites([], `avatar-v2/hair/${slug}`, "HAIR");
    for (const { frame } of parts) {
      assert.deepEqual(frame.crop, { x: 0, y: 0, width: 1254, height: 1254, sourceWidth: 1254, sourceHeight: 1254 });
      assert.deepEqual(frame.destination, {
        x: 627 - 628 * sx, y: 110 - anchorY * sy, width: 1254 * sx, height: 1254 * sy,
      });
    }
  }
  const genericFringe = "M0 -64H1254V158H708Q702 168 695 200H559Q552 168 546 158H0Z";
  for (const hairId of appearance.HAIR_STYLE_IDS.slice(10)) {
    const parts = registry.getEquippedCharacterSprites([], hairId, "HAIR");
    const front = parts.find(part => part.layer === "hairFront");
    const drape = parts.find(part => part.layer === "hairDrape");
    if (hairId.endsWith("/box-braids")) {
      assert.equal(parts.length, 1, "do not double-composite or hide braids behind the face");
      assert.equal(front.clipPath, undefined, "no custom fringe boundary may cut the authored strands");
      assert.equal(front.frame.sourceClipPath, undefined);
      assert.deepEqual(front.frame.crop, { x: 0, y: 0, width: 1254, height: 1254, sourceWidth: 1254, sourceHeight: 1254 });
      assert.deepEqual(front.frame.destination, { x: 375.8, y: -2.4, width: 501.6, height: 501.6 });
      assert.equal(front.frame.destination.width / front.frame.crop.width,
        front.frame.destination.height / front.frame.crop.height, "never stretch Box Braids wider than it is tall");
    } else {
      assert.equal(drape.clipPath, undefined, "long hanging hair remains intact behind the head");
      assert.equal(front.clipPath, genericFringe, hairId);
    }
  }
});

test("Long Shag and High Ponytail lift all pieces eight units without resizing or recropping", () => {
  for (const [slug, x, y, width, height, ax, ay, sx, sy, oldTargetY] of [
    ["high-ponytail", 194, 42, 953, 1171, 577, 680, 0.33, 0.285, 187],
    ["long-shag", 175, 61, 901, 1111, 630, 700, 0.30, 0.255, 188],
  ]) {
    const parts = registry.getEquippedCharacterSprites([], `avatar-v2/hair/${slug}`, "HAIR");
    assert.equal(parts.length, slug === "high-ponytail" ? 3 : 2);
    for (const { frame } of parts) {
      assert.deepEqual(frame.crop, { x, y, width, height, sourceWidth: 1254, sourceHeight: 1254 });
      assert.deepEqual(frame.destination, {
        x: 627 + (x - ax) * sx, y: oldTargetY - 8 + (y - ay) * sy,
        width: width * sx, height: height * sy,
      });
    }
    if (slug === "high-ponytail") assert.equal(parts.find(part => part.hairPart === "ponytail").layer, "hairBack");
  }
});

test("hair neutralization preserves existing grayscale output, eye output, contrast, and alpha for every swatch", () => {
  for (const { color } of appearance.HAIR_COLORS) {
    const matrix = avatarTintMatrix("hair", color), old = grayscaleTintMatrix(color);
    assert.deepEqual(matrix.slice(15), [0, 0, 0, 1, 0]);
    for (let gray = 0; gray <= 255; gray++) {
      const pixel = [gray / 255, gray / 255, gray / 255, gray / 255];
      apply(matrix, pixel).forEach((value, index) => assert.ok(Math.abs(value - apply(old, pixel)[index]) < 1e-12));
    }
    const shadow = apply(matrix, [0.1, 0.07, 0.04, 0.25]);
    const highlight = apply(matrix, [0.8, 0.6, 0.4, 0.75]);
    assert.equal(shadow[3], 0.25);
    assert.equal(highlight[3], 0.75);
    highlight.slice(0, 3).forEach((value, index) => assert.ok(value > shadow[index]));
    // White is the upper bound: black hair cannot acquire washed-out white highlights.
    assert.deepEqual(apply(matrix, [1, 1, 1, 1]).map(v => Math.round(v * 255)),
      apply(old, [1, 1, 1, 1]).map(v => Math.round(v * 255)));
  }
  for (const { color } of appearance.EYE_COLORS) assert.deepEqual(avatarTintMatrix("eyes", color), grayscaleTintMatrix(color));
});

test("iOS linear hair filters match selected swatches instead of lifting blacks and washing out chroma", () => {
  const linear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const encoded = v => v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055;
  const rendered = (color, gray, space) => apply(avatarTintMatrix("hair", color, space),
    [gray, gray, gray].map(v => space === "linearRGB" ? linear(v) : v).concat(.37))
    .map((v, i) => i === 3 || space === "sRGB" ? v : encoded(v));
  const finalSwatches = new Set();
  for (const { color } of appearance.HAIR_COLORS) {
    const rgb = [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16));
    for (const space of ["sRGB", "linearRGB"]) {
      const white = rendered(color, 1, space);
      assert.deepEqual(white.slice(0, 3).map(v => Math.round(v * 255)), rgb, `${color} ${space}: no gamma lift`);
      assert.equal(white[3], .37);
      let previous = [-1, -1, -1];
      for (const gray of [0, .1, .25, .5, .75, 1]) {
        const pixel = rendered(color, gray, space);
        assert.equal(pixel[3], .37);
        pixel.slice(0, 3).forEach((v, i) => { assert.ok(v > previous[i] && v >= 0 && v <= 1); });
        previous = pixel;
      }
    }
    finalSwatches.add(rendered(color, .75, "linearRGB").slice(0, 3).map(v => Math.round(v * 255)).join(","));
  }
  assert.equal(finalSwatches.size, 20, "every saved palette choice remains visually distinct");
  const black = rendered(appearance.HAIR_COLORS.find(c => c.id === "black").color, .8, "linearRGB");
  assert.ok(black[0] > black[1] && black[1] > black[2], "black retains subtle warm highlights");
  assert.ok(black[0] * 255 < 28, "black cannot become the old lifted gray-brown");
});

test("source-calibrated hair shading retains a bounded monotonic ramp, alpha and every original sprite", () => {
  const profiles = JSON.parse(read("./fixtures/hair-source-profiles.json")).sources;
  assert.equal(profiles.length, 20);
  const clamp = v => Math.max(0, Math.min(1, v));
  for (const profile of profiles) {
    const bytes = readFileSync(new URL(`../src/avatar/${profile.source}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), profile.sha256, "source calibration cannot silently outlive an image change");
    const style = `avatar-v2/hair/${profile.style}`;
    for (const space of ["sRGB", "linearRGB"]) {
      const pivot = profile[space === "sRGB" ? "sRGBPivot" : "linearRGBPivot"];
      const matrices = colorize.hairShadingMatrices(style, space);
      assert.ok(pivot > 0 && pivot < 1);
      assert.ok(Math.abs(matrices.shadow[0] - .2126 / pivot) < 1e-9);
      for (const { color } of appearance.HAIR_COLORS) {
        let previous = [-1, -1, -1];
        for (const light of [0, pivot / 2, pivot, (pivot + 1) / 2, 1]) {
          const pixel = [light, light, light, .37];
          const low = apply(matrices.shadow, pixel).map(clamp), high = apply(matrices.highlight, pixel).map(clamp);
          const shaded = low.map((v,i)=>v*.72+high[i]*.28);
          const result = apply(avatarTintMatrix("hair", color, space), shaded);
          assert.ok(Math.abs(result[3] - .37) < 1e-12, "translucent strand edges retain their alpha");
          result.slice(0,3).forEach((v,i) => assert.ok(v > previous[i] && v >= 0 && v <= 1, "shadows/highlights never flatten or clip"));
          previous = result;
          if (light === pivot) assert.ok(Math.abs(shaded[0] - .72) < 1e-12);
        }
      }
      assert.deepEqual(matrices.shadow.slice(15), [0,0,0,1,0]);
      assert.deepEqual(matrices.highlight.slice(15), [0,0,0,1,0]);
    }
  }
});

test("all skin tones, hair IDs and bald survive per-user cache reload, logout/cache-clear and server login normalization", async () => {
  const store = new Map();
  const storage = {
    getItemAsync: async key => store.get(key) ?? null,
    setItemAsync: async (key, value) => { store.set(key, value); },
    deleteItemAsync: async key => { store.delete(key); },
  };
  const reload = () => load("../src/avatar/localAppearance.ts", id => ({
    "expo-secure-store": storage, "react-native": { Platform: { OS: "ios" } }, "./appearance": appearance,
  })[id]);
  for (const [index, hairId] of [null, ...appearance.HAIR_STYLE_IDS].entries()) {
    for (const { id: hairColorId } of appearance.HAIR_COLORS) {
      const saved = { ...appearance.DEFAULT_APPEARANCE, bodyType: "GIRL", hairId, hairColorId,
        skinColorId: appearance.SKIN_COLORS[index % appearance.SKIN_COLORS.length].id };
      assert.deepEqual(serverAppearance(saved), saved, "server retains saved style/color rather than substituting a default");
      await reload().setLocalAppearance("alice", saved);
      assert.deepEqual(await reload().getLocalAppearance("alice"), saved);
      assert.deepEqual(await reload().getLocalAppearance("bob"), appearance.DEFAULT_APPEARANCE);
      await reload().clearLocalAppearance("alice");
      const restored = await appearance.loadPreferredAppearance(async () => saved,
        () => reload().getLocalAppearance("alice"), value => reload().setLocalAppearance("alice", value));
      assert.deepEqual(restored, saved);
      assert.deepEqual(await reload().getLocalAppearance("alice"), saved);
    }
  }
});

test("rapid style changes never retarget an existing body/eye SVG reference to a different source or frame", () => {
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  const imports = { "react/jsx-runtime": require("react/jsx-runtime"), react: { useId: () => ":switching:" },
    "react-native": { Platform: { OS: "ios" } }, "../avatar/spriteLayout": spriteLayout, "../avatar/colorize": colorize,
    "react-native-svg": { __esModule: true, default: "Svg", ...Object.fromEntries(
      ["ClipPath", "Defs", "FeColorMatrix", "FeComposite", "Filter", "G", "Image", "Path", "Rect", "Use"].map(name => [name, name])) } };
  const Layers = load("../src/components/CharacterSpriteLayers.tsx", id => imports[id]).default;
  for (const bodyType of ["BOY", "GIRL"]) {
    const body = registry.resolveSpriteSet(`base-body:${bodyType}`, registry.getBaseBodySprites(bodyType, []));
    const referenceSources = new Map(), graphKeys = new Map();
    for (const hairId of [null, ...appearance.HAIR_STYLE_IDS, ...appearance.HAIR_STYLE_IDS.toReversed(), null]) {
      const hair = registry.getEquippedCharacterSprites([], hairId, "HAIR");
      // Reproduce insertion before the face/eyes, rather than only appending hair.
      const sprites = [...hair.filter(s => s.layer === "hairBack"), ...body, ...hair.filter(s => s.layer !== "hairBack")];
      const props = { sprites, tintColors: { skin: "#c78c60", hair: "#684735", eyes: "#76503A" } };
      const tree = Layers(props), all = nodes(tree), ids = all.filter(n => n.props.id).map(n => n.props.id);
      assert.equal(new Set(ids).size, ids.length, "definitions must be unique");
      assert.equal(tree.key, Layers(props).key, "normal rerenders retain the native graph");
      for (const definition of all.filter(n => n.props.id?.endsWith("-image"))) {
        const images = nodes(definition).filter(n => n.type === "Image").map(n => n.props);
        if (referenceSources.has(definition.props.id)) assert.deepEqual(images, referenceSources.get(definition.props.id));
        referenceSources.set(definition.props.id, images);
      }
      for (const use of all.filter(n => n.type === "Use")) assert.ok(ids.includes(use.props.href.slice(1)));
      if (graphKeys.has(hairId)) assert.equal(tree.key, graphKeys.get(hairId));
      graphKeys.set(hairId, tree.key);
    }
    assert.equal(new Set(graphKeys.values()).size, 21, "every different style replaces the complete native graph");
  }
});

test("every hairstyle/color/hat combination composes on both bodies with skin, outfit and background coverage", () => {
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  let instance = 0;
  const svg = { __esModule: true, default: "Svg", ...Object.fromEntries(
    ["ClipPath", "Defs", "FeColorMatrix", "FeComposite", "Filter", "G", "Image", "Path", "Rect", "Use"].map(n => [n, n])) };
  const Layers = load("../src/components/CharacterSpriteLayers.tsx", id => ({ "react/jsx-runtime": require("react/jsx-runtime"),
    react: { useId: () => `:matrix-${++instance}:` }, "react-native": { Platform: { OS: "ios" } },
    "react-native-svg": svg, "../avatar/spriteLayout": spriteLayout, "../avatar/colorize": colorize }[id])).default;
  const Avatar = load("../src/components/AvatarRenderer.tsx", id => ({ "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { View: "View", Text: "Text", Image: "Image", StyleSheet: { create: x => x } },
    "../avatar/assetRegistry": registry, "../avatar/cosmeticCatalog": load("../src/avatar/cosmeticCatalog.ts", require),
    "../avatar/appearance": appearance, "../theme/theme": load("../src/theme/theme.ts", require),
    "./CharacterSpriteLayers": { __esModule: true, default: "Layers" } }[id])).default;
  const hats = registry.getCosmeticAssetIds("head"), backgrounds = registry.getCosmeticAssetIds("scene");
  assert.ok(hats.length && backgrounds.length);
  const visited = { skin: new Set(), hair: new Set(), eyes: new Set(), backgrounds: new Set() };
  let run = 0;
  for (const bodyType of ["BOY", "GIRL"]) for (const hairId of [null, ...appearance.HAIR_STYLE_IDS]) for (const hatId of [null, ...hats]) for (const hair of appearance.HAIR_COLORS) {
    const skin = appearance.SKIN_COLORS[run % appearance.SKIN_COLORS.length];
    const eyes = appearance.EYE_COLORS[run % appearance.EYE_COLORS.length];
    const backgroundId = backgrounds[run++ % backgrounds.length];
    const cosmetics = [{ id: backgroundId, type: "BACKGROUND", imageUrl: backgroundId },
      { id: "forest-tunic", type: "TOP", imageUrl: run % 2 ? "forest-tunic.png" : "avatar-v2/dresses/forest-ranger" },
      ...(hatId ? [{ id: hatId, type: "HAT", imageUrl: hatId }] : [])];
    const tree = Avatar({ bodyType, hairId, hatId, backgroundId, topId: "forest-tunic", cosmetics, skinColorId: skin.id, hairColorId: hair.id, eyeColorId: eyes.id });
    assert.ok(nodes(tree).some(n => n.type === "Image" && n.props.source === registry.getEquippedSceneSource(cosmetics, backgroundId, "BACKGROUND")));
    const props = nodes(tree).find(n => n.type === "Layers").props, before = JSON.stringify(props.sprites);
    assert.equal(props.tintColors.hair, hair.color);
    const graph = nodes(Layers(props)), ids = graph.filter(n => n.props.id).map(n => n.props.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const node of graph.filter(n => n.type === "Use")) assert.ok(ids.includes(node.props.href.slice(1)));
    assert.equal(JSON.stringify(props.sprites), before, "rendering never mutates shared frame/transform metadata");
    for (const node of graph.filter(n => n.type === "FeColorMatrix")) assert.ok(node.props.values.every(Number.isFinite));
    visited.skin.add(skin.id); visited.hair.add(hair.id); visited.eyes.add(eyes.id); visited.backgrounds.add(backgroundId);
  }
  assert.equal(visited.skin.size, appearance.SKIN_COLORS.length); assert.equal(visited.hair.size, appearance.HAIR_COLORS.length);
  assert.equal(visited.eyes.size, appearance.EYE_COLORS.length); assert.equal(visited.backgrounds.size, backgrounds.length);
});
