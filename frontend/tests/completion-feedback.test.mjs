import { noticeJsxRuntime, noticeImport } from "./notice-test-support.mjs";
import * as dateFormat from "../src/utils/dateFormat.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import * as feedback from "../src/feedback/completion.ts";
import * as buildings from "../src/base/buildingProgress.ts";
import * as theme from "../src/theme/theme.ts";
import * as calendar from "../src/tasks/calendar.ts";
import * as scheduling from "../src/tasks/scheduling.ts";
import { apiError } from "../src/api/errors.ts";
import { deferred, memoryCache, tasks as cacheTasks, achievements as cacheAchievements, profile as cacheProfile, inventory as cacheInventory } from "./cache-test-support.mjs";
import * as appearance from "../src/avatar/appearance.ts";
import { SupersededCacheRead } from "../src/cache/PlayerCache.ts";
import { levelInfo } from "../../backend/layers/api-shared/nodejs/leveling.mjs";

const { completionEvent, completionFrame, completionAnnouncement, completionQueue, EMPTY_COMPLETION_QUEUE } = feedback;
const task = id => ({ taskId: id, title: `Task ${id}`, taskSize: "NORMAL", xpReward: 35, coinReward: 4,
  repeatType: "NONE", repeatDays: [], completed: false, currentStreak: 0, bestStreak: 0, active: true, archived: false, completedToday: false, isScheduledToday: true, isDueToday: true });
function response(id = "one", previousXp = 40, xp = 47) {
  const before = levelInfo(previousXp), after = levelInfo(previousXp + xp);
  return {
    task: { ...task(id), completedToday: true, isDueToday: false },
    rewards: { xp, coins: 7, worldPoints: 25 },
    progression: { ...after, totalXp: previousXp + xp, previousLevel: before.level,
      previous: { ...before, totalXp: previousXp }, leveledUp: after.level > before.level },
    player: { xp: previousXp + xp, coins: 37, level: after.level },
    time: { date: "2026-10-04", completedAt: "2026-10-04T12:00:00Z" }, newAchievements: [],
  };
}

test("feedback uses awarded XP/coins rather than the task's advisory base rewards", () => {
  const event = completionEvent(response());
  assert.match(completionAnnouncement(event), /47 XP and 7 coins earned/);
  assert.equal(event.previousCoins, 30);
  assert.equal(completionFrame(event, 0).coins, 30);
  assert.equal(completionFrame(event, 0.5).coins, 34);
  assert.equal(completionFrame(event, 1).coins, 37);
  assert.equal(completionFrame(event, 1).progress, 0.87);
  assert.equal(completionFrame(event, 1).leveledUp, false);
  assert.doesNotMatch(completionAnnouncement(event), /Level up|Achievement unlocked/);
});

test("coin uplift leaves victory receipts authoritative for old bases, new bases and actual bonuses", () => {
  for (const coins of [1, 2, 4, 5, 7, 12, 14]) {
    const receipt = response();
    receipt.task.coinReward = 999;
    receipt.rewards.coins = coins;
    receipt.player.coins = 100 + coins;
    const event = completionEvent(receipt);
    assert.equal(event.previousCoins, 100);
    assert.equal(completionFrame(event, 1).coins, 100 + coins);
    assert.ok(completionAnnouncement(event).includes(`47 XP and ${coins} coins earned`));
  }
});

test("XP fills through a variable-threshold level boundary and preserves exact overflow", () => {
  const event = completionEvent(response("level", 90, 20));
  assert.equal(completionFrame(event, 0).progress, 0.9);
  assert.ok(completionFrame(event, 0.499).progress > 0.999);
  assert.deepEqual(completionFrame(event, 0.5), { level: 2, progress: 0, xpIntoLevel: 0,
    xpForNextLevel: levelInfo(110).xpForNextLevel, coins: 34, leveledUp: true });
  assert.equal(completionFrame(event, 1).progress, 10 / levelInfo(110).xpForNextLevel);
  assert.match(completionAnnouncement(event), /Level up! Level 2/);
});

test("XP counters advance from the receipt's previous state and end at exact confirmed values", () => {
  const event = completionEvent(response("routine", 40, 35));
  assert.equal(completionFrame(event, 0).xpIntoLevel, 40);
  assert.equal(completionFrame(event, 0.5).xpIntoLevel, 58);
  assert.equal(completionFrame(event, 1).xpIntoLevel, 75);
  assert.equal(completionFrame(event, 1).xpForNextLevel, event.response.progression.xpForNextLevel);
  const old = response(); delete old.progression.previous;
  const unknown = completionEvent(old);
  assert.equal(completionFrame(unknown, 0).xpIntoLevel, old.progression.xpIntoLevel, "missing prior evidence must not fabricate a start");
});

test("one bounded victory clock reveals the shield before server-confirmed XP advances", () => {
  for (const event of [completionEvent(response()), completionEvent(response("milestone", 90, 20))]) {
    const { motion } = feedback.completionTiming(event), sequence = feedback.VICTORY_SEQUENCE;
    assert.ok(motion >= 1000 && motion <= 1500);
    assert.ok(sequence.shieldStart < sequence.shieldEnd && sequence.shieldEnd < sequence.xpStart);
    for (const time of [-1, 0, sequence.shieldEnd, sequence.xpStart]) {
      assert.ok(Math.abs(feedback.completionXpProgress(event, time / motion)) < 1e-12);
    }
    const middle = (sequence.xpStart + motion) / 2 / motion;
    assert.ok(Math.abs(feedback.completionXpProgress(event, middle) - .5) < 1e-12);
    assert.equal(feedback.completionXpProgress(event, 1), 1);
    assert.equal(feedback.completionXpProgress(event, 2), 1);
    assert.deepEqual(completionFrame(event, feedback.completionXpProgress(event, 1)), completionFrame(event, 1));
  }
});

test("multiple crossed levels reset separately without a copied XP formula", () => {
  const event = completionEvent(response("multi", 90, 1000));
  const crossed = event.response.progression.level - event.previous.level;
  assert.ok(crossed > 1);
  for (let i = 1; i <= crossed; i++) {
    const frame = completionFrame(event, i / (crossed + 1));
    assert.equal(frame.level, event.previous.level + i);
    assert.equal(frame.progress, 0);
    if (frame.level !== event.response.progression.level) {
      assert.equal(frame.xpForNextLevel, null, "intermediate thresholds must not be guessed");
      assert.equal(frame.xpIntoLevel, null);
    }
  }
  const final = event.response.progression;
  assert.equal(completionFrame(event, 1).progress, final.xpIntoLevel / final.xpForNextLevel);
});

test("only actual level increases and newly awarded achievements are announced", () => {
  const data = response();
  data.progression.leveledUp = true; // Never trust a flag over unchanged levels.
  data.newAchievements = [{ achievementId: "new", name: "First Steps" }];
  const event = completionEvent(data);
  assert.equal(completionFrame(event, 1).leveledUp, false);
  assert.doesNotMatch(completionAnnouncement(event), /Level up|owned|equipped/);
  assert.match(completionAnnouncement(event), /Achievement unlocked: First Steps/);
});

test("old response fallback accepts only a matching server profile snapshot", () => {
  const data = response();
  const previous = data.progression.previous;
  delete data.progression.previous;
  assert.deepEqual(completionEvent(data, previous).previous, previous);
  const stale = completionEvent(data, { ...previous, totalXp: 0 });
  assert.equal(stale.previous, undefined);
  assert.equal(completionFrame(stale, 0).progress, completionFrame(stale, 1).progress);
});

