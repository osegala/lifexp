export const DISPLAY_NAME_HINT = "Use 1–100 characters: letters, numbers, spaces, apostrophes, periods or hyphens.";

export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Reject invisible/control characters before trimming, including newlines and bidi overrides.
  if (/[^\p{L}\p{M}\p{N}\p{Zs}.'’\-]/u.test(value)) return null;
  const name = value.normalize("NFC").trim().replace(/\p{Zs}+/gu, " ");
  return name.length >= 1 && name.length <= 100 && /^[\p{L}\p{N}]/u.test(name) ? name : null;
}

// Curated complete words only: no network, arbitrary syllables or saved-name mutation.
const given = ["Rowan", "Mira", "Elian", "Tessa", "Ari", "Lyra", "Finn", "Nora", "Soren", "Wren", "Iris", "Alden"];
const family = ["Starbrook", "Dawnmere", "Willowvale", "Oakwind", "Silverleaf", "Brightwater", "Moonwell", "Emberfield", "Sunridge", "Mistwood", "Fairhaven", "Stonebridge"];
export function suggestDisplayName(current: string, random: () => number = Math.random) {
  const names = given.flatMap(first => family.map(last => `${first} ${last}`)).filter(name => name !== current);
  const sample = random();
  const index = Number.isFinite(sample) ? Math.max(0, Math.min(names.length - 1, Math.floor(sample * names.length))) : 0;
  return names[index];
}
