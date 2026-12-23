import type { User } from "../types";
import { continuesAdventure, type AdventureDraft } from "../onboarding/adventure.ts";

/** Never infer a profile's completion from a token or a failed profile read. */
export function authDestination(token: string | null, user: Pick<User, "onboardingCompleted"> | null) {
  if (!token) return "/login" as const;
  if (user?.onboardingCompleted === false) return "/onboarding" as const;
  if (user?.onboardingCompleted === true) return "/(tabs)/dashboard" as const;
  return null;
}

export function adventureDestination(token: string | null, user: Pick<User, "id" | "onboardingCompleted"> | null, draft: AdventureDraft | null) {
  if (!token || continuesAdventure(draft, user)) return "/adventure" as const;
  return authDestination(token, user);
}