test("rapid events stay FIFO, duplicates never replay, and stale timers cannot drop the next event", () => {
  const first = completionEvent(response("first")), second = completionEvent(response("second"));
  let queue = completionQueue(EMPTY_COMPLETION_QUEUE, { type: "enqueue", event: first });
  queue = completionQueue(queue, { type: "enqueue", event: second });
  assert.deepEqual(queue.pending, [first, second]);
  assert.equal(completionQueue(queue, { type: "enqueue", event: first }), queue);
  queue = completionQueue(queue, { type: "finish", id: first.id });
  assert.deepEqual(queue.pending, [second]);
  assert.equal(completionQueue(queue, { type: "finish", id: first.id }), queue);
  assert.equal(completionQueue(queue, { type: "enqueue", event: first }), queue);
  const daily = response("daily");
  daily.task.repeatType = "DAILY";
  queue = completionQueue(queue, { type: "enqueue", event: completionEvent(daily) });
  daily.time = { ...daily.time, date: "2026-10-05" };
  queue = completionQueue(queue, { type: "enqueue", event: completionEvent(daily) });
  assert.equal(queue.pending.length, 2);
  assert.equal(feedback.completionEntries(queue.pending[1]).length, 2, "next-day recurring completions retain distinct receipts in a waiting batch");
});

test("rapid routines combine only while waiting, retaining every name and exact reward; milestones stay separate", () => {
  let queue = EMPTY_COMPLETION_QUEUE;
  const events = Array.from({ length: 10 }, (_, i) => {
    const receipt = response(`quest-${i}`, i * 2, 2);
    receipt.player.coins = 30 + (i + 1) * 7; receipt.rewards.worldPoints = 0;
    return completionEvent(receipt);
  });
  for (const event of events) queue = completionQueue(queue, { type: "enqueue", event });
  assert.equal(queue.pending.length, 2, "ten routines need two panels, not ten overlapping celebrations");
  assert.equal(queue.pending[0], events[0], "the visible panel is never changed/restarted by a new receipt");
  assert.deepEqual(feedback.completionEntries(queue.pending[1]).map(e => e.id), events.slice(1).map(e => e.id));
  assert.deepEqual(feedback.completionRewards(queue.pending[1]), { xp: 18, coins: 63, worldPoints: 0 });
  assert.equal(completionFrame(queue.pending[1], 1).coins, 100);
  for (let i = 1; i < 10; i++) assert.ok(completionAnnouncement(queue.pending[1]).includes(`Task quest-${i}`));
  const milestone = completionEvent(response("level", 90, 20));
  queue = completionQueue(queue, { type: "enqueue", event: milestone });
  assert.equal(queue.pending[2], milestone);
  assert.ok(feedback.completionTiming(events[0]).motion < feedback.completionTiming(milestone).motion);
  assert.equal(completionQueue(queue, { type: "enqueue", event: events[4] }), queue);
  queue = completionQueue(queue, { type: "finish", id: events[0].id });
  assert.equal(completionQueue(queue, { type: "finish", id: events[0].id }), queue);
  const interrupted = { ...queue.pending[0], following: queue.pending[0].following.map(e => ({ ...e, previousCoins: 999 })) };
  assert.equal(completionFrame(interrupted, 0).coins, 100, "unrelated balance changes do not invent intermediate account totals");
});

const require = createRequire(import.meta.url);
function load(path, imports, exportName = "default") {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  new Function("exports", "require", code)(exports, id => {
    if (id === "react/jsx-runtime") return noticeJsxRuntime;
    const notice = noticeImport(id, imports); if (notice !== undefined) return notice;
    if (id === "../utils/dateFormat") return dateFormat;
    if (id === "./ScheduleInput") return "Input";
    if (id === "@expo/vector-icons/MaterialCommunityIcons") return "Icon";
    if (id === "../../assets/ui/fantasy/victory-crest.png") return "local-victory-crest.png";
    if (id === "react-native-svg" && !(id in imports)) return { __esModule: true, default: "Svg", Circle: "Circle", Defs: "Defs", Image: "SceneImage", LinearGradient: "LinearGradient", RadialGradient: "RadialGradient", Mask: "Mask", Path: "Path", Rect: "Rect", Stop: "Stop" };
    if (id === "./VictoryPanel") return load("../src/components/VictoryPanel.tsx", {
      "react-native": { ...imports["react-native"], useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }) },
      "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) },
      "../feedback/completion": feedback, "../theme/theme": theme, "./XPBar": "XPBar",
      "./ui/PageBackground": "PageBackground", "./ui/Primitives": { UiText: "Text", SurfaceCard: "SurfaceCard" },
      "./ui/Indicators": { ResourcePill: "ResourcePill", BadgePill: "BadgePill" },
    });
    if (!(id in imports)) throw new Error(`Unmocked import: ${id}`);
    return imports[id];
  });
  return exports[exportName];
}
const GameFeedback = load("../src/feedback/gameFeedback.ts", {}, "GameFeedback");
function hooks() {
  let cursor = 0;
  const state = [], effects = [];
  const react = {
    useState: initial => {
      const key = cursor++;
      if (!(key in state)) state[key] = typeof initial === "function" ? initial() : initial;
      return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
    },
    useRef: initial => react.useState({ current: initial })[0],
    useCallback: fn => fn,
    useEffect: fn => effects.push(fn),
  };
  return { react, effects, render: fn => { cursor = 0; effects.length = 0; return fn(); } };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.type?.name === "VictoryPanel" ? tree.type(tree.props) : tree.props.children)] : [];
}
const text = tree => typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree)
  ? tree.map(text).join("") : tree?.props ? text(tree.type?.name === "VictoryPanel" ? tree.type(tree.props) : tree.props.children) : "";
const native = { ...Object.fromEntries(["ActivityIndicator", "Image", "Pressable", "ScrollView", "Text", "View", "Modal", "StatusBar"].map(name => [name, name])),
  findNodeHandle: () => null,
  StyleSheet: { create: value => value }, Platform: { select: value => value.default }, Alert: { alert() {} },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } };
const tick = () => new Promise(setImmediate);

