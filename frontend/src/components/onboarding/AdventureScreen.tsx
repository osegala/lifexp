import { router } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { AxiosRequestConfig } from "axios";
import { api, apiError } from "../../api/client";
import { apiRoutes } from "../../api/routes";
import { normalizeAppearance } from "../../avatar/appearance";
import { setLocalAppearance } from "../../avatar/localAppearance";
import { playerCache } from "../../cache/playerData";
import { useAuth } from "../../context/AuthContext";
import { useAdventure, adventureId } from "../../context/AdventureContext";
import { ADVENTURE_STEPS, addCustomQuest, frozenAdventure, newAdventure, openQuestBuilder, recommendQuests, removeAdditionalQuest, validateQuests, type AdventureDraft } from "../../onboarding/adventure";
import { GOALS, PRIORITIES } from "../../onboarding/catalog";
import { synchronizeAdventure, type SetupProfile } from "../../onboarding/synchronize";
import { normalizeDisplayName } from "../../profile/displayName";
import { uiTheme as ui } from "../../theme/theme";
import AccountRegistrationForm from "../AccountRegistrationForm";
import { PrimaryButton, SecondaryButton } from "../ui/Buttons";
import { ScreenShell, SurfaceCard, UiText } from "../ui/Primitives";
import AdventureFrame, { AdventureChoice, AdventureGarden } from "./AdventureFrame";
import StarterHero, { StarterHeroPreview } from "./StarterHero";
import StarterQuests from "./StarterQuests";
import AdditionalQuests from "./AdditionalQuests";
import { characterControl } from "./characterKeyboard";

const headings = {
  welcome: ["Your Adventure Begins Here", "Turn everyday goals into quests. Grow your adventurer, earn rewards, and build a world of your own."],
  goal: ["What brings you to Evrenthia?", "Choose what matters most right now. There’s no wrong beginning."],
  priorities: ["What would you like to work on?", "Pick a few priorities. We’ll help you find a manageable first step."],
  quests: ["Create Your First Quest", "Start with one small goal. Every adventure begins with a single step."],
  avatar: ["Every Adventure Needs a Hero", "Make your adventurer feel like you. More customization is always available later."],
  account: ["Save Your Adventure", "Your adventurer and quests are ready. Create an account to keep your progress."],
  sync: ["Bring your adventure to life", "Save your prepared hero and quests to your confirmed account."],
  ready: ["Your Adventure Is Ready", "Your first small victory is waiting. Complete a real quest to earn XP and coins."],
} as const;

