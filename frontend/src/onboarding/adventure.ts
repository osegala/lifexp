import { DEFAULT_APPEARANCE, normalizeAppearance, type AvatarAppearance } from "../avatar/appearance.ts";
import { GOALS, PRIORITIES, starterSuggestions, type Goal, type Priority, type StarterQuest } from "./catalog.ts";
import type { TaskInput } from "../tasks/scheduling";
import { normalizeDisplayName } from "../profile/displayName.ts";

export const ADVENTURE_KEY = "evrenthia.onboarding.adventure.v2";
export const ADVENTURE_STEPS = ["welcome", "goal", "priorities", "quests", "avatar", "account", "sync", "ready"] as const;
export type AdventureStep = typeof ADVENTURE_STEPS[number];
export type QuestDraft = StarterQuest & { selected: boolean; requestId: string; serverId?: string };
export type AdventureDraft = {
  version: 2; id: string; step: AdventureStep; goal: Goal | null; priorities: Priority[];
  quests: QuestDraft[]; questsConfirmed: boolean; heroConfirmed: boolean;
  // Optional, additive v2 field: older drafts keep their exact quests and retry keys.
  questBuilderOpen?: boolean;
  appearance: AvatarAppearance; displayName: string;
  account: { email: string; subject: string | null; verified: boolean };
  sync: { userId: string | null; avatarSaved: boolean; finishStarted: boolean; completed: boolean; entered: boolean };
};
export function newAdventure(id: string): AdventureDraft {
  return { version: 2, id, step: "welcome", goal: null, priorities: [], quests: [],
    questsConfirmed: false, heroConfirmed: false, appearance: { ...DEFAULT_APPEARANCE }, displayName: "",
    account: { email: "", subject: null, verified: false },
    sync: { userId: null, avatarSaved: false, finishStarted: false, completed: false, entered: false } };
}
export const frozenAdventure = (draft: AdventureDraft) => !!draft.account.subject || !!draft.sync.userId;
export function adventureProgress(draft: AdventureDraft) {
  if (draft.sync.completed) return 100;
  if (draft.account.subject) return 92;
  if (draft.heroConfirmed) return 78;
  if (draft.questsConfirmed) return 64;
  if (draft.priorities.length) return 48;
  return draft.goal ? 30 : 12;
}
export function remainingMessage(draft: AdventureDraft) {
  return draft.sync.completed ? "Your adventure is ready" : draft.heroConfirmed || draft.account.subject ? "One last step"
    : draft.questsConfirmed ? "Just 2 steps to go" : "A small beginning. A world of possibility.";
}
export function questInput(quest: QuestDraft): TaskInput {
  // Omit unsupported schedule fields. The server chooses today's date in the saved user time zone.
  return { title: quest.title.trim(), description: null, taskSize: quest.taskSize,
    repeatType: quest.repeatType, repeatDays: [] };
}
export function recommendQuests(draft: AdventureDraft): QuestDraft[] {
  // One first quest, chosen from the first selected priority. Existing drafts are never discarded.
  const retained = draft.quests.filter(q => {
    const original = starterSuggestions([q.priority]).find(template => template.id === q.id);
    return q.selected || !original || q.title !== original.title || q.repeatType !== original.repeatType || q.taskSize !== original.taskSize;
  });
  if (retained.some(q => q.selected)) return retained;
  const first = starterSuggestions(draft.priorities)[0];
  if (!first) return retained;
  const previous = retained.find(q => q.id === first.id);
  return [{ ...(previous ?? first), selected: true, repeatType: previous?.repeatType ?? "NONE",
    requestId: previous?.requestId ?? `adventure-${draft.id}-${first.id}` }, ...retained.filter(q => q.id !== first.id).slice(0, 7)];
}
export function openQuestBuilder(draft: AdventureDraft): AdventureDraft {
  if (frozenAdventure(draft) || draft.step !== "quests") throw new Error("Quest setup is not editable.");
  // Back may retain an unfinished additional draft. Always allow returning to fix/remove it.
  validateQuests({ ...draft, quests: draft.quests.filter(q => q.selected).slice(0, 1) });
  return { ...draft, questBuilderOpen: true };
}
export function addCustomQuest(draft: AdventureDraft, id: string): AdventureDraft {
  if (frozenAdventure(draft) || !draft.questBuilderOpen) throw new Error("Open the quest builder first.");
  if (draft.quests.some(q => q.id === id)) return draft; // Repeated tap cannot duplicate a draft/retry key.
  validateQuests(draft);
  if (draft.quests.filter(q => q.selected).length >= 3 || draft.quests.length >= 8) throw new Error("Start with up to 3 quests.");
  return { ...draft, quests: [...draft.quests, { id, priority: "other", title: "", taskSize: "QUICK",
    repeatType: "NONE", selected: true, requestId: `adventure-${draft.id}-${id}` }] };
}
export function removeAdditionalQuest(draft: AdventureDraft, id: string): AdventureDraft {
  if (frozenAdventure(draft) || !draft.questBuilderOpen || draft.quests.find(q => q.selected)?.id === id) throw new Error("Keep your first quest.");
  return { ...draft, quests: draft.quests.filter(q => q.id !== id) };
}
export function validateQuests(draft: AdventureDraft) {
  const selected = draft.quests.filter(q => q.selected);
  if (selected.length < 1 || selected.length > 3) throw new Error("Choose 1–3 quests to begin.");
  if (selected.some(q => !q.title.trim() || q.title.trim().length > 200)) throw new Error("Give each selected quest a name of 1–200 characters.");
  return selected;
}

