/** Maps neutral grayscale RGB to the selected hue while preserving luminance and alpha. */
export function grayscaleTintMatrix(hexColor: string, shadowLift = 0) {
  const hex = hexColor.replace("#", "");
  const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  if (channels.some(Number.isNaN)) throw new Error(`Invalid palette color: ${hexColor}`);
  const [red, green, blue] = channels;
  const channel = (value: number) => [value * (1 - shadowLift), value * shadowLift] as const;
  const [redScale, redFloor] = channel(red);
  const [greenScale, greenFloor] = channel(green);
  const [blueScale, blueFloor] = channel(blue);
  return [
    redScale, 0, 0, 0, redFloor,
    0, greenScale, 0, 0, greenFloor,
    0, 0, blueScale, 0, blueFloor,
    0, 0, 0, 1, 0,
  ];
}

type Rgb = readonly [number, number, number];

const SKIN_SOURCE_SHADOW = 0.6;
const SKIN_SOURCE_MIDTONE = 0.78;
const SKIN_SOURCE_HIGHLIGHT = 0.9;
const LUMINANCE: Rgb = [0.2126, 0.7152, 0.0722];

// Source-calibrated 75th-percentile luminance (sRGB, linearRGB), excluding faint edges.
// Keeps authored dark coils/braids and neutral hair on the same selectable tone ramp.
const HAIR_SOURCE_MIDPOINTS: Record<string, readonly [number, number]> = {
  "windblown-layers": [0.439215686, 0.162029376],
  "side-swept-layers": [0.392156863, 0.12743768],
  "spring-curls": [0.384313725, 0.122138772],
  "skyward-spikes": [0.37254902, 0.114435374],
  "tousled-layers": [0.42745098, 0.152926152],
  "curtain-bob": [0.415686275, 0.144128471],
  "high-ponytail": [0.4, 0.132868322],
  "twin-braids": [0.454901961, 0.174647404],
  "feathered-sweep": [0.368627451, 0.111932428],
  "long-shag": [0.4, 0.132868322],
  "close-waves": [0.274549804, 0.064180257],
  "tapered-coils": [0.264967059, 0.061091633],
  "cornrows": [0.294352941, 0.073850506],
  "loc-updo": [0.314989804, 0.087931753],
  "two-strand-twists": [0.267221176, 0.062011073],
  "rounded-curls": [0.156702745, 0.02191214],
  "box-braids": [0.158390588, 0.022687446],
  "twin-puffs": [0.160676078, 0.023329842],
  "bantu-knots": [0.148272941, 0.020235179],
  "half-up-twists": [0.142436863, 0.019077575],
};

/** Two bounded linear segments retain painted strand contrast without clipping highlights.
 * The source pivot maps to 72% of the selected tone, with 28% reserved for highlights.
 * Alpha passes through both segments and their weighted blend unchanged.
 */
export function hairShadingMatrices(styleId: string | undefined, colorSpace: "sRGB" | "linearRGB") {
  const reference = HAIR_SOURCE_MIDPOINTS[styleId?.split("/").at(-1) ?? "windblown-layers"]
    ?? HAIR_SOURCE_MIDPOINTS["windblown-layers"];
  const pivot = reference[colorSpace === "sRGB" ? 0 : 1];
  const segment = (scale: number, bias: number) => [0, 1, 2].flatMap(() => [
    ...LUMINANCE.map(weight => weight * scale), 0, bias,
  ]).concat([0, 0, 0, 1, 0]);
  return { shadow: segment(1 / pivot, 0), highlight: segment(1 / (1 - pivot), -pivot / (1 - pivot)) };
}

export type SkinToneRamp = Readonly<{
  shadow: Rgb;
  midtone: Rgb;
  highlight: Rgb;
}>;