test("victory composes the existing scene, parchment card, HUD resources and shared Claim without new scenery or reward logic", () => {
  const Panel = load("../src/components/VictoryPanel.tsx", {
    "react-native": { ...native, Animated: { View: "AnimatedView" }, useWindowDimensions: () => ({ width: 320, height: 568, fontScale: 1 }) },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) },
    "../feedback/completion": feedback, "../theme/theme": theme, "./XPBar": "XPBar", "./ui/PageBackground": "PageBackground",
    "./ui/Primitives": { UiText: "Text", SurfaceCard: "SurfaceCard" },
    "./ui/Indicators": { ResourcePill: "ResourcePill", BadgePill: "BadgePill" },
  });
  const event = completionEvent(response()), dismissed = [], acknowledged = [];
  const tree = Panel({ event, frame: completionFrame(event, 1), reducedMotion: true,
    rewardNames: {}, onDismiss: () => dismissed.push(true), onAcknowledge: () => acknowledged.push(true) });
  const all = nodes(tree);
  assert.equal(tree.type, "PageBackground"); assert.equal(tree.props.accessibilityViewIsModal, true);
  assert.ok(all.some(node => node.type === "SurfaceCard" && node.props.framed));
  assert.ok(all.some(node => node.type === "SceneImage" && node.props.href === "local-castle-garden.png" && node.props.mask === "url(#victory-garden-mask)"));
  assert.ok(all.some(node => node.type === "Svg" && node.props.accessible === false && node.props.pointerEvents === "none"));
  assert.ok(all.some(node => node.type === "Stop" && node.props.offset === "1" && node.props.stopOpacity === 0), "scene alpha fades completely into the existing paper beneath");
  assert.deepEqual(all.filter(node => node.type === "ResourcePill").map(node => [node.props.resource, node.props.value, node.props.tone]),
    [["xp", "+47 XP", "plaque"], ["coins", "+7 coins", "plaque"], ["worldPoints", "+25 World Points", "plaque"]]);
  assert.ok(all.every(node => !["Crest", "Backdrop"].includes(node.type)));
  assert.doesNotMatch(text(tree), /Experience earned|Your next discovery|A MOMENT OF VICTORY|Already added to your adventure/);
  const scroll = all.find(node => node.type === "ScrollView");
  assert.equal(scroll.props.showsVerticalScrollIndicator, false); assert.equal(scroll.props.showsHorizontalScrollIndicator, false);
  assert.notEqual(scroll.props.scrollEnabled, false); assert.equal(scroll.props.keyboardShouldPersistTaps, "handled");
  const claim = all.find(node => node.props.accessibilityLabel === "Claim Rewards");
  claim.props.onPress(); assert.equal(acknowledged.length, 1); assert.equal(dismissed.length, 0);
  assert.equal(claim.props.feedback, "none"); assert.match(claim.props.accessibilityHint, /No additional coins or XP/);
});

test("the supplied crest remains unmodified, fits compact/standard medallions and adds motion only when allowed", () => {
  const bytes = readFileSync(new URL("../assets/ui/fantasy/victory-crest.png", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "789b7760b89e0d90ef97e3d558bc00cf967ff249ed19e0fc6c6ae12370cce45b");
  assert.equal(bytes.readUInt32BE(16), 1254); assert.equal(bytes.readUInt32BE(20), 1254);
  for (const [width, height, expectedSize] of [[320, 568, 120], [390, 844, 144]]) {
    const Panel = load("../src/components/VictoryPanel.tsx", {
      "react-native": { ...native, Animated: { View: "AnimatedView" }, useWindowDimensions: () => ({ width, height, fontScale: 1 }) },
      "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) },
      "../feedback/completion": feedback, "../theme/theme": theme, "./XPBar": "XPBar", "./ui/PageBackground": "PageBackground",
      "./ui/Primitives": { UiText: "Text", SurfaceCard: "SurfaceCard" },
      "./ui/Indicators": { ResourcePill: "ResourcePill", BadgePill: "BadgePill" },
    });
    const event = completionEvent(response());
    for (const reducedMotion of [true, null, false]) {
      const interpolations = [];
      const tree = Panel({ event, frame: completionFrame(event, 1), reducedMotion, rewardNames: {}, onDismiss() {}, onAcknowledge() {},
        progress: { interpolate: options => { interpolations.push(options); return options; } } });
      const all = nodes(tree), medallion = all.find(node => node.props.testID === "victory-medallion");
      const style = Object.assign({}, ...medallion.props.style.filter(Boolean));
      assert.equal(style.width, expectedSize); assert.equal(style.height, expectedSize);
      assert.equal(medallion.props.pointerEvents, "none"); assert.equal(medallion.props.accessibilityElementsHidden, true);
      const crest = all.find(node => node.props.testID === "victory-crest");
      assert.equal(crest.props.href, "local-victory-crest.png");
      assert.equal(crest.props.preserveAspectRatio, "xMidYMid meet");
      // Supplied art's visible alpha bounds map wholly inside the 144-unit SVG.
      assert.ok(-6 + 137 / 1254 * 160 > 0 && -6 + 1079 / 1254 * 160 < 144);
      assert.ok(53 / 1254 * 160 > 0 && 1083 / 1254 * 160 < 144);
      assert.equal(Boolean(style.transform), false, "the ring stays visible and still while the shield is earned");
      const shield = all.find(node => node.props.testID === "victory-shield-reveal");
      const shieldStyle = Object.assign({}, ...shield.props.style.filter(Boolean));
      if (reducedMotion !== false) assert.equal(interpolations.length, 0, "unknown/reduced motion is static");
      else {
        assert.deepEqual(shieldStyle.transform[0].scale.outputRange, [.9, .9, 1.02, 1, 1]);
        assert.deepEqual(shieldStyle.opacity.outputRange, [0, 0, 1, 1]);
      }
    }
  }
});

function goals(daily = 2, weekly = 9, days = 7) {
  const goal = (current, target, worldPoints) => ({ current, target, remaining: Math.max(0, target - current), progressPercent: Math.min(100, current / target * 100),
    completed: current >= target, reward: { worldPoints, granted: current >= target,
      ...(current >= target ? { earnedWorldPoints: worldPoints } : {}) } });
  return { date: "2026-10-05", week: "2026-W41", timeZone: "America/New_York", refreshAfterMs: 60_000,
    player: { worldPoints: 412 }, daily: { tasks: goal(daily, 3, 32) }, weekly: { tasks: goal(weekly, 15, 113) },
    streak: { currentDays: days, longestDays: days, completedToday: daily > 0 } };
}

test("quest cards render server progress, preview/granted states, activity streak and accessible labels without color/motion", () => {
  const Quests = load("../src/components/QuestProgress.tsx", { "react-native": native,
    "./ui/Indicators": { BadgePill: ({ label }) => require("react/jsx-runtime").jsx("Text", { children: label }) },
    "../theme/theme": theme, "./LifeCard": "LifeCard", "./XPBar": "XPBar" });
  function expand(tree) {
    if (Array.isArray(tree)) return tree.map(expand);
    if (!tree?.props) return tree;
    if (typeof tree.type === "function") return expand(tree.type(tree.props));
    return { ...tree, props: { ...tree.props, children: expand(tree.props.children) } };
  }
  for (const [daily, weekly, days] of [[0, 0, 1], [2, 9, 7], [3, 15, 8]]) {
    const tree = expand(Quests({ goals: goals(daily, weekly, days) }));
    assert.match(text(tree), new RegExp(`${daily} / 3`));
    assert.match(text(tree), new RegExp(`${weekly} / 15`));
    assert.match(text(tree), new RegExp(`${days} ${days === 1 ? "day" : "days"}`));
    assert.match(text(tree), /Monday, Oct 5/);
    assert.match(text(tree), daily < 3 ? /Reward: \+32 World Points/ : /✓ Complete.*\+32 World Points earned/);
    assert.match(text(tree), weekly < 15 ? /Reward: \+113 World Points/ : /✓ Complete.*\+113 World Points earned/);
    assert.ok(nodes(tree).some(node => node.props.accessibilityLabel?.includes(`Daily Quest, ${daily} of 3 tasks completed.`)));
    assert.ok(nodes(tree).some(node => node.props.accessibilityLabel?.includes(`Weekly Quest, ${weekly} of 15 tasks completed.`)));
    assert.ok(nodes(tree).some(node => node.props.accessibilityLabel?.includes(`Daily activity streak, ${days} days.`)));
  }
  const oldServer = goals(3, 15);
  delete oldServer.streak;
  delete oldServer.daily.tasks.reward.earnedWorldPoints;
  const tree = expand(Quests({ goals: oldServer }));
  assert.match(text(tree), /Reward granted/);
  assert.match(text(tree), /Streak status is not available/);
  assert.doesNotMatch(text(tree), /32 World Points earned/);
});

test("quest celebrations use only awarded flags and first-day activity, not counts, previews or task streaks", () => {
  const data = response();
  assert.deepEqual(feedback.questCompletionMessages(data), []);
  data.goalRewards = { daily: { awarded: false, worldPoints: 32 }, weekly: { awarded: false, worldPoints: 113 } };
  data.activityStreak = { currentDays: 8, longestDays: 8, completedToday: true, increased: false };
  assert.deepEqual(feedback.questCompletionMessages(data), []);
  data.goalRewards.daily.awarded = true;
  data.goalRewards.weekly.awarded = true;
  data.activityStreak.increased = true;
  assert.deepEqual(feedback.questCompletionMessages(data), [
    "Daily Quest Complete · +32 World Points", "Weekly Quest Complete · +113 World Points", "8 Day Streak · Today counts"
  ]);
  const event = completionEvent(data);
  let queue = completionQueue(EMPTY_COMPLETION_QUEUE, { type: "enqueue", event });
  queue = completionQueue(queue, { type: "finish", id: event.id });
  assert.equal(completionQueue(queue, { type: "enqueue", event }), queue, "duplicate response cannot replay quest bonuses");
  assert.match(completionAnnouncement(event), /Daily Quest Complete.*Weekly Quest Complete.*8 Day Streak/);
});

async function dashboard(readGoals) {
  const h = hooks();
  let focus, appState, removed = false, refreshKey = 0;
  const HomeContent = load("../src/components/HomeContent.tsx", {
    react: h.react, "react-native": native, "../theme/theme": theme,
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) },
    "react-native-svg": { __esModule: true, default: "Svg", Defs: "Defs", LinearGradient: "LinearGradient", Rect: "Rect", Stop: "Stop" },
    "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "../avatar/assetRegistry": { getEquippedSceneSource() {} }, "../tasks/scheduling": scheduling,
    "./AvatarRenderer": "Avatar", "./LifeButton": "Button", "./QuestProgress": "Quests", "./XPBar": "XPBar",
    "./ui/Indicators": { BadgePill: "Badge", ResourceCluster: "Resources",
      ResourcePill: ({ value }) => require("react/jsx-runtime").jsx("Text", { children: value }) },
    "./ui/Primitives": Object.fromEntries(["EmptyState", "ListRowCard", "ScreenShell", "SectionHeader", "SurfaceCard", "UiPressable", "UiText"].map(x => [x, x])),
  });
  const Screen = load("../app/(tabs)/dashboard.tsx", {
    react: h.react, "react-native": { ...native, AppState: { currentState: "active",
      addEventListener: (_, fn) => { appState = fn; return { remove: () => { removed = true; } }; } } },
    "expo-router": { router: {}, useFocusEffect: fn => { focus = fn; } },
    "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "../../src/api/client": { apiError, api: { get: async route => ({ data: route === "goals" ? await readGoals()
      : route === "tasks" ? { ...cacheTasks, tasks: [] } : route === "me" ? cacheProfile : route === "inventory" ? cacheInventory : cacheAchievements }) } },
    "../../src/api/routes": { apiRoutes: { goals: "goals", achievements: "achievements", tasks: "tasks", me: "me", inventory: "inventory" } },
    "../../src/components/HomeContent": HomeContent,
    "../../src/cache/playerData": { playerCache: memoryCache().cache }, "../../src/cache/PlayerCache": { SupersededCacheRead },
    "../../src/avatar/prefetch": { prefetchAvatarAssets: async () => {} },
    "../../src/avatar/appearance": appearance, "../../src/avatar/localAppearance": { getLocalAppearance: async () => appearance.DEFAULT_APPEARANCE, setLocalAppearance: async () => {} },
    "../../src/home/avatar": { homeAvatarFromInventory: (_inventory, appearance) => ({ avatar: { bodyType: appearance.bodyType }, cosmetics: [] }) },
    "../../src/components/LifeCard": "LifeCard", "../../src/components/XPBar": "XPBar", "../../src/components/QuestProgress": "Quests",
    "../../src/ads/Ads": { BannerAdPlacement: "Banner" },
    "../../src/context/AuthContext": { useAuth: () => ({ user: { id: "test-user" }, refreshUser: async () => true, dashboardRefreshKey: refreshKey }) },
    "../../src/theme/theme": theme
  });
  const render = () => {
    const content = h.render(Screen);
    const tree = HomeContent(content.props);
    // Expand the display-only balance pill; leave Quests as the tested seam.
    function expand(node) {
      if (Array.isArray(node)) return node.map(expand);
      if (!node?.props) return node;
      if (typeof node.type === "function" && "resource" in node.props) return expand(node.type(node.props));
      return { ...node, props: { ...node.props, children: expand(node.props.children) } };
    }
    return expand(tree);
  };
  render(); let cleanup = focus(); await tick();
  return { render, state: value => appState(value), dispose: () => cleanup(), removed: () => removed,
    refocus: async () => { cleanup(); refreshKey++; render(); cleanup = focus(); await tick(); } };
}