export default function AdventureScreen() {
  const auth = useAuth(), { store, draft: saved, loaded, error: restoreError } = useAdventure();
  const draft = saved ?? newAdventure("welcome");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false), [confirmDiscard, setConfirmDiscard] = useState(false);
  const pending = useRef(false), currentAuth = useRef(auth);
  currentAuth.current = auth;
  const run = async (action: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try { await action(); }
    catch (error) { setError(apiError(error, error instanceof Error ? error.message : "Could not save. Please retry.").message); }
    finally { pending.current = false; setBusy(false); }
  };
  const change = (fn: (d: AdventureDraft) => AdventureDraft) => {
    void store.update(fn).catch(() => setError("Could not save this edit on your device. Please retry before continuing."));
  };
  const authenticated = !!auth.token && draft.account.subject === String(auth.user?.id);
  const step = authenticated ? draft.sync.completed ? "ready" : "sync" : draft.account.subject ? "account" : draft.step;
  const frozen = frozenAdventure(draft);
  const builder = step === "quests" && !!draft.questBuilderOpen;
  const editQuest = (id: string, patch: Partial<AdventureDraft["quests"][number]>) => change(d => ({ ...d,
    quests: d.quests.map(q => q.id === id ? { ...q, ...patch } : q), questsConfirmed: false, heroConfirmed: false }));
  const returnFromBuilder = (validate: boolean) => void run(() => store.update(d => {
    if (validate) validateQuests(d);
    return { ...d, questBuilderOpen: false };
  }));
  const next = () => {
    void run(() => store.update(d => {
      if (d.step === "goal" && !d.goal) throw new Error("Choose what brings you here.");
      if (d.step === "priorities" && !d.priorities.length) throw new Error("Choose at least one priority.");
      if (d.step === "quests") validateQuests(d);
      if (d.step === "avatar" && !normalizeDisplayName(d.displayName)) throw new Error("Choose a hero name using 1–100 letters, numbers, spaces, apostrophes, periods or hyphens.");
      return { ...d, ...(d.step === "priorities" ? { quests: recommendQuests(d) } : {}),
        ...(d.step === "quests" ? { questsConfirmed: true, questBuilderOpen: false } : {}),
        ...(d.step === "avatar" ? { heroConfirmed: true, displayName: normalizeDisplayName(d.displayName)! } : {}),
        step: ADVENTURE_STEPS[ADVENTURE_STEPS.indexOf(d.step) + 1] };
    }));
  };
  const back = () => {
    if (builder) returnFromBuilder(false);
    else change(d => ({ ...d, step: ADVENTURE_STEPS[ADVENTURE_STEPS.indexOf(d.step) - 1] }));
  };
  const sync = () => run(async () => {
    if (currentAuth.current.sessionError) throw new Error("Refresh your account and confirmed time zone before saving daily quests. Your prepared adventure is kept.");
    await synchronizeAdventure(store, {
    currentUserId: () => currentAuth.current.token && currentAuth.current.user ? String(currentAuth.current.user.id) : null,
    getProfile: async userId => (await api.get<SetupProfile>(apiRoutes.me, config(userId))).data,
    patchProfile: async (userId, patch) => {
      playerCache.invalidate(userId, ["profile"]);
      return (await api.patch<SetupProfile>(apiRoutes.me, patch, config(userId))).data;
    },
    createQuest: async (userId, input, clientRequestId) => {
      playerCache.invalidate(userId, ["tasks", "goals"]);
      return (await api.post<{ taskId: string }>(apiRoutes.tasks, { ...input, active: true, clientRequestId }, config(userId))).data.taskId;
    },
    cacheAppearance: setLocalAppearance,
    });
  });
  async function enter() {
    await run(async () => {
      const confirmed = (await api.get<SetupProfile>(apiRoutes.me, config(draft.account.subject!))).data;
      if (confirmed.onboardingCompleted !== true) throw new Error("Your account setup is not confirmed yet. Please retry saving your adventure.");
      if (!await auth.refreshUser()) throw new Error("Your adventure is saved. Reconnect and retry entering Evrenthia.");
      if (String(currentAuth.current.user?.id) !== draft.account.subject) throw new Error("Account changed. Please sign in again.");
      await store.update(d => ({ ...d, sync: { ...d.sync, entered: true } }));
      // The server flag is now authoritative; remove completed draft free text/email from local storage.
      await store.discard();
      auth.triggerDashboardRefresh();
      router.replace("/(tabs)/tasks");
    });
  }
  if (!loaded) return <ScreenShell><ActivityIndicator accessibilityLabel="Restoring your adventure" /></ScreenShell>;
  if (restoreError) return <ScreenShell>
    <UiText variant="section" accessibilityRole="header">Your adventure is safely paused</UiText>
    <UiText accessibilityRole="alert">{restoreError}</UiText>
    <PrimaryButton title="Retry saved adventure" onPress={() => void run(store.retry)} disabled={busy} />
    <SecondaryButton title={confirmDiscard ? "Confirm discard local draft" : "Discard local draft"} onPress={() => confirmDiscard ? void run(store.discard) : setConfirmDiscard(true)} disabled={busy} />
    <SecondaryButton title="Sign in to existing account" onPress={() => router.push("/login")} />
    {!!error && <UiText accessibilityRole="alert">{error}</UiText>}
  </ScreenShell>;
  const [title, subtitle] = builder ? ["Create More Quests", "Optional small steps for your adventure."] : headings[step];
  return <AdventureFrame draft={{ ...draft, step }} title={title} subtitle={subtitle} footer={<>
    {!!error && <UiText accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.error}>{error}</UiText>}
    {confirmDiscard && <UiText variant="caption" style={styles.secondary}>This clears only the local draft. Your account and any quests already saved to it remain unchanged.</UiText>}
    {step === "sync" && <PrimaryButton title={busy ? "Saving your adventure…" : "Save hero & starter quests"} disabled={busy} onPress={() => void sync()} />}
    {step === "ready" && <PrimaryButton title={busy ? "Entering Evrenthia…" : "Begin My First Quest"} disabled={busy} onPress={() => void enter()} />}
    {builder && <PrimaryButton title="Save and Return" disabled={busy} onPress={() => returnFromBuilder(true)} />}
    {!builder && !["account", "sync", "ready"].includes(step) && <PrimaryButton title={step === "welcome" ? "Begin My Adventure" : "Continue"} disabled={busy}
      onPress={step === "avatar" ? characterControl(next) : next} />}
    {!frozen && ADVENTURE_STEPS.indexOf(step) > 0 && <SecondaryButton title="Back" disabled={busy}
      onPress={step === "avatar" ? characterControl(back) : back} />}
    {!auth.token && step === "welcome" && <SecondaryButton title="I already have an account" onPress={() => router.push("/login")} disabled={busy} />}
    {frozen && !auth.token && <UiText variant="caption" style={styles.secondary}>Sign in to the account you created to restore this adventure. Your password and verification code are never saved with this draft.</UiText>}
    {!authenticated && (step === "account" || (step === "welcome" && !!draft.goal)) && <SecondaryButton title={confirmDiscard ? "Confirm discard local adventure" : "Start over / discard local draft"} disabled={busy}
      onPress={() => confirmDiscard ? void run(store.discard) : setConfirmDiscard(true)} />}
    {authenticated && <SecondaryButton title="Sign out safely" disabled={busy} onPress={() => void run(auth.logout)} />}
  </>}>
    {step === "welcome" && <AdventureGarden />}
    {step === "goal" && <View style={styles.goalGrid} accessibilityRole="radiogroup" accessibilityLabel="What brings you to Evrenthia?">{GOALS.map(([goal, label]) => <AdventureChoice key={goal} label={label} single compact style={styles.goalChoice} selected={draft.goal === goal}
      disabled={busy} onPress={() => change(d => ({ ...d, goal }))} />)}</View>}
    {step === "priorities" && <View style={styles.priorityGrid}>{PRIORITIES.map(([priority, label]) => <AdventureChoice key={priority} label={label} style={styles.priority}
      selected={draft.priorities.includes(priority)} disabled={busy} onPress={() => change(d => ({ ...d,
        priorities: d.priorities.includes(priority) ? d.priorities.filter(p => p !== priority) : [...d.priorities, priority],
        questsConfirmed: false, heroConfirmed: false }))} />)}</View>}
    {step === "quests" && !builder && <StarterQuests draft={draft} disabled={busy} onChange={editQuest}
      onMore={() => void run(() => store.update(openQuestBuilder))} />}
    {builder && <AdditionalQuests draft={draft} disabled={busy} onChange={editQuest}
      onRemove={id => change(d => ({ ...removeAdditionalQuest(d, id), questsConfirmed: false, heroConfirmed: false }))}
      onAdd={() => { const id = `custom-${adventureId().slice(0, 12)}`;
        change(d => addCustomQuest({ ...d, questsConfirmed: false, heroConfirmed: false }, id)); return id;
      }} />}
    {step === "avatar" && <StarterHero appearance={draft.appearance} displayName={draft.displayName} disabled={busy}
      onAppearance={patch => change(d => ({ ...d, appearance: { ...d.appearance, ...patch }, heroConfirmed: false }))}
      onName={displayName => change(d => ({ ...d, displayName, heroConfirmed: false }))} />}
    {step === "account" && <SurfaceCard framed style={styles.choices}><AccountRegistrationForm onBusyChange={setBusy} adventure={{ ...draft.account, displayName: draft.displayName,
      onStart: async email => { await store.update(d => ({ ...d, account: { ...d.account, email } })); },
      onCreated: async subject => { await store.update(d => ({ ...d, account: { ...d.account, subject } })); },
      onVerified: async () => { await store.update(d => ({ ...d, account: { ...d.account, verified: true } })); },
      onRecover: async user => {
        if (user.onboardingCompleted) throw new Error("This account is already set up. Sign in normally to keep its saved adventure.");
        await store.update(d => {
          if (!user.email || user.email.toLowerCase() !== d.account.email.toLowerCase()) throw new Error("The signed-in account does not match this verification attempt.");
          return { ...d, account: { ...d.account, subject: String(user.id), verified: true } };
        });
      },
    }} /></SurfaceCard>}
    {(step === "sync" || step === "ready") && <>
      <StarterHeroPreview appearance={draft.appearance} />
      <UiText variant="section">{draft.displayName}’s first quests</UiText>
      {draft.quests.filter(q => q.selected).map(quest => <SurfaceCard key={quest.id} style={styles.summary}>
        <UiText variant="label">{quest.title}</UiText>
        <UiText variant="caption" style={styles.secondary}>{quest.repeatType === "DAILY" ? "Daily" : "One-time"} · {quest.serverId ? "Saved to your account" : "Ready to save"}</UiText>
      </SurfaceCard>)}
      {step === "sync" && <UiText variant="caption" style={styles.secondary}>If a save is interrupted, retry here. Confirmed quests are kept and an uncertain save uses the same secure retry key.</UiText>}
      {step === "sync" && !!error && <SecondaryButton title="Keep account’s saved appearance" disabled={busy} onPress={() => void run(async () => {
        const userId = String(auth.user?.id);
        const profile = (await api.get<SetupProfile>(apiRoutes.me, config(userId))).data;
        if (String(currentAuth.current.user?.id) !== draft.account.subject || profile.onboardingCompleted) throw new Error("Account changed or setup is already complete. Reconnect and retry.");
        await store.update(d => ({ ...d, appearance: normalizeAppearance(profile) }));
      })} />}
    </>}
  </AdventureFrame>;
}
function config(userId: string): AxiosRequestConfig {
  return { timeout: 15_000, expectedUserId: userId } as AxiosRequestConfig;
}
const styles = StyleSheet.create({
  choices: { gap: 10 }, summary: { gap: 6 }, secondary: { color: ui.colors.secondaryText },
  goalGrid: { flexGrow: 1, flexDirection: "row", flexWrap: "wrap", alignContent: "center", gap: 6 },
  goalChoice: { flexBasis: "46%", flexGrow: 1 },
  priorityGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 }, priority: { flexBasis: "46%", flexGrow: 1, minHeight: 64 },
  error: { color: ui.colors.danger },
});