/** Builds the painted shadow/midtone/highlight ramp used only by neutral skin art. */
export function skinToneRamp(hexColor: string): SkinToneRamp {
  const hex = hexColor.replace("#", "");
  const channel = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  const midtone: Rgb = [channel(0), channel(2), channel(4)];
  if (midtone.some(Number.isNaN)) throw new Error(`Invalid palette color: ${hexColor}`);

  const at = (sourceLuminance: number): Rgb => {
    const scale = sourceLuminance / SKIN_SOURCE_MIDTONE;
    return [
      Math.min(1, midtone[0] * scale),
      Math.min(1, midtone[1] * scale),
      Math.min(1, midtone[2] * scale),
    ];
  };
  const shadow = at(SKIN_SOURCE_SHADOW);
  const highlight = at(SKIN_SOURCE_HIGHLIGHT);
  return { shadow, midtone, highlight };
}

/** Keeps every neutral skin shade on the selected warm hue, including alpha edges. */
export function skinTintMatrix(hexColor: string, colorSpace: "sRGB" | "linearRGB" = "sRGB") {
  const { midtone } = skinToneRamp(hexColor);
  // iOS Core Image and web SVG filters work in linear RGB; Android uses sRGB.
  // Calibrate both the selected swatch and the source gray in that working space.
  const workingValue = (value: number) => colorSpace === "sRGB" ? value
    : value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return midtone.flatMap((value) => [
    ...LUMINANCE.map((weight) => weight * workingValue(value) / workingValue(SKIN_SOURCE_MIDTONE)), 0, 0,
  ]).concat([0, 0, 0, 1, 0]);
}

/** Detail whites become a restrained warm highlight on deep skin, not white paint. */
export function skinDetailMatrix(hexColor: string, colorSpace: "sRGB" | "linearRGB" = "sRGB") {
  const { midtone } = skinToneRamp(hexColor);
  const luminance = midtone.reduce((sum, value, index) => sum + value * LUMINANCE[index], 0);
  // Keep light/medium presets on the existing detail path; fade in for deep tones.
  const depth = Math.max(0, Math.min(1, (0.45 - luminance) / 0.17));
  if (depth === 0) return null;
  const workingValue = (value: number) => colorSpace === "sRGB" ? value
    : value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return midtone.flatMap((value) => {
    const gain = 1 - depth + depth * workingValue(Math.min(1, value * 1.25));
    return [...LUMINANCE.map(weight => weight * gain), 0, 0];
  }).concat([0, 0, 0, 1, 0]);
}

// Authored skin details are neutral RGB; the white starter clothes sharing some
// detail PNGs retain chroma. Select neutral pixels BEFORE desaturation so those
// clothes keep their existing appearance. Both signs also protect cool pixels.
// 4096 resolves a one-byte channel difference even in linear RGB.
// ponytail: relies on the current art's neutral-detail/chromatic-cloth encoding;
// separate cloth/detail sources if future artwork no longer preserves it.
export const SKIN_DETAIL_NEUTRAL_MASKS = [-4096, 4096].map(scale => [
  1, 0, 0, 0, 0,
  0, 1, 0, 0, 0,
  0, 0, 1, 0, 0,
  scale, 0, -scale, 0, 1,
]);

export function avatarTintMatrix(
  channel: "skin" | "hair" | "eyes",
  hexColor: string,
  colorSpace: "sRGB" | "linearRGB" = "sRGB",
) {
  if (channel === "skin") return skinTintMatrix(hexColor, colorSpace);
  const tint = grayscaleTintMatrix(hexColor);
  if (channel === "eyes") return tint;
  // Core Image / SVG filters operate in linear RGB. sRGB swatch values used
  // directly as linear gains lift dark hair and desaturate it after encoding.
  const workingValue = (value: number) => colorSpace === "sRGB" ? value
    : value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  // Neutralize authored hair RGB before tinting; existing grayscale hair is
  // mathematically unchanged. Keep source alpha and every strand highlight.
  return [0, 6, 12].flatMap(index => [
    ...LUMINANCE.map(weight => weight * workingValue(tint[index])), 0, 0,
  ]).concat([0, 0, 0, 1, 0]);
}
