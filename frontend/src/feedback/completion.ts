import type { CompletionResponse, LevelProgress, User } from "../types";
import type { BuildingUpgradeBatch } from "../base/buildingProgress";
import type { CompletionTrace } from "./completionTrace";

export type CompletionEvent = {
  id: string;
  response: CompletionResponse;
  previous?: LevelProgress;
  previousCoins: number;
  following?: CompletionEvent[];
  trace?: CompletionTrace;
};

export const completionEntries = (event: CompletionEvent) => [event, ...(event.following ?? [])];
export const completionMilestone = (event: CompletionEvent) => event.response.progression.level > event.response.progression.previousLevel
  || event.response.newAchievements.length > 0 || event.response.goalRewards?.daily.awarded === true
  || event.response.goalRewards?.weekly.awarded === true;
export const completionTiming = (event: CompletionEvent) => ({
  motion: completionMilestone(event) ? 1500 : 1200,
});
// One presentation clock: reveal the earned shield, catch its checkmark, then fill XP.
export const VICTORY_SEQUENCE = {
  shieldStart: 80, shieldPeak: 240, shieldEnd: 380,
  highlightStart: 300, highlightPeak: 410, highlightEnd: 560, xpStart: 460,
} as const;
export function completionXpProgress(event: CompletionEvent, presentation: number) {
  const { motion } = completionTiming(event);
  const fraction = Math.max(0, Math.min(1, (presentation * motion - VICTORY_SEQUENCE.xpStart) / (motion - VICTORY_SEQUENCE.xpStart)));
  return fraction * fraction * (3 - 2 * fraction);
}
export function completionRewards(event: CompletionEvent) {
  return completionEntries(event).reduce((sum, entry) => ({ xp: sum.xp + entry.response.rewards.xp,
    coins: sum.coins + entry.response.rewards.coins, worldPoints: sum.worldPoints + (entry.response.rewards.worldPoints ?? 0) }),
  { xp: 0, coins: 0, worldPoints: 0 });
}

export function completionEvent(response: CompletionResponse, user?: User | null): CompletionEvent {
  const previousXp = response.player.xp - response.rewards.xp;
  // Old servers can use the last GET /me snapshot only when it exactly matches.
  // Never copy the leveling formula or animate from a stale account total.
  const previous = response.progression.previous ?? (user?.totalXp === previousXp
    && user.level === response.progression.previousLevel ? {
      level: user.level, totalXp: user.totalXp, xpIntoLevel: user.xpIntoLevel,
      xpForNextLevel: user.xpForNextLevel, xpToNextLevel: user.xpToNextLevel,
    } : undefined);
  return {
    id: JSON.stringify([response.task.taskId, response.task.repeatType === "NONE" ? "once" : response.time.date]),
    response,
    previous,
    previousCoins: response.player.coins - response.rewards.coins,
  };
}

export type CompletionQueue = {
  pending: CompletionEvent[];
  seen: string[];
  buildings: BuildingUpgradeBatch[];
  seenBuildingSources: string[];
  buildingTiers: Record<string, number>;
};
export const EMPTY_COMPLETION_QUEUE: CompletionQueue = {
  pending: [], seen: [], buildings: [], seenBuildingSources: [], buildingTiers: {},
};

export function completionQueue(state: CompletionQueue, action:
  | { type: "enqueue"; event: CompletionEvent }
  | { type: "finish"; id: string }
  | { type: "buildings"; batch: BuildingUpgradeBatch }
  | { type: "finishBuildings"; id: string }): CompletionQueue {
  if (action.type === "finishBuildings") return state.buildings[0]?.id === action.id
    ? { ...state, buildings: state.buildings.slice(1) } : state;
  if (action.type === "buildings") {
    if (state.seenBuildingSources.includes(action.batch.id)) return state;
    const buildingTiers = { ...state.buildingTiers };
    const upgrades = action.batch.upgrades.filter(upgrade => {
      if (upgrade.newTier <= Math.max(upgrade.previousTier, buildingTiers[upgrade.buildingId] ?? 0)) return false;
      buildingTiers[upgrade.buildingId] = upgrade.newTier;
      return true;
    });
    return {
      ...state, buildingTiers,
      seenBuildingSources: [...state.seenBuildingSources, action.batch.id],
      buildings: upgrades.length ? [...state.buildings, { ...action.batch, upgrades }] : state.buildings,
    };
  }
  if (action.type === "finish") return state.pending[0]?.id === action.id
    ? { ...state, pending: state.pending.slice(1) } : state;
  if (state.seen.includes(action.event.id)) return state;
  const tail = state.pending.at(-1);
  // Never change the visible panel. Combine only waiting routine confirmations;
  // retain their exact receipts/names and leave milestones in their own panels.
  const combine = state.pending.length > 1 && tail && !completionMilestone(tail) && !completionMilestone(action.event);
  const pending = combine ? [...state.pending.slice(0, -1), { ...tail, following: [...(tail.following ?? []), action.event] }]
    : [...state.pending, action.event];
  // Session-only; the provider is remounted on account change/logout.
  return { ...state, pending, seen: [...state.seen, action.event.id] };
}