test("Home keeps last confirmed quests/balance when refresh fails; focus and foreground reload, blur stops polling", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0, failed = false;
  const snapshot = goals();
  const ui = await dashboard(async () => { calls++; if (failed) throw new Error("offline"); return snapshot; });
  assert.equal(nodes(ui.render()).find(node => node.type === "Quests").props.goals, snapshot);
  failed = true;
  t.mock.timers.tick(60_000); await tick();
  assert.equal(calls, 2);
  assert.equal(nodes(ui.render()).find(node => node.type === "Quests").props.goals, snapshot);
  assert.match(text(ui.render()), /Showing last confirmed progress/);
  assert.match(text(ui.render()), /412/);
  assert.ok(nodes(ui.render()).some(node => node.props.accessibilityRole === "alert"));
  failed = false; ui.state("active"); await tick();
  assert.doesNotMatch(text(ui.render()), /Could not refresh/);
  await ui.refocus(); assert.equal(calls, 4);
  ui.dispose(); const finalCalls = calls;
  t.mock.timers.tick(120_000); await tick();
  assert.equal(calls, finalCalls); assert.equal(ui.removed(), true);
});

test("Home never fabricates zero progress on initial failure and honors server midnight delay", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const ui = await dashboard(async () => {
    calls++;
    if (calls === 1) throw new Error("offline");
    return { ...goals(calls === 2 ? 3 : 0), refreshAfterMs: 1200 };
  });
  assert.equal(nodes(ui.render()).some(node => node.type === "Quests"), false);
  assert.match(text(ui.render()), /Could not load quests/);
  t.mock.timers.tick(60_000); await tick();
  assert.equal(nodes(ui.render()).find(node => node.type === "Quests").props.goals.daily.tasks.current, 3);
  t.mock.timers.tick(1199); await tick(); assert.equal(calls, 2);
  t.mock.timers.tick(1); await tick(); assert.equal(calls, 3);
  assert.equal(nodes(ui.render()).find(node => node.type === "Quests").props.goals.daily.tasks.current, 0);
  ui.dispose();
});

