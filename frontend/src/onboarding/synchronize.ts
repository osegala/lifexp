import { DEFAULT_APPEARANCE, normalizeAppearance, type AvatarAppearance } from "../avatar/appearance.ts";
import { questInput, validateQuests, type AdventureDraft } from "./adventure.ts";
import type { AdventureStore } from "./AdventureStore";
import type { TaskInput } from "../tasks/scheduling";

export type SetupProfile = AvatarAppearance & { onboardingCompleted: boolean; displayName: string };
export type SetupPort = {
  currentUserId(): string | null;
  getProfile(userId: string): Promise<SetupProfile>;
  patchProfile(userId: string, patch: Partial<SetupProfile>): Promise<SetupProfile>;
  createQuest(userId: string, input: TaskInput, requestId: string): Promise<string>;
  cacheAppearance(userId: string, appearance: AvatarAppearance): Promise<void>;
};
const running = new WeakSet<AdventureStore>();
const confirmedAppearance = (profile: SetupProfile) => Object.entries(normalizeAppearance(profile))
  .every(([key, value]) => profile[key as keyof AvatarAppearance] === value);

/** No optimistic completion, background writes, equip grants or task rewards. */
export async function synchronizeAdventure(store: AdventureStore, port: SetupPort) {
  if (running.has(store)) throw new Error("Your adventure is already saving.");
  running.add(store);
  const initial = store.getSnapshot().draft;
  const userId = port.currentUserId();
  const check = (): AdventureDraft => {
    const current = store.getSnapshot();
    if (!initial || !userId || current.error || current.draft?.id !== initial.id
      || current.draft.account.subject !== userId || port.currentUserId() !== userId
      || (current.draft.sync.userId && current.draft.sync.userId !== userId)) {
      throw new Error("This adventure belongs to a different account. No further setup changes were sent.");
    }
    return current.draft;
  };
  try {
    if (!userId) throw new Error("Sign in to your confirmed account before saving.");
    let draft = check();
    if (draft.sync.completed) return;
    if (!draft.heroConfirmed || !draft.questsConfirmed) throw new Error("Finish your hero and quest choices first.");
    validateQuests(draft);
    const profile = await port.getProfile(userId); draft = check();
    if (typeof profile.onboardingCompleted !== "boolean" || typeof profile.displayName !== "string" || !confirmedAppearance(profile)) throw new Error("Could not confirm account setup status. Please retry.");
    if (profile.onboardingCompleted) {
      // A lost final PATCH response is recoverable only after all checkpoints were durable.
      if (!draft.sync.finishStarted || !draft.sync.avatarSaved || validateQuests(draft).some(q => !q.serverId)) {
        throw new Error("This account is already set up. Its saved appearance and quests have not been overwritten.");
      }
    } else {
      await store.update(d => ({ ...d, step: "sync", sync: { ...d.sync, userId } })); check();
      if (!draft.sync.avatarSaved) {
        // PATCH is idempotent for the same exact fields; a retry first compares the server state.
        const matches = JSON.stringify(normalizeAppearance(profile)) === JSON.stringify(draft.appearance);
        if (!matches && JSON.stringify(normalizeAppearance(profile)) !== JSON.stringify(DEFAULT_APPEARANCE)) {
          throw new Error("This account already has a saved look. Keep its saved appearance before retrying; nothing has been overwritten.");
        }
        const nameMatches = profile.displayName === draft.displayName;
        const saved = matches && nameMatches ? profile : await port.patchProfile(userId, {
          ...draft.appearance, ...(!nameMatches ? { displayName: draft.displayName } : {}),
        });
        draft = check();
        if (!confirmedAppearance(saved) || JSON.stringify(normalizeAppearance(saved)) !== JSON.stringify(draft.appearance)
          || saved.displayName !== draft.displayName) {
          throw new Error("Your appearance and hero name were not confirmed. Please retry.");
        }
        await port.cacheAppearance(userId, draft.appearance); check();
        await store.update(d => ({ ...d, sync: { ...d.sync, avatarSaved: true } }));
      }
      for (const quest of validateQuests(check())) {
        if (quest.serverId) continue;
        check();
        // Retry key + payload already persisted before signup. Lost responses replay the same task.
        const taskId = await port.createQuest(userId, questInput(quest), quest.requestId); check();
        if (typeof taskId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(taskId)) throw new Error("The server did not confirm this quest. Please retry.");
        await store.update(d => ({ ...d, quests: d.quests.map(q => q.id === quest.id ? { ...q, serverId: taskId } : q) }));
      }
      check();
      await store.update(d => ({ ...d, sync: { ...d.sync, finishStarted: true } })); check();
      const saved = await port.patchProfile(userId, { onboardingCompleted: true }); check();
      if (saved.onboardingCompleted !== true) throw new Error("Account setup was not confirmed. Please retry.");
    }
    await store.update(d => ({ ...d, step: "ready", sync: { ...d.sync, completed: true } }));
  } finally { running.delete(store); }
}