/** Strictly decode known versions; corrupt drafts must never trigger setup writes or be silently reset. */
export function readAdventure(raw: string | null): AdventureDraft | null {
  if (raw === null) return null;
  if (raw.length > 24_000) throw new Error("Saved adventure is too large. No account changes were made.");
  const d = JSON.parse(raw) as AdventureDraft;
  const string = (value: unknown, max = 200): value is string => typeof value === "string" && value.length <= max;
  const id = (value: unknown): value is string => string(value, 80) && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
  const bool = (value: unknown) => typeof value === "boolean";
  const fields = (value: unknown, keys: readonly string[]) => !!value && typeof value === "object"
    && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
  if (!d || d.version !== 2 || !id(d.id) || d.id.length > 32 || !ADVENTURE_STEPS.includes(d.step)
    || !fields(d, ["version", "id", "step", "goal", "priorities", "quests", "questsConfirmed", "heroConfirmed", "questBuilderOpen", "appearance", "displayName", "account", "sync"])
    || (d.questBuilderOpen !== undefined && !bool(d.questBuilderOpen))
    || (d.questBuilderOpen && (d.step !== "quests" || !!d.account?.subject))
    || !(d.goal === null || GOALS.some(([key]) => key === d.goal))
    || !Array.isArray(d.priorities) || d.priorities.length > PRIORITIES.length
    || new Set(d.priorities).size !== d.priorities.length || d.priorities.some(p => !PRIORITIES.some(([key]) => key === p))
    || !Array.isArray(d.quests) || d.quests.length > 8
    || new Set(d.quests.map(q => q?.id)).size !== d.quests.length
    || new Set(d.quests.map(q => q?.requestId)).size !== d.quests.length
    || new Set(d.quests.map(q => q?.serverId).filter(Boolean)).size !== d.quests.filter(q => q?.serverId).length
    || d.quests.some(q => !fields(q, ["id", "priority", "title", "repeatType", "taskSize", "selected", "requestId", "serverId"]) || !id(q.id) || !string(q.title) || !bool(q.selected)
      || !["NONE", "DAILY"].includes(q.repeatType) || !["QUICK", "SMALL", "NORMAL", "CHALLENGING", "BIG"].includes(q.taskSize)
      || !PRIORITIES.some(([key]) => key === q.priority) || !id(q.requestId) || q.requestId.length < 16
      || (q.serverId !== undefined && !id(q.serverId)))
    || !string(d.displayName, 100) || !d.appearance || JSON.stringify(normalizeAppearance(d.appearance)) !== JSON.stringify(d.appearance)
    || !bool(d.questsConfirmed) || !bool(d.heroConfirmed)
    || !fields(d.account, ["email", "subject", "verified"]) || !string(d.account.email, 254) || !(d.account.subject === null || id(d.account.subject)) || !bool(d.account.verified)
    || !fields(d.sync, ["userId", "avatarSaved", "finishStarted", "completed", "entered"]) || !(d.sync.userId === null || id(d.sync.userId))
    || [d.sync.avatarSaved, d.sync.finishStarted, d.sync.completed, d.sync.entered].some(v => !bool(v))
    || (d.sync.userId && d.sync.userId !== d.account.subject)
    || (d.account.subject && (!d.heroConfirmed || !d.questsConfirmed))
    || (d.heroConfirmed && (!d.questsConfirmed || !normalizeDisplayName(d.displayName)))
    || (d.questsConfirmed && (!d.goal || !d.priorities.length))
    || (ADVENTURE_STEPS.indexOf(d.step) >= 2 && !d.goal)
    || (ADVENTURE_STEPS.indexOf(d.step) >= 3 && !d.priorities.length)
    || (ADVENTURE_STEPS.indexOf(d.step) >= 4 && !d.questsConfirmed)
    || (ADVENTURE_STEPS.indexOf(d.step) >= 5 && !d.heroConfirmed)
    || (ADVENTURE_STEPS.indexOf(d.step) >= 6 && !d.account.subject)
    || (d.step === "ready" && !d.sync.completed)
    || (d.sync.completed && (!d.sync.finishStarted || !d.sync.avatarSaved || !d.sync.userId
      || d.quests.filter(q => q.selected).some(q => !q.serverId)))) {
    throw new Error("Saved adventure could not be read safely. Retry or explicitly discard the draft.");
  }
  if (d.questsConfirmed) validateQuests(d);
  return d;
}

/** A completed existing account always wins over an anonymous or other-account draft. */
export function continuesAdventure(draft: AdventureDraft | null, user: { id: string | number; onboardingCompleted: boolean } | null) {
  return !!draft && !!user && draft.account.subject === String(user.id) && !draft.sync.entered
    && (!user.onboardingCompleted || draft.sync.finishStarted);
}