async function tasksScreen(post, { refreshUser = async () => {}, readWorld = async () => world(1), initialWorld = null,
  readTasks } = {}) {
  const h = hooks(), events = [], calls = [], buildingEvents = [], feedbackCalls = [];
  const cache = memoryCache().cache;
  if (initialWorld) cache.set("test-user", "world", initialWorld);
  let focus, refreshes = 0;
  const tasks = [task("one"), task("two")];
  const Content = load("../src/components/TasksContent.tsx", {
    react: h.react, "react-native": native, "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "../theme/theme": theme, "../tasks/calendar": calendar, "./TaskCalendar": "TaskCalendar", "../tasks/scheduling": scheduling, "./LifeButton": "LifeButton",
    "./ui/Indicators": { BadgePill: "Badge" },
    "./ui/Primitives": { UiPressable: "Pressable", UiText: "Text", ScreenShell: "ScrollView", SurfaceCard: "Card",
      FilterChip: "FilterChip", SectionHeader: "SectionHeader", EmptyState: "EmptyState" },
  });
  const Screen = load("../app/(tabs)/tasks.tsx", {
    "../../src/components/TasksContent": "TasksContent",
    "../../src/cache/playerData": { playerCache: cache }, "../../src/cache/PlayerCache": { SupersededCacheRead },
    "../../src/tasks/calendar": calendar,
    "../../src/tasks/occurrences": { completeOccurrence: () => assert.fail("Unexpected occurrence completion in legacy fixture") },
    "../../src/tasks/useTaskCalendar": { useTaskCalendar: () => ({ data: null, loading: false, error: "", unavailable: true, invalidate() {}, refresh: async () => {} }) },
    "../../src/tasks/saveTask": { saveTask: () => assert.fail("completion must not create tasks") },
    react: h.react, "react-native": native,
    "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "expo-router": { useFocusEffect: fn => { focus = fn; } },
    "../../src/api/client": { apiError, api: {
      get: async route => ({ data: route === "world" ? await readWorld() : readTasks ? await readTasks(tasks) : { ...cacheTasks, tasks: [...tasks] } }),
      post: async (route, body) => {
        calls.push({ route, body });
        const data = await post(route);
        tasks[tasks.findIndex(t => t.taskId === data.task.taskId)] = data.task;
        return { data };
      },
    } },
    "../../src/api/routes": { apiRoutes: { tasks: "tasks", world: "world", completeTask: id => `tasks/${id}/complete` } },
    "../../src/base/buildingProgress": buildings,
    "../../src/feedback/completion": feedback,
    "../../src/components/LifeButton": "LifeButton", "../../src/components/LifeCard": "LifeCard", "../../src/components/LifeInput": "LifeInput",
    "../../src/components/TaskEditor": "TaskEditor", "../../src/tasks/scheduling": scheduling,
    "../../src/context/AuthContext": { useAuth: () => ({ user: { id: "test-user" }, refreshUser, triggerDashboardRefresh: () => refreshes++ }) },
    "../../src/context/GameFeedbackContext": { useGameFeedback: () => ({ interaction: kind => feedbackCalls.push(kind), failure: () => feedbackCalls.push("error") }) },
    "../../src/context/CompletionFeedbackContext": { useCompletionFeedback: () => event => events.push(event),
      useBuildingFeedback: () => ({ enqueue: batch => buildingEvents.push(batch) }) },
    "../../src/theme/theme": theme,
  });
  const render = () => h.render(() => Content({ ...Screen().props, calendar: undefined }));
  render(); const cleanup = focus(); await tick(); cleanup();
  const button = id => nodes(render()).find(n => n.props.accessibilityLabel === `Complete Task ${id}`);
  return { render, button, events, buildingEvents, calls, cache, feedbackCalls, refreshes: () => refreshes,
    showAll: () => nodes(render()).find(n => n.type === "FilterChip" && n.props.label === "All").props.onPress() };
}

test("task action waits for server success, guards same-tick taps, and survives refresh failure", async () => {
  let resolve;
  const ui = await tasksScreen(() => new Promise(done => { resolve = done; }), {
    refreshUser: async () => { throw new Error("offline refresh"); },
  });
  const press = ui.button("one").props.onPress;
  press(); press();
  assert.deepEqual(ui.feedbackCalls, ["tap"], "tap feedback is immediate and duplicate submissions are silent");
  assert.equal(ui.calls.length, 1, "POST starts synchronously without a presentation read");
  await tick();
  assert.deepEqual(ui.calls, [{ route: "tasks/one/complete", body: {} }]);
  assert.equal(ui.events.length, 0);
  assert.equal(ui.button("one").props.accessibilityHint, "Task is not currently available");
  assert.equal(ui.button("one").props.accessibilityState.busy, true);
  const data = response(); resolve(data); await tick();
  assert.deepEqual(ui.events, [data]);
  assert.equal(ui.button("one").props.disabled, true, "today's confirmed occurrence stays checked");
  ui.showAll();
  assert.equal(ui.button("one").props.accessibilityHint, "Already completed");
  assert.equal(ui.button("one").props.disabled, true);
  assert.equal(ui.refreshes(), 1);
});

test("failed and already-completed requests never emit success or optimistic rewards", async () => {
  for (const error of [new Error("offline"), { response: { data: { error: { code: "TASK_ALREADY_COMPLETED", message: "Already completed" } } } }]) {
    const ui = await tasksScreen(async () => { throw error; });
    ui.button("one").props.onPress(); await tick();
    assert.equal(ui.events.length, 0);
    assert.deepEqual(ui.feedbackCalls, ["tap", "error"]);
    assert.equal(ui.buildingEvents.length, 0);
    assert.equal(ui.button("one").props.accessibilityHint, "Confirm task completion");
    assert.equal(ui.button("one").props.accessibilityState.busy, false);
    assert.equal(ui.button("one").props.disabled, false);
    assert.ok(nodes(ui.render()).some(n => n.props.accessibilityRole === "alert"));
  }
});

test("two confirmed task actions emit two distinct events without waiting for animation", async () => {
  const ui = await tasksScreen(async route => response(route.split("/")[1]));
  ui.button("one").props.onPress(); await tick();
  ui.button("two").props.onPress(); await tick();
  assert.deepEqual(ui.events.map(e => e.task.taskId), ["one", "two"]);
});

test("hung refreshes never block the next completion; stale reads cannot undo confirmed rows or totals", async () => {
  const worldRead = deferred(), profileRead = deferred(), refreshes = [];
  let reads = 0;
  const ui = await tasksScreen(async route => response(route.split("/")[1]), {
    initialWorld: world(1), readWorld: () => worldRead.promise, refreshUser: () => profileRead.promise,
    readTasks: tasks => {
      const snapshot = { ...cacheTasks, tasks: [...tasks] };
      if (++reads === 1) return Promise.resolve(snapshot);
      const pending = deferred(); refreshes.push({ ...pending, snapshot }); return pending.promise;
    },
  });
  const stalePress = ui.button("one").props.onPress;
  stalePress(); stalePress();
  assert.equal(ui.calls.length, 1, "same-tick taps send one request immediately");
  await tick();
  assert.equal(ui.events.length, 1);
  assert.equal(ui.button("two").props.disabled, false, "unrelated GETs/profile/world are still pending");
  stalePress(); assert.equal(ui.calls.length, 1, "a stale callback cannot resubmit the confirmed occurrence");
  ui.button("two").props.onPress(); await tick();
  assert.deepEqual(ui.events.map(e => e.task.taskId), ["one", "two"]);
  assert.match(text(ui.render()), /0 due · 2 completed/);
  assert.equal(ui.refreshes(), 2, "Home refresh is signaled at confirmation, not after scenery");
  refreshes[1].resolve(refreshes[1].snapshot); await tick();
  refreshes[0].resolve(refreshes[0].snapshot); await tick();
  assert.equal(ui.button("one").props.disabled, true); assert.equal(ui.button("two").props.disabled, true);
  assert.equal(ui.cache.peek("test-user", "tasks").tasks.every(row => row.completedToday), true);
  worldRead.resolve(world(2)); profileRead.resolve(true); await tick();
  assert.equal(ui.buildingEvents.length, 1, "a superseded world's late result cannot replay the older source");
});

