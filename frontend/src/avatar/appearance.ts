export type BodyType = "BOY" | "GIRL";

export type AvatarAppearance = {
  bodyType: BodyType;
  hairId: string | null;
  skinColorId: string;
  hairColorId: string;
  eyeColorId: string;
};

export type AppearanceColor = {
  id: string;
  name: string;
  color: string;
};

export const HAIR_STYLE_IDS = [
  "avatar-v2/hair/windblown-layers",
  "avatar-v2/hair/side-swept-layers",
  "avatar-v2/hair/spring-curls",
  "avatar-v2/hair/skyward-spikes",
  "avatar-v2/hair/tousled-layers",
  "avatar-v2/hair/curtain-bob",
  "avatar-v2/hair/high-ponytail",
  "avatar-v2/hair/twin-braids",
  "avatar-v2/hair/feathered-sweep",
  "avatar-v2/hair/long-shag",
  "avatar-v2/hair/close-waves",
  "avatar-v2/hair/tapered-coils",
  "avatar-v2/hair/cornrows",
  "avatar-v2/hair/loc-updo",
  "avatar-v2/hair/two-strand-twists",
  "avatar-v2/hair/rounded-curls",
  "avatar-v2/hair/box-braids",
  "avatar-v2/hair/twin-puffs",
  "avatar-v2/hair/bantu-knots",
  "avatar-v2/hair/half-up-twists",
] as const;

export const SKIN_COLORS: readonly AppearanceColor[] = [
  // Describe depth/undertone, not ethnicity or food/material comparisons.
  // IDs are persisted in profiles: keep their light-to-deep order stable.
  { id: "skin_01", name: "Very light neutral", color: "#F2D6C9" },
  { id: "skin_02", name: "Very light warm", color: "#EFC9B1" },
  { id: "skin_03", name: "Light neutral", color: "#E4C0AF" },
  { id: "skin_04", name: "Light warm", color: "#DEB599" },
  { id: "skin_05", name: "Light-medium neutral", color: "#D0AB96" },
  { id: "skin_06", name: "Light-medium warm", color: "#C99C7E" },
  { id: "skin_07", name: "Medium neutral", color: "#B9907A" },
  { id: "skin_08", name: "Medium warm", color: "#B18462" },
  { id: "skin_09", name: "Medium-deep neutral", color: "#A17A66" },
  { id: "skin_10", name: "Medium-deep warm", color: "#986D52" },
  { id: "skin_11", name: "Deep neutral", color: "#896451" },
  { id: "skin_12", name: "Deep warm", color: "#805943" },
  { id: "skin_13", name: "Very deep neutral", color: "#6E5145" },
  { id: "skin_14", name: "Very deep warm", color: "#634735" },
  { id: "skin_15", name: "Deepest neutral", color: "#513B32" },
  { id: "skin_16", name: "Deepest warm", color: "#443127" },
];

export const HAIR_COLORS: readonly AppearanceColor[] = [
  // Persisted IDs stay stable; tint the existing art without changing its alpha or strand shading.
  { id: "black", name: "Black", color: "#1C1714" },
  { id: "soft_black", name: "Soft Black", color: "#302823" },
  { id: "dark_brown", name: "Dark Brown", color: "#452E23" },
  { id: "brown", name: "Brown", color: "#704A32" },
  { id: "chestnut", name: "Chestnut", color: "#874E35" },
  { id: "light_brown", name: "Light Brown", color: "#A1744E" },
  { id: "dark_blonde", name: "Dark Blonde", color: "#A08752" },
  { id: "blonde", name: "Blonde", color: "#D0AE6C" },
  { id: "platinum", name: "Platinum", color: "#E5DED0" },
  { id: "auburn", name: "Auburn", color: "#913D28" },
  { id: "copper", name: "Copper", color: "#BE713D" },
  { id: "red", name: "Red", color: "#B34C35" },
  { id: "silver", name: "Silver", color: "#B8BDC5" },
  { id: "gray", name: "Gray", color: "#73757C" },
  { id: "blue", name: "Blue", color: "#356DB2" },
  { id: "teal", name: "Teal", color: "#278A85" },
  { id: "green", name: "Green", color: "#4F8B4B" },
  { id: "purple", name: "Purple", color: "#7552A3" },
  { id: "pink", name: "Pink", color: "#C65D88" },
  { id: "deep_red", name: "Deep Red", color: "#722B38" },
];

export const EYE_COLORS: readonly AppearanceColor[] = [
  { id: "dark_brown", name: "Dark Brown", color: "#4A3027" },
  { id: "brown", name: "Brown", color: "#76503A" },
  { id: "light_brown", name: "Light Brown", color: "#9B704A" },
  { id: "hazel", name: "Hazel", color: "#7F7740" },
  { id: "amber", name: "Amber", color: "#B47A28" },
  { id: "green", name: "Green", color: "#4F845C" },
  { id: "blue", name: "Blue", color: "#3F72A8" },
  { id: "light_blue", name: "Light Blue", color: "#6EA6C9" },
  { id: "gray", name: "Gray", color: "#777E82" },
  { id: "gray_blue", name: "Gray Blue", color: "#657D91" },
  { id: "violet", name: "Violet", color: "#765B9F" },
  { id: "aqua", name: "Aqua", color: "#3A9B9B" },
];

export const DEFAULT_APPEARANCE: AvatarAppearance = Object.freeze({
  bodyType: "BOY",
  hairId: HAIR_STYLE_IDS[0],
  skinColorId: "skin_04",
  hairColorId: "brown",
  eyeColorId: "brown",
});

const values = {
  bodyType: ["BOY", "GIRL"],
  hairId: [...HAIR_STYLE_IDS, null],
  skinColorId: SKIN_COLORS.map(({ id }) => id),
  hairColorId: HAIR_COLORS.map(({ id }) => id),
  eyeColorId: EYE_COLORS.map(({ id }) => id),
} as const;

export function normalizeAppearance(value: Partial<AvatarAppearance> | null | undefined): AvatarAppearance {
  return Object.fromEntries(Object.entries(DEFAULT_APPEARANCE).map(([field, fallback]) => {
    const candidate = value?.[field as keyof AvatarAppearance];
    return [field, (values[field as keyof typeof values] as readonly unknown[]).includes(candidate)
      ? candidate
      : fallback];
  })) as AvatarAppearance;
}

export function appearanceColor(
  palette: readonly AppearanceColor[],
  id: string,
  fallbackId: string,
) {
  return palette.find((option) => option.id === id)?.color
    ?? palette.find((option) => option.id === fallbackId)?.color
    ?? "#FFFFFF";
}

export async function loadOptionalAppearance(
  getAppearance: () => Promise<AvatarAppearance>,
) {
  try {
    return normalizeAppearance(await getAppearance());
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export async function loadPreferredAppearance(
  getServerAppearance: () => Promise<Partial<AvatarAppearance>>,
  getLocalAppearance: () => Promise<AvatarAppearance>,
  cacheServerAppearance?: (appearance: AvatarAppearance) => Promise<void>,
) {
  try {
    const appearance = normalizeAppearance(await getServerAppearance());
    await cacheServerAppearance?.(appearance);
    return appearance;
  } catch {
    return loadOptionalAppearance(getLocalAppearance);
  }
}