export function completionFrame(event: CompletionEvent, fraction: number) {
  const t = Math.max(0, Math.min(1, fraction));
  const entries = completionEntries(event);
  const { progression, player } = entries.at(-1)!.response;
  const continuous = entries.every((entry, index) => index === 0 ||
    (entry.response.player.xp - entry.response.rewards.xp === entries[index - 1].response.player.xp
      && entry.previousCoins === entries[index - 1].response.player.coins));
  const previous = continuous ? event.previous : undefined;
  const end = progression.xpIntoLevel / progression.xpForNextLevel;
  let level = progression.level, progress = end;
  if (previous && t < 1) {
    const start = previous.xpIntoLevel / previous.xpForNextLevel;
    const crossed = Math.max(0, progression.level - previous.level);
    if (!crossed) progress = start + (end - start) * t;
    else {
      // A full bar represents a crossed level, not a fixed XP threshold.
      // Every crossed boundary gets its own fill/reset; the final bar keeps overflow.
      const segment = Math.min(crossed, Math.floor(t * (crossed + 1)));
      const local = t * (crossed + 1) - segment;
      level = previous.level + segment;
      const from = segment === 0 ? start : 0;
      const to = segment === crossed ? end : 1;
      progress = from + (to - from) * local;
    }
  }
  // Only the previous and confirmed final thresholds are known. Do not invent
  // thresholds for intermediate levels or copy the backend leveling formula.
  const xpForNextLevel = level === progression.level ? progression.xpForNextLevel
    : previous && level === previous.level ? previous.xpForNextLevel : null;
  const xpIntoLevel = xpForNextLevel === null ? null : t === 1 || !previous ? progression.xpIntoLevel
    : Math.round(previous.level === progression.level
      ? previous.xpIntoLevel + (progression.xpIntoLevel - previous.xpIntoLevel) * t : progress * xpForNextLevel);
  return {
    level, progress, xpForNextLevel, xpIntoLevel,
    coins: continuous ? Math.round(event.previousCoins + (player.coins - event.previousCoins) * t) : player.coins,
    leveledUp: progression.level > progression.previousLevel && level > progression.previousLevel,
  };
}

export function completionAnnouncement(event: CompletionEvent) {
  const { task, progression, newAchievements } = event.response;
  const rewards = completionRewards(event), entries = completionEntries(event);
  const title = entries.length > 1 ? `${entries.length} quests completed: ${entries.map(entry => entry.response.task.title).join("; ")}`
    : `${task.title} completed`;
  return `${title}. ${rewards.xp} XP and ${rewards.coins} coins earned.`
    + (rewards.worldPoints ? ` ${rewards.worldPoints} World Points earned.` : "")
    + (progression.level > progression.previousLevel ? ` Level up! Level ${progression.level}.` : "")
    + questCompletionMessages(event.response).map(message => ` ${message}.`).join("")
    + newAchievements.map(a => ` Achievement unlocked: ${a.name}.`).join("");
}

export function questCompletionMessages(response: CompletionResponse): string[] {
  const { goalRewards, activityStreak } = response;
  const messages: string[] = [];
  if (goalRewards?.daily.awarded) messages.push(`Daily Quest Complete · +${goalRewards.daily.worldPoints} World Points`);
  if (goalRewards?.weekly.awarded) messages.push(`Weekly Quest Complete · +${goalRewards.weekly.worldPoints} World Points`);
  if (activityStreak?.increased) messages.push(`${activityStreak.currentDays} Day Streak · Today counts`);
  return messages;
}