test("reduced motion shows final server values, announces accessibly, and cleans up", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = hooks(), announced = [], done = [], values = [];
  let starts = 0, stops = 0, removed = 0;
  const Card = load("../src/components/CompletionFeedback.tsx", {
    react: h.react,
    "react-native": { ...native, Platform: { ...native.Platform, OS: "ios" }, Easing: { inOut: v => v, quad: 0 },
      AccessibilityInfo: { isReduceMotionEnabled: async () => true,
        addEventListener: () => ({ remove() {} }), announceForAccessibility: value => announced.push(value) },
      Animated: { View: "AnimatedView", Value: class { setValue(v) { values.push(v); } addListener() { return "listener"; } removeListener() { removed++; } },
        timing: () => ({ start() { starts++; }, stop() { stops++; } }) },
    },
    "../api/client": { api: {} }, "../api/routes": { apiRoutes: {} },
    "../feedback/completion": feedback, "../theme/theme": theme, "./CompletionScene": "Scene", "./XPBar": "XPBar",
  });
  const data = response("level", 90, 20);
  data.goalRewards = { daily: { awarded: true, worldPoints: 32 }, weekly: { awarded: true, worldPoints: 113 } };
  data.activityStreak = { currentDays: 8, longestDays: 8, completedToday: true, increased: true };
  data.player.worldPoints = 412;
  const event = completionEvent(data);
  const render = () => h.render(() => Card({ event, onDone: id => done.push(id) }));
  render(); const cleanupAccessibility = h.effects[0](); await tick();
  render().props.onShow();
  render(); const cleanupAnimation = h.effects[1]();
  const tree = render();
  assert.equal(starts, 0);
  assert.match(text(tree), /Level Up!.*Level 2/);
  assert.match(text(tree), /37 coins total/);
  assert.match(text(tree), /Daily Quest Complete · \+32 World Points/);
  assert.match(text(tree), /Weekly Quest Complete · \+113 World Points/);
  assert.match(text(tree), /8 Day Streak/);
  assert.match(text(tree), /412 World Points total/);
  assert.ok(nodes(tree).find(n => n.props.testID === "quest-reward-panel"));
  assert.equal([nodes(tree).find(n => n.props.testID === "quest-reward-panel").props.style].flat(Infinity).some(style => style?.transform), false);
  assert.equal(text(nodes(tree).find(n => n.props.testID === "quest-awarded-xp")), "+20 XP");
  assert.equal(text(nodes(tree).find(n => n.props.testID === "quest-awarded-coins")), "+7 coins");
  assert.equal(announced.length, 1); assert.ok(announced[0].startsWith(completionAnnouncement(event)));
  assert.match(announced[0], /Claim Rewards acknowledges rewards already added/);
  assert.equal(tree.type, "Modal"); assert.equal(tree.props.presentationStyle, "overFullScreen");
  t.mock.timers.tick(10_000); assert.deepEqual(done, [], "the full-screen receipt is never dismissed by a timer");
  nodes(tree).find(n => n.props.accessibilityLabel === "Claim Rewards").props.onPress();
  assert.deepEqual(done, [event.id]);
  nodes(tree).find(n => n.props.accessibilityLabel === "Dismiss completion feedback").props.onPress();
  assert.deepEqual(done, [event.id], "dismiss and timeout cannot advance twice");
  cleanupAnimation(); cleanupAccessibility();
  assert.equal(stops, 2, "immediate dismissal and unmount both safely cancel presentation"); assert.equal(removed, 1); assert.equal(values.at(-1), 0);
});

test("normal motion animates confirmed totals and unmount cancels animation work", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = hooks(), animations = [], done = [], sounds = [];
  let update, stops = 0;
  const Card = load("../src/components/CompletionFeedback.tsx", {
    react: h.react,
    "react-native": { ...native, Platform: { ...native.Platform, OS: "web" }, Easing: { inOut: v => v, quad: 0 },
      AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
      Animated: { View: "AnimatedView", Value: class { setValue() {} interpolate(config) { return config; }
        addListener(fn) { update = fn; return "listener"; } removeListener() {} },
        timing: (_, config) => ({ start() { animations.push(config); }, stop() { stops++; } }) },
    },
    "../api/client": { api: { get: async () => ({ data: { achievements: [
      { achievementId: "new", rewards: [{ name: "Forest Ranger Tunic" }] },
      { achievementId: "old", rewards: [{ name: "Old Reward" }] },
    ] } }) } },
    "../api/routes": { apiRoutes: { achievements: "/achievements" } },
    "../feedback/completion": feedback, "../theme/theme": theme, "./CompletionScene": "Scene", "./XPBar": "XPBar",
    "../context/GameFeedbackContext": { useGameFeedback: () => ({ presented: id => sounds.push(id), acknowledge() {} }) },
  });
  const data = response(); data.newAchievements = [{ achievementId: "new", name: "First Steps" }];
  const event = completionEvent(data);
  const render = () => h.render(() => Card({ event, onDone: id => done.push(id) }));
  render(); const cleanupAccessibility = h.effects[0](); const cleanupRewards = h.effects[2](); await tick();
  const unopened = render();
  assert.equal(h.effects[1](), undefined); assert.equal(animations.length, 0, "never spend the XP animation behind an unopened native Modal");
  assert.equal(text(nodes(unopened).find(node => node.props.testID === "victory-xp-count")), "40 / 100 XP");
  unopened.props.onShow(); unopened.props.onShow();
  assert.deepEqual(sounds, [event.id], "native presentation notifications cannot replay sound");
  render(); const cleanupAnimation = h.effects[1]();
  assert.equal(animations.length, 1);
  assert.equal(animations[0].duration, 1500);
  update({ value: 300 / 1500 });
  assert.equal(text(nodes(render()).find(node => node.props.testID === "victory-xp-count")), "40 / 100 XP", "XP waits for the shield reveal");
  update({ value: 0.5 });
  assert.equal(text(nodes(render()).find(node => node.props.testID === "victory-xp-count")),
    `${completionFrame(event, feedback.completionXpProgress(event, .5)).xpIntoLevel} / 100 XP`);
  update({ value: 1 });
  const tree = render();
  assert.match(text(tree), /37 coins total/);
  assert.match(text(tree), /Forest Ranger Tunic.*not automatically owned or equipped/);
  assert.doesNotMatch(text(tree), /Old Reward/);
  tree.props.onRequestClose();
  assert.equal(stops, 1, "dismissal immediately stops the shared shield/XP clock");
  update({ value: 0 });
  assert.match(text(render()), /37 coins total/, "a callback after dismissal cannot reset the receipt");
  cleanupAnimation(); cleanupAccessibility(); cleanupRewards();
  update({ value: 0 });
  assert.match(text(render()), /37 coins total/, "stale native updates after cleanup cannot reset this receipt");
  t.mock.timers.tick(3000);
  assert.deepEqual(done, [event.id], "dismiss/unmount cannot advance more than once");
});

test("Claim Rewards, accessibility escape and native back only acknowledge a committed receipt once", async () => {
  for (const action of ["claim", "escape", "back"]) {
    const h = hooks(), done = [], effects = [];
    const Card = load("../src/components/CompletionFeedback.tsx", {
      react: h.react,
      "react-native": { ...native, Platform: { ...native.Platform, OS: "web" }, Easing: { inOut: value => value, quad: 0 },
        AccessibilityInfo: { isReduceMotionEnabled: async () => true, addEventListener: () => ({ remove() {} }) },
        Animated: { View: "AnimatedView", Value: class { setValue() {} addListener() {} removeListener() {} }, timing: () => ({ start() {}, stop() {} }) } },
      "../api/client": { api: { post: () => assert.fail("acknowledgment cannot credit rewards"), get: () => assert.fail("routine victory needs no read") } },
      "../api/routes": { apiRoutes: {} }, "../feedback/completion": feedback,
      "../context/GameFeedbackContext": { useGameFeedback: () => ({ acknowledge: () => effects.push("ack"), presented: () => effects.push("sound") }) },
    });
    const event = completionEvent(response());
    const render = () => h.render(() => Card({ event, onDone: id => done.push(id) }));
    const tree = render();
    const press = action === "claim" ? nodes(tree).find(node => node.props.accessibilityLabel === "Claim Rewards").props.onPress
      : action === "escape" ? nodes(tree).find(node => node.props.testID === "quest-reward-panel").props.onAccessibilityEscape : tree.props.onRequestClose;
    press(); press();
    tree.props.onShow(); // A late native callback after dismissal must not start feedback.
    assert.deepEqual(done, [event.id]); assert.deepEqual(effects, action === "claim" ? ["ack"] : []);
    assert.equal(nodes(tree).find(node => node.props.accessibilityLabel === "Claim Rewards").props.feedback, "none", "ack success must not double up with generic tap haptics");
  }
});

test("routine feedback dismisses immediately; screen-reader users retain the panel until they dismiss it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const screenReader of [false, true]) {
    const h = hooks(), done = [], animations = [];
    const Card = load("../src/components/CompletionFeedback.tsx", {
      react: h.react,
      "react-native": { ...native, Platform: { ...native.Platform, OS: "web" }, Easing: { inOut: v => v, quad: 0 },
        AccessibilityInfo: { isReduceMotionEnabled: async () => false, isScreenReaderEnabled: async () => screenReader,
          addEventListener: () => ({ remove() {} }) },
        Animated: { View: "AnimatedView", Value: class { setValue() {} interpolate(config) { return config; }
          addListener() { return "listener"; } removeListener() {} },
        timing: (_, config) => ({ start() { animations.push(config); }, stop() {} }) } },
      "../api/client": { api: {} }, "../api/routes": { apiRoutes: {} },
      "../feedback/completion": feedback, "../theme/theme": theme, "./XPBar": "XPBar",
    });
    const event = completionEvent(response());
    const render = () => h.render(() => Card({ event, onDone: id => done.push(id) }));
    render(); const cleanupAccessibility = h.effects[0](); await tick();
    render().props.onShow();
    render(); const cleanupAnimation = h.effects[1]();
    assert.equal(animations[0].duration, 1200, "routine shield/XP motion is shorter than a milestone");
    if (screenReader) { t.mock.timers.tick(10_000); assert.deepEqual(done, [], "reading is never cut short by auto-dismiss"); }
    const close = nodes(render()).find(n => n.props.accessibilityLabel === "Dismiss completion feedback");
    close.props.onPress(); close.props.onPress();
    assert.deepEqual(done, [event.id]);
    t.mock.timers.tick(10_000); assert.deepEqual(done, [event.id]);
    cleanupAnimation(); cleanupAccessibility();
  }
});

test("provider confirms haptics immediately, keeps a mounted live region and coordinates display/dismiss", async () => {
  const h = hooks();
  const haptics = [];
  const engine = new GameFeedback({ getItem: async () => '{"haptics":true}', setItem: async () => {} },
    { prepare: async () => {}, warm: async () => {}, music() {}, stop() {}, stopMusic() {}, stopEffects() {}, effect: async () => {}, haptic: async kind => { haptics.push(kind); } });
  engine.lifecycle("test-user", true); await engine.hydrate();
  const Provider = load("../src/context/CompletionFeedbackContext.tsx", {
    react: { ...h.react, createContext: () => ({ Provider: "Provider" }), useMemo: fn => fn(),
      useReducer: (reducer, initial) => {
        const [state, set] = h.react.useState(initial);
        return [state, action => set(current => reducer(current, action))];
      } },
    "react-native": { ...native, Platform: { OS: "web" } },
    "./GameFeedbackContext": { useGameFeedback: () => engine },
    "../components/CompletionFeedback": "Feedback", "../feedback/completion": feedback,
  }, "CompletionFeedbackProvider");
  const render = () => h.render(() => Provider({ children: "Task screen" }));
  const announce = tree => nodes(tree).find(n => n.props.role === "status");
  const current = tree => nodes(tree).find(n => n.type === "Feedback")?.props;
  const first = render();
  const buildingContext = tree => nodes(tree).find(n => n.props.value?.enqueue)?.props.value;
  assert.equal(text(announce(first)), "");
  assert.equal(announce(first).props["aria-live"], "polite");
  assert.equal(announce(first).props["aria-atomic"], true);
  const celebrate = tree => nodes(tree).find(n => typeof n.props.value === "function").props.value;
  assert.equal(first.props.value, false, "ads are not suppressed while idle");
  celebrate(first)(response("one")); celebrate(first)(response("one")); celebrate(first)(response("two"));
  assert.deepEqual(haptics, ["success", "success"], "both confirmations fire before any visual-queue effect/render; duplicate is silent");
  assert.equal(render().props.value, true, "completion feedback suppresses ads");
  buildingContext(first).enqueue({ id: "upgrade", upgrades: buildings.buildingUpgrades(world(1), world(2)) });
  assert.equal(buildingContext(render()).pending, undefined, "building feedback waits for completion feedback");
  assert.equal(current(render()).event.response.task.taskId, "one");
  assert.match(text(announce(render())), /Task one completed/);
  current(render()).onDone(current(render()).event.id);
  assert.equal(current(render()).event.response.task.taskId, "two");
  current(render()).onDone(current(render()).event.id);
  assert.equal(current(render()), undefined);
  assert.equal(text(announce(render())), "");
  assert.equal(buildingContext(render()).pending.id, "upgrade", "unconsumed event survives until World focuses");
  assert.equal(render().props.value, true, "queued building feedback also suppresses ads");
  buildingContext(render()).finish("upgrade");
  assert.equal(buildingContext(render()).pending, undefined);
  assert.equal(render().props.value, false);
});

function world(workshopLevel, gardenLevel = 1) {
  return { worldPoints: 500, buildings: [["workshop", "Workshop", workshopLevel], ["garden", "Garden", gardenLevel]].map(([buildingId, name, currentLevel]) => ({
    buildingId, name, currentLevel, level: currentLevel, maxLevel: 5, upgradeCost: 100, canUpgrade: true,
    maxed: currentLevel === 5, nextLevel: currentLevel === 5 ? null : currentLevel + 1, canAfford: true, sortOrder: 1, upgradedAt: null,
  })) };
}

test("world diff uses stored building levels, ignores unchanged/decreased/missing tiers and keeps every increase", () => {
  assert.deepEqual(buildings.buildingUpgrades(world(1), world(1)), []);
  assert.deepEqual(buildings.buildingUpgrades(world(3), world(2)), []);
  assert.deepEqual(buildings.buildingUpgrades(null, world(2)), []);
  assert.deepEqual(buildings.buildingUpgrades(world(1), null), []);
  assert.deepEqual(buildings.buildingUpgrades({ buildings: [] }, world(2)), []);
  for (const [from, to] of [[1, 2], [2, 3], [4, 5]]) {
    const changes = buildings.buildingUpgrades(world(from), world(to));
    assert.deepEqual(changes, [{ buildingId: "workshop", buildingName: "Workshop", previousTier: from, newTier: to }]);
    assert.equal(buildings.worldToBaseProgress(world(to)).buildings[0].visualTier, to);
  }
  assert.equal(buildings.buildingUpgrades(world(1, 2), world(2, 3)).length, 2);
  assert.deepEqual(buildings.buildingUpgrades(world(5), world(6)), [], "visual tier remains capped at the existing five images");
  assert.deepEqual(buildings.confirmedBuildingUpgrade({ upgraded: true,
    building: { buildingId: "workshop", name: "Workshop", oldLevel: 2, newLevel: 3 } }), buildings.buildingUpgrades(world(2), world(3)));
});

test("building batches share session dedupe, preserve rapid upgrades, and never replay after consumption or refresh", () => {
  const first = { id: "task-one", upgrades: buildings.buildingUpgrades(world(1, 1), world(2, 2)) };
  let state = completionQueue(EMPTY_COMPLETION_QUEUE, { type: "buildings", batch: first });
  assert.equal(state.buildings[0].upgrades.length, 2);
  assert.equal(completionQueue(state, { type: "buildings", batch: first }), state);
  state = completionQueue(state, { type: "buildings", batch: { ...first, id: "manual-same-upgrade" } });
  assert.equal(state.buildings.length, 1, "same server transition from a different source is not replayed");
  state = completionQueue(state, { type: "buildings", batch: { id: "task-two", upgrades: buildings.buildingUpgrades(world(2), world(3)) } });
  state = completionQueue(state, { type: "finishBuildings", id: first.id });
  assert.equal(state.buildings[0].id, "task-two");
  assert.equal(completionQueue(state, { type: "finishBuildings", id: first.id }), state, "stale timer cannot consume another batch");
  state = completionQueue(state, { type: "finishBuildings", id: "task-two" });
  state = completionQueue(state, { type: "buildings", batch: { ...first, id: "late-response" } });
  assert.deepEqual(state.buildings, []);
  assert.deepEqual(EMPTY_COMPLETION_QUEUE.buildings, [], "refresh/account change starts without any persisted celebration");
});

test("task success uses a confirmed cached world without delaying POST and safely omits unavailable comparisons", async () => {
  const order = [];
  const ui = await tasksScreen(async () => { order.push("post"); return response(); }, {
    initialWorld: world(1, 2), readWorld: async () => { order.push("world"); return world(2, 3); },
  });
  ui.button("one").props.onPress(); await tick();
  assert.deepEqual(order, ["post", "world"]);
  assert.deepEqual(ui.buildingEvents[0], { id: completionEvent(response()).id, upgrades: buildings.buildingUpgrades(world(1, 2), world(2, 3)) });
  const offline = await tasksScreen(async () => response(), { initialWorld: world(1), readWorld: async () => { throw new Error("offline world"); } });
  offline.button("one").props.onPress(); await tick();
  assert.equal(offline.events.length, 1, "world read failure cannot undo earned task rewards");
  assert.deepEqual(offline.buildingEvents, []);
  const noChange = await tasksScreen(async () => response("one", 90, 1000));
  noChange.button("one").props.onPress(); await tick();
  assert.deepEqual(noChange.buildingEvents[0].upgrades, [], "even a multiple-level player increase cannot invent a building upgrade");
});

function buildingUI(h, { reduced = false, announced = [], animations = [], values = [] } = {}, exportName = "default") {
  return load("../src/components/BuildingUpgradeFeedback.tsx", {
    react: h.react,
    "./ui/Primitives": { UiPressable: "Pressable" },
    "react-native": { ...native, Image: "Image", Platform: { OS: "ios" }, Easing: { inOut: v => v, quad: 0 },
      AccessibilityInfo: { isReduceMotionEnabled: async () => reduced, addEventListener: () => ({ remove() {} }), announceForAccessibility: value => announced.push(value) },
      Animated: { View: "AnimatedView", Image: "AnimatedImage", Value: class {
        setValue(value) { values.push(value); }
        interpolate(config) { return config; }
      }, timing: (_, config) => ({ start() { animations.push(config); }, stop() {} }) },
    },
    "../base/buildingAssetRegistry": { getBuildingImageSource: (name, tier) => `${name}/tier-${tier}.png` },
    "../base/buildingProgress": buildings, "../theme/theme": theme,
  }, exportName);
}

test("building reveal uses actual old/new tiers; reduced motion and final render have no animated transforms", () => {
  const h = hooks();
  const Art = buildingUI(h, {}, "BuildingTierArtwork");
  const upgrade = buildings.buildingUpgrades(world(4), world(5))[0];
  const motion = { reducedMotion: false, progress: { interpolate: config => config } };
  const render = (change, reducedMotion = false) => Art({ type: "Workshop", tier: 5, upgrade: change, motion: { ...motion, reducedMotion } });
  const images = nodes(render(upgrade)).filter(n => n.type === "AnimatedImage");
  assert.deepEqual(images.map(n => n.props.source), ["Workshop/tier-4.png", "Workshop/tier-5.png"]);
  assert.equal(images[0].props.style.at(-1).opacity.outputRange.at(-1), 0);
  assert.equal(images[1].props.style.at(-1).opacity.outputRange.at(-1), 1);
  for (const tree of [render(undefined), render(upgrade, true)]) {
    assert.equal(tree.type, "Image");
    assert.equal(tree.props.source, "Workshop/tier-5.png");
    assert.equal(tree.props.resizeMode, "contain");
    assert.deepEqual(tree.props.style, { width: "100%", height: "100%" });
  }
});

test("world presentation announces all upgrades, lasts 2.8s, and cancels timers when World blurs", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batch = { id: "batch", upgrades: buildings.buildingUpgrades(world(1, 2), world(2, 3)) };
  for (const reduced of [true, false]) {
    const h = hooks(), announced = [], animations = [], done = [], values = [];
    const usePresentation = buildingUI(h, { reduced, announced, animations, values }, "useBuildingUpgradePresentation");
    const onDone = id => done.push(id);
    const render = active => h.render(() => usePresentation(active, onDone));
    render(undefined); const cleanupA11y = h.effects[0](); await tick();
    render(undefined); assert.equal(h.effects[1](), undefined, "off-world queue cannot animate/consume");
    render(batch); const cleanup = h.effects[1]();
    assert.equal(animations.length, reduced ? 0 : 1);
    assert.deepEqual(announced, ["Workshop reached Tier 2. Garden reached Tier 3"]);
    assert.equal(values.at(-1), reduced ? 1 : 0);
    t.mock.timers.tick(2799); assert.deepEqual(done, []);
    t.mock.timers.tick(1); assert.deepEqual(done, [batch.id]);
    cleanup();
    render(batch); const blur = h.effects[1](); blur();
    t.mock.timers.tick(3000); assert.deepEqual(done, [batch.id], "blur must not consume a queued batch");
    cleanupA11y();
  }
});
