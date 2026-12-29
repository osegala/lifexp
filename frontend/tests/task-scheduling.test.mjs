import { noticeJsxRuntime, noticeImport } from "./notice-test-support.mjs";
import * as dateFormat from "../src/utils/dateFormat.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import { spawnSync } from "node:child_process";
import * as calendar from "../src/tasks/calendar.ts";
import * as scheduling from "../src/tasks/scheduling.ts";
import * as theme from "../src/theme/theme.ts";
import { apiError } from "../src/api/errors.ts";
import { memoryCache, tasks as cacheTasks } from "./cache-test-support.mjs";
import { SupersededCacheRead } from "../src/cache/PlayerCache.ts";
import * as reminders from "../src/notifications/model.ts";

const require = createRequire(import.meta.url);
function load(path, imports) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  new Function("exports", "require", code)(exports, id => {
    if (id === "react/jsx-runtime") return noticeJsxRuntime;
    const notice = noticeImport(id, imports); if (notice !== undefined) return notice;
    if (id === "./ui/FantasyMaterial") return "FantasyMaterial";
    if (id === "../utils/dateFormat") return dateFormat;
    if (id === "./ScheduleInput") return "Input";
    if (!(id in imports)) throw new Error(`Unmocked import: ${id}`);
    return imports[id];
  });
  return exports.default ?? exports;
}
function hooks() {
  let cursor = 0;
  const state = [];
  const react = { useState: initial => {
    const key = cursor++;
    if (!(key in state)) state[key] = typeof initial === "function" ? initial() : initial;
    return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
  }, useRef: initial => react.useState({ current: initial })[0], useCallback: fn => fn };
  return { react, render: fn => { cursor = 0; return fn(); } };
}
const native = { Keyboard: { dismiss() {} }, Platform: { select: options => options.default }, ...Object.fromEntries(["ActivityIndicator", "Pressable", "ScrollView", "Text", "View"].map(name => [name, name])),
  StyleSheet: { create: value => value }, Alert: { alert() {} } };
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
const text = tree => typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree) ? tree.map(text).join("") : tree?.props ? text(tree.props.children) : "";
const button = (tree, label) => nodes(tree).find(node => ((node.type === "Pressable" || node.type === "LifeButton") && (node.props.accessibilityLabel === label || text(node) === label)) || (node.type === "FilterChip" && node.props.label === label.replace(/ tasks$/, "")));
const field = (tree, label) => nodes(tree).find(node => node.type === "Input" && node.props.accessibilityLabel.startsWith(label));
const tick = () => new Promise(setImmediate);
const time = { date: "2026-10-05", weekday: "MON", timeZone: "America/New_York" };
const task = (id, extra = {}) => ({ taskId: id, title: id, description: null, repeatType: "NONE", repeatDays: [], taskSize: "NORMAL",
  active: true, archived: false, completed: false, isScheduledToday: true, isDueToday: true, completedToday: false,
  xpReward: 35, coinReward: 4, currentStreak: 0, bestStreak: 0, ...extra });

function editor({ initial, save = async () => {}, tone = "parchment", endDates = true, dailyChecks = false, modal = false,
  reminder = { choice: "NONE", clock: "", save: async () => {}, reset() {} } } = {}) {
  const h = hooks(), submissions = [], ids = [], requestIds = []; let closes = 0;
  const presentation = { visible: true, onClose() { closes++; presentation.visible = false; } };
  const Editor = load("../src/components/TaskEditor.tsx", { react: h.react, "react-native": native, "../api/client": { apiError },
    "../notifications/model": reminders, "../notifications/useTaskReminder": { useTaskReminder: () => reminder },
    "../theme/theme": theme, "../tasks/scheduling": scheduling, "./LifeInput": "Input", "./ui/Primitives": { UiPressable: "Pressable" } });
  const render = () => h.render(() => Editor({ task: initial, time, capabilities: { recurringEndDates: endDates, multipleDailyOccurrences: dailyChecks }, tone, disabled: false, creationModal: modal ? presentation : undefined, onSave: async (value, id, requestId) => { submissions.push(value); ids.push(id); requestIds.push(requestId); return await save(value, id); } }));
  if (!initial) button(render(), "Schedule options").props.onPress();
  return { render, submissions, ids, requestIds, presentation, closes: () => closes, press: label => button(render(), label).props.onPress(),
    input: (label, value) => field(render(), label).props.onChangeText(value) };
}

test("creation modal retains a canceled draft, validates inline and closes only after confirmed creation", async () => {
  const ui = editor({ modal: true, endDates: false, save: async () => "confirmed-quest" });
  ui.press("Add task"); await tick();
  assert.match(text(ui.render()), /Enter a task title/); assert.equal(ui.submissions.length, 0); assert.equal(ui.closes(), 0);
  ui.input("Task title", "Read a chapter"); ui.input("Description", "Keep this draft"); ui.press("Repeat: Daily");
  ui.render().props.onClose(); assert.equal(ui.presentation.visible, false); assert.equal(ui.submissions.length, 0);
  ui.presentation.visible = true;
  assert.equal(field(ui.render(), "Task title").props.value, "Read a chapter");
  assert.equal(field(ui.render(), "Description").props.value, "Keep this draft");
  assert.equal(field(ui.render(), "Recurrence end date").props.editable, false);
  assert.equal(button(ui.render(), "Repeat: Daily").props.accessibilityState.selected, true);
  ui.press("Add task"); await tick();
  assert.equal(ui.closes(), 2); assert.equal(ui.presentation.visible, false);
  assert.equal(ui.submissions.length, 1); assert.equal(ui.submissions[0].repeatType, "DAILY");
  assert.equal(Object.hasOwn(ui.submissions[0], "endDate"), false);
  ui.presentation.visible = true; assert.equal(field(ui.render(), "Task title").props.value, "");
});

test("pending modal saves block close and duplicate submissions even before the UI rerenders", async () => {
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  const ui = editor({ modal: true, save: () => pending }); ui.input("Task title", "A real quest");
  const close = ui.render().props.onClose, submit = button(ui.render(), "Add task").props.onPress;
  submit(); submit(); close();
  assert.equal(ui.submissions.length, 1); assert.equal(ui.closes(), 0); assert.equal(ui.render().props.busy, true);
  assert.equal(field(ui.render(), "Task title").props.editable, false);
  finish("created-once"); await tick();
  assert.equal(ui.closes(), 1); assert.equal(ui.presentation.visible, false); assert.equal(ui.render().props.busy, false);
});

test("failed and unconfirmed modal saves keep entered data and never close automatically", async () => {
  for (const save of [async () => { throw new Error("offline"); }, async () => undefined]) {
    const ui = editor({ modal: true, save }); ui.input("Task title", "My draft");
    ui.press("Add task"); await tick();
    assert.equal(ui.closes(), 0); assert.equal(ui.presentation.visible, true);
    assert.equal(field(ui.render(), "Task title").props.value, "My draft");
    assert.match(text(ui.render()), /still here|offline/); assert.equal(ui.render().props.busy, false);
  }
});

test("closing after reminder failure retains the confirmed task ID for a safe modal retry", async () => {
  let failed = true, created = 0;
  const ui = editor({ modal: true, save: async (_input, id) => { if (!id) created++; return id || "one-quest"; },
    reminder: { choice: "NONE", clock: "", reset() {}, save: async () => { if (failed) throw new Error("reminder offline"); } } });
  ui.input("Task title", "Keep the receipt"); ui.press("Add task"); await tick();
  assert.equal(ui.presentation.visible, true); assert.match(text(ui.render()), /task was saved/);
  ui.render().props.onClose(); ui.presentation.visible = true;
  failed = false; ui.press("Add task"); await tick();
  assert.deepEqual(ui.ids, [undefined, "one-quest"]); assert.equal(created, 1); assert.equal(ui.presentation.visible, false);
});

test("native quest modal uses safe keyboard scrolling, retained-draft dismissal and Reduced Motion", async () => {
  const h = hooks(), effects = []; let preference, removed = false, closed = 0, busy = false;
  h.react.useEffect = fn => effects.push(fn);
  const Modal = load("../src/components/TaskCreateModal.tsx", {
    react: h.react, "react-native": { ...native, Platform: { OS: "ios" }, Modal: "Modal", KeyboardAvoidingView: "KeyboardFrame",
      AccessibilityInfo: { isReduceMotionEnabled: async () => true, addEventListener(_name, fn) { preference = fn; return { remove() { removed = true; } }; } } },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 59, bottom: 34 }) }, "../theme/theme": theme,
    "./ui/Primitives": { UiText: "Text", SurfaceCard: "Card" },
  });
  const render = () => h.render(() => Modal({ visible: true, busy, onClose() { closed++; }, children: "same form" }));
  let tree = render(); const cleanup = effects[0](); await tick();
  assert.equal(tree.props.animationType, "none"); assert.equal(tree.props.allowSwipeDismissal, false);
  assert.equal(nodes(tree).find(n => n.props.testID === "quest-create-backdrop").props.onPress, undefined, "outside taps cannot discard data");
  const scroll = nodes(tree).find(n => n.props.testID === "quest-create-scroll").props;
  assert.equal(scroll.keyboardShouldPersistTaps, "handled"); assert.equal(scroll.showsVerticalScrollIndicator, false);
  assert.equal(nodes(tree).find(n => n.type === "KeyboardFrame").props.behavior, "padding");
  const card = nodes(tree).find(n => n.type === "Card"); assert.equal(card.props.accessibilityViewIsModal, true);
  busy = true; tree = render(); tree.props.onRequestClose(); assert.equal(closed, 0);
  busy = false; tree = render(); tree.props.onRequestClose(); assert.equal(closed, 1);
  preference(false); assert.equal(render().props.animationType, "fade");
  preference(true); assert.equal(render().props.animationType, "none"); cleanup(); assert.equal(removed, true);
});

test("editor offers all five repeat options with accessible selection and full weekday labels", () => {
  const ui = editor();
  for (const label of ["Never", "Daily", "Weekly", "Monthly", "Custom weekdays"]) {
    const choice = button(ui.render(), `Repeat: ${label}`);
    assert.equal(choice.props.accessibilityRole, "button");
    assert.equal(choice.props.accessibilityState.selected, label === "Never");
  }
  ui.press("Repeat: Custom weekdays");
  for (const day of scheduling.DAY_NAMES) assert.equal(button(ui.render(), day).props.accessibilityRole, "checkbox");
  ui.press("Monday"); ui.press("Wednesday"); ui.press("Friday"); ui.press("Wednesday");
  assert.equal(button(ui.render(), "Wednesday").props.accessibilityState.checked, false);
  assert.equal(button(ui.render(), "Friday").props.accessibilityState.checked, true);
  assert.equal(button(ui.render(), "Wednesday").props["aria-checked"], false);
  assert.equal(button(ui.render(), "Friday").props["aria-checked"], true);
});

test("creation sends existing DAILY/WEEKLY rules, monthly anchor and optional wall time without rewards or device timezone", async () => {
  for (const [choice, repeatType] of [["Never", "NONE"], ["Daily", "DAILY"], ["Weekly", "WEEKLY"], ["Monthly", "MONTHLY"], ["Custom weekdays", "WEEKLY"]]) {
    const ui = editor();
    ui.input("Task title", " Read "); ui.press(`Repeat: ${choice}`);
    if (choice === "Custom weekdays") { ui.press("Monday"); ui.press("Wednesday"); ui.press("Friday"); }
    ui.input("Due time", "09:30");
    ui.press("Add task"); await tick();
    assert.equal(ui.submissions.length, 1);
    const saved = ui.submissions[0];
    assert.equal(saved.repeatType, repeatType); assert.equal(saved.title, "Read"); assert.equal(saved.dueTime, "09:30");
    assert.deepEqual(saved.repeatDays, choice === "Custom weekdays" ? ["MON", "WED", "FRI"] : choice === "Weekly" ? ["MON"] : []);
    assert.equal(saved.startDate, choice === "Monthly" ? time.date : null);
    assert.equal(saved.taskSize, "NORMAL"); assert.equal(saved.timeZone, undefined); assert.equal(saved.xpReward, undefined);
    assert.equal(field(ui.render(), "Task title").props.value, "");
  }
});

test("edit initializes saved fields, weekly chooses one day, and recurrence removal clears weekdays", async () => {
  const ui = editor({ initial: task("Read", { repeatType: "WEEKLY", repeatDays: ["MON", "WED"], startDate: "2026-10-05", dueTime: "12:30" }) });
  assert.equal(button(ui.render(), "Repeat: Custom weekdays").props.accessibilityState.selected, true);
  assert.equal(field(ui.render(), "Due time").props.value, "12:30");
  ui.press("Repeat: Weekly"); ui.press("Friday");
  assert.equal(button(ui.render(), "Monday").props.accessibilityState.checked, false);
  ui.press("Repeat: Never"); ui.press("Save changes"); await tick();
  assert.equal(ui.submissions[0].repeatType, "NONE"); assert.deepEqual(ui.submissions[0].repeatDays, []);
});

test("invalid calendar dates/times/weekdays never submit and failed saves retain the complete draft", async () => {
  const ui = editor({ save: async () => { throw new Error("offline"); } });
  ui.input("Task title", "Draft"); ui.input("Due date", "2026-02-30"); ui.press("Add task"); await tick();
  assert.equal(ui.submissions.length, 0); assert.match(text(ui.render()), /valid date/);
  ui.input("Due date", "2026-02-28"); ui.input("Due time", "24:00"); ui.press("Add task"); await tick();
  assert.equal(ui.submissions.length, 0); assert.match(text(ui.render()), /valid time/);
  ui.input("Due time", "08:00"); ui.press("Repeat: Custom weekdays"); ui.press("Add task"); await tick();
  assert.equal(ui.submissions.length, 0); assert.match(text(ui.render()), /at least one weekday/);
  ui.press("Monday"); ui.press("Add task"); await tick();
  assert.equal(ui.submissions.length, 1); assert.equal(field(ui.render(), "Task title").props.value, "Draft");
  assert.equal(field(ui.render(), "Start date").props.value, "2026-02-28");
  assert.equal(field(ui.render(), "Due time").props.value, "08:00");
  assert.ok(nodes(ui.render()).some(node => node.props.accessibilityRole === "alert"));
});

test("same-tick save taps are guarded and editor adds no animation or reduced-motion override", async () => {
  let finish;
  const ui = editor({ save: () => new Promise(resolve => { finish = resolve; }) });
  ui.input("Task title", "Read");
  const press = button(ui.render(), "Add task").props.onPress;
  press(); press();
  assert.equal(ui.submissions.length, 1); assert.equal(button(ui.render(), "Saving…").props.disabled, true);
  finish(); await tick();
  assert.doesNotMatch(readFileSync(new URL("../src/components/TaskEditor.tsx", import.meta.url), "utf8"), /Animated|setInterval|setTimeout|AccessibilityInfo/);
});

test("labels and Today/Upcoming use server availability, date and chronological wall times", () => {
  assert.equal(scheduling.recurrenceLabel(task("one")), "Does not repeat");
  assert.equal(scheduling.recurrenceLabel(task("one", { repeatType: "DAILY" })), "Daily");
  assert.equal(scheduling.recurrenceLabel(task("one", { repeatType: "WEEKLY", repeatDays: ["MON"] })), "Every Monday");
  assert.equal(scheduling.recurrenceLabel(task("one", { repeatType: "WEEKLY", repeatDays: ["FRI", "MON", "WED"] })), "Mon, Wed, Fri");
  assert.equal(scheduling.recurrenceLabel(task("one", { repeatType: "MONTHLY", startDate: "2026-01-31" })), "Monthly · day 31");
  const tasks = [task("today"), task("inactive", { active: false }), task("archived", { archived: true }),
    task("late", { isDueToday: false, isScheduledToday: false, nextScheduledDate: "2026-10-06", dueTime: "16:00" }),
    task("soon", { isDueToday: false, isScheduledToday: false, nextScheduledDate: "2026-10-06", dueTime: "09:00" }),
    task("future", { isDueToday: false, isScheduledToday: false, nextScheduledDate: "2026-10-31" }),
    task("done", { repeatType: "DAILY", isDueToday: false, completedToday: true, nextScheduledDate: "2026-10-07" })];
  assert.deepEqual(scheduling.tasksForView(tasks, "Today", time.date).map(task => task.taskId), ["today"]);
  assert.deepEqual(scheduling.tasksForView(tasks, "Today", time.date, true).map(task => task.taskId), ["today", "done"],
    "Tasks retains completed occurrences after unfinished tasks; Home's default stays pending-only");
  assert.deepEqual(scheduling.tasksForView(tasks, "Upcoming", time.date).map(task => task.taskId), ["soon", "late", "done", "future"]);
  assert.equal(scheduling.tasksForView(tasks, "All", time.date).length, 6);
});

test("occurrence completion follows server-local dates across weekly rules, midnight and DST", () => {
  for (const [serverDate, nextDate] of [["2026-10-05", "2026-10-06"], ["2026-10-05", "2026-10-12"],
    ["2026-11-01", "2026-11-02"], ["2026-12-31", "2027-01-01"]]) {
    for (const repeatType of ["DAILY", "WEEKLY", "MONTHLY"]) {
      const row = task("Recurring", { repeatType, completedToday: true, lastCompletedDate: serverDate });
      assert.equal(scheduling.occurrenceCompleted(row, serverDate, serverDate), true);
      assert.equal(scheduling.occurrenceCompleted(row, nextDate, serverDate), false);
      assert.equal(scheduling.occurrenceCompleted({ ...row, lastCompletedDate: nextDate }, nextDate, serverDate), false,
        "future/corrupt completion dates cannot authorize a future row");
      assert.equal(scheduling.occurrenceCompleted(row, serverDate, nextDate), true, "an actual past occurrence keeps its own marker");
    }
  }
  const row = task("Boundary", { repeatType: "DAILY", completedToday: true });
  // One instant can be Jan 1 in Tokyo and Dec 31 in New York. Use the supplied
  // server calendar snapshot, never the test runner's/device's current date.
  assert.equal(scheduling.occurrenceCompleted(row, "2027-01-01", "2026-12-31"), false);
  assert.equal(scheduling.occurrenceCompleted(row, "2027-01-01", "2027-01-01"), true);
  assert.equal(scheduling.occurrenceCompleted(row, undefined, "2027-01-01"), false);
});

async function screen({ get, post = async () => ({}), patch = async () => ({}), remove = async () => ({}), calendarData, occurrenceComplete }) {
  const h = hooks(), calls = [], events = [];
  let focus, resume;
  const taskApi = { post: async (route, input) => { calls.push(["POST", route, input]); return { data: await post(route, input) }; },
    patch: async (route, input) => { calls.push(["PATCH", route, input]); return { data: await patch(route, input) }; } };
  const saving = load("../src/tasks/saveTask.ts", { "../api/client": { api: taskApi },
    "./scheduling": scheduling,
    "../api/routes": { apiRoutes: { tasks: "tasks", task: id => `tasks/${id}` } } });
  const Content = load("../src/components/TasksContent.tsx", {
    react: h.react, "react-native": native, "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "../theme/theme": theme, "../tasks/calendar": calendar, "./TaskCalendar": "TaskCalendar", "../tasks/scheduling": scheduling, "./LifeButton": "LifeButton",
    "./ui/Indicators": { BadgePill: "Badge" },
    "./ui/Primitives": { UiPressable: "Pressable", UiText: "Text", ScreenShell: "ScrollView", SurfaceCard: "Card",
      FilterChip: "FilterChip", SectionHeader: "SectionHeader", EmptyState: "EmptyState" },
  });
  const Screen = load("../app/(tabs)/tasks.tsx", {
    "../../src/components/TasksContent": "TasksContent",
    "../../src/cache/playerData": { playerCache: memoryCache().cache }, "../../src/cache/PlayerCache": { SupersededCacheRead },
    "../../src/tasks/saveTask": saving,
    "../../src/tasks/calendar": calendar,
    "../../src/tasks/occurrences": { completeOccurrence: async (account, occurrence) => { calls.push(["OCCURRENCE", account, occurrence]); if (!occurrenceComplete) throw new Error("Unexpected occurrence action in legacy fixture"); return occurrenceComplete(occurrence); } },
    "../../src/tasks/useTaskCalendar": { useTaskCalendar: () => ({ data: calendarData ?? null, loading: false, error: "", unavailable: !calendarData, invalidate() {}, refresh: async () => {} }) },
    react: h.react, "react-native": { ...native, AppState: { currentState: "active", addEventListener: (_, listener) => { resume = listener; return { remove() {} }; } } },
    "expo-router": { useFocusEffect: fn => { focus = fn; } }, "@expo/vector-icons/MaterialCommunityIcons": "Icon",
    "../../src/api/client": { apiError, api: { get: async route => { const data = await get(route); return { data: route === "tasks"
        ? { ...data, summary: { ...cacheTasks.summary, ...data.summary } } : data }; },
      post: async (route, input) => { calls.push(["POST", route, input]); return { data: await post(route, input) }; },
      patch: async (route, input) => { calls.push(["PATCH", route, input]); return { data: await patch(route, input) }; },
      delete: async route => { calls.push(["DELETE", route]); return { data: await remove(route) }; } } },
    "../../src/api/routes": { apiRoutes: { tasks: "tasks", world: "world", task: id => `tasks/${id}`, completeTask: id => `tasks/${id}/complete` } },
    "../../src/components/LifeCard": "Card", "../../src/components/TaskEditor": "Editor", "../../src/tasks/scheduling": scheduling,
    "../../src/context/AuthContext": { useAuth: () => ({ user: { id: "test-user" }, refreshUser: async () => {}, triggerDashboardRefresh() {} }) },
    "../../src/context/CompletionFeedbackContext": { useCompletionFeedback: () => value => events.push(value), useBuildingFeedback: () => ({ enqueue() {} }) },
    "../../src/base/buildingProgress": { buildingUpgrades: () => [] }, "../../src/feedback/completion": { completionEvent: () => ({ id: "event" }) },
    "../../src/theme/theme": theme,
  });
  const render = () => h.render(() => Content({ ...Screen().props, ...(!calendarData ? { calendar: undefined } : {}) }));
  render(); const cleanup = focus(); await tick();
  return { render, calls, events, cleanup, resume: () => resume("active"), press: label => button(render(), label).props.onPress(),
    editor: () => nodes(render()).find(node => node.type === "Editor" && !!node.props.task)?.props,
    create: () => nodes(render().props.overlay).find(node => node.type === "Editor" && !node.props.task)?.props };
}

test("Tasks creates/edits through existing routes, renders due time, and refreshes server dates on poll/resume", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let serverDate = time.date, fail = false;
  const row = task("Read", { repeatType: "DAILY", startDate: time.date, dueTime: "09:30", nextScheduledDate: "2026-10-06" });
  const ui = await screen({ get: async () => { if (fail) throw new Error("offline"); return { time: { ...time, date: serverDate }, summary: {}, tasks: [row] }; } });
  t.after(ui.cleanup);
  assert.match(text(ui.render()), /Daily · 9:30 AM/);
  assert.match(text(ui.render()), /Monday, Oct 5/);
  const input = { title: "Created", description: null, repeatType: "WEEKLY", repeatDays: ["MON", "WED"], startDate: time.date, dueTime: "08:00", taskSize: "NORMAL" };
  await ui.create().onSave(input);
  assert.deepEqual(ui.calls[0], ["POST", "tasks", { ...input, active: true }]);
  ui.press("Show details for Read"); ui.press("Edit Read"); await ui.editor().onSave({ ...input, repeatType: "NONE", repeatDays: [] });
  ui.editor().onCancel(); // Editor closes only after its reminder save also succeeds.
  assert.equal(ui.calls[1][0], "PATCH"); assert.equal(ui.calls[1][1], "tasks/Read"); assert.equal(ui.editor(), undefined);
  ui.press("Upcoming tasks"); assert.match(text(ui.render()), /Next: Oct 6/);
  assert.equal(button(ui.render(), "Complete Read").props.disabled, true);
  serverDate = "2026-10-06"; t.mock.timers.tick(60_000); await tick();
  assert.match(text(ui.render()), /Tuesday, Oct 6/); assert.equal(nodes(ui.render()).find(node => node.type === "EmptyState").props.title, "No upcoming tasks.");
  ui.press("Today tasks"); fail = true; ui.resume(); await tick();
  assert.match(text(ui.render()), /Daily · 9:30 AM/, "failed refresh keeps last known tasks");
  assert.ok(nodes(ui.render()).some(node => node.props.accessibilityRole === "alert"));
  assert.equal(ui.events.length, 0, "saving/refreshing never grants completion feedback");
});

test("real task action shows next recurring occurrence only after confirmed completion; repeat/failed requests never celebrate", async t => {
  let row = task("Daily", { repeatType: "DAILY", nextScheduledDate: time.date });
  let writes = 0;
  const ui = await screen({ get: async route => route === "world" ? { buildings: [] } : { time, summary: {}, tasks: [row] },
    post: async () => {
      if (++writes > 1) throw new Error("duplicate");
      row = { ...row, completedToday: true, isDueToday: false, nextScheduledDate: "2026-10-06" };
      return { task: row, time, rewards: { xp: 35, coins: 4 } };
    } });
  t.after(ui.cleanup);
  const complete = button(ui.render(), "Complete Daily").props.onPress;
  complete(); complete(); await tick();
  assert.equal(writes, 1); assert.equal(ui.events.length, 1);
  assert.equal(button(ui.render(), "Complete Daily").props.disabled, true);
  assert.equal(button(ui.render(), "Complete Daily").props.accessibilityHint, "Already completed");
  ui.press("Upcoming tasks"); assert.match(text(ui.render()), /Daily/);
  assert.match(text(ui.render()), /Next: Oct 6/);
  assert.equal(button(ui.render(), "Complete Daily").props.disabled, true);
  assert.equal(ui.events.length, 1);
  assert.equal(nodes(ui.render()).some(n => n.type === "Badge" && n.props.label === "Completed today"), false);
});

test("daily and weekly Upcoming rows stay unchecked while today's occurrence remains checked in All", async t => {
  for (const [repeatType, nextScheduledDate] of [["DAILY", "2026-10-06"], ["WEEKLY", "2026-10-12"]]) {
    const row = task("Recurring", { repeatType, repeatDays: repeatType === "WEEKLY" ? ["MON"] : [],
      completedToday: true, lastCompletedDate: time.date, isDueToday: false, nextScheduledDate });
    const ui = await screen({ get: async () => ({ time, summary: {}, tasks: [row] }) }); t.after(ui.cleanup);
    assert.ok(nodes(ui.render()).find(n => n.type === "Badge" && n.props.label === "Completed today"), "Today retains its own completed occurrence");
    ui.press("All tasks");
    assert.ok(nodes(ui.render()).find(n => n.type === "Badge" && n.props.label === "Completed today"));
    assert.equal(button(ui.render(), "Complete Recurring").props.accessibilityHint, "Already completed");
    ui.press("Upcoming tasks");
    assert.equal(nodes(ui.render()).some(n => n.type === "Badge" && n.props.label.startsWith("Completed")), false);
    assert.equal(button(ui.render(), "Complete Recurring").props.disabled, true);
    assert.equal(button(ui.render(), "Complete Recurring").props.accessibilityHint, "Available on its scheduled day");
    assert.equal(ui.calls.length, 0); assert.equal(ui.events.length, 0);
  }
});

test("parchment editor retains every input and validation while legacy/onboarding styling stays opt-in", async () => {
  const ui = editor(), legacy = editor({ tone: "legacy" });
  assert.equal(field(ui.render(), "Task title").props.style.backgroundColor, theme.uiTheme.colors.elevated);
  assert.equal(field(legacy.render(), "Task title").props.style, undefined);
  assert.equal(field(ui.render(), "Description").props.maxLength, 2000);
  for (const option of scheduling.TASK_SIZE_OPTIONS) assert.ok(button(ui.render(), `${option.label}, ${option.xp} XP`));
  assert.equal(button(ui.render(), "Schedule options").props.accessibilityState.expanded, true);
  ui.input("Task title", "Month-end review"); ui.press("Repeat: Monthly");
  ui.input("Start date", "2028-01-31"); ui.input("Due time", "23:59");
  ui.press("Add task"); await tick();
  assert.equal(ui.submissions[0].startDate, "2028-01-31");
  assert.equal(ui.submissions[0].dueTime, "23:59");
  assert.equal(ui.submissions[0].repeatType, "MONTHLY");
});

test("Tasks presentation retains canonical flat order, all three views, metadata and labeled actions", async t => {
  const rows = [task("Later", { dueTime: "20:00" }), task("Beta", { dueTime: "09:00" }), task("Alpha", { dueTime: "09:00" }),
    task("Future", { isDueToday: false, nextScheduledDate: "2026-10-06" }), task("Inactive", { active: false, isDueToday: false }),
    task("Archived", { archived: true })];
  const ui = await screen({ get: async () => ({ time, summary: { dueToday: 3, completedToday: 0 }, tasks: rows }) }); t.after(ui.cleanup);
  const completions = () => nodes(ui.render()).filter(n => n.props.accessibilityLabel?.startsWith("Complete ")).map(n => n.props.accessibilityLabel);
  assert.deepEqual(completions(), ["Complete Alpha", "Complete Beta", "Complete Later"]);
  assert.deepEqual(nodes(ui.render()).filter(n => n.type === "FilterChip").map(n => n.props.label), ["Today", "Upcoming", "All"]);
  assert.match(text(ui.render()), /Normal · \+35 XP · \+4 coins/);
  assert.equal(button(ui.render(), "Edit Alpha"), undefined, "compact rows disclose secondary actions");
  ui.press("Show details for Alpha");
  for (const action of ["Complete Alpha", "Edit Alpha", "Archive Alpha"]) {
    assert.equal(button(ui.render(), action).props.accessibilityRole, "button");
    assert.equal(button(ui.render(), action).props.accessibilityState.disabled, false);
  }
  ui.press("Upcoming tasks"); assert.deepEqual(completions(), ["Complete Future"]);
  ui.press("All tasks"); assert.equal(completions().length, 5);
  assert.equal(button(ui.render(), "Complete Inactive").props.disabled, true);
  const source = readFileSync(new URL("../src/components/TasksContent.tsx", import.meta.url), "utf8");
  assert.match(source, /tasksForView\(props.data\?\.tasks/);
  assert.doesNotMatch(source, /api\.|new Date|\.sort\(|\.filter\(|FlatList|SectionList/);
  assert.match(source, /<ScreenShell keyboardShouldPersistTaps="handled"/);
});

test("task reward previews display server coins across old/new bases and bonuses without client multiplication", async t => {
  for (const coins of [1, 2, 4, 5, 7, 12, 14]) {
    const ui = await screen({ get: async () => ({ time, summary: {}, tasks: [task("Server quest", { coinReward: coins })] }) });
    t.after(ui.cleanup);
    assert.ok(text(ui.render()).includes(`Normal · +35 XP · +${coins} coin${coins === 1 ? "" : "s"}`));
    assert.equal(ui.calls.length, 0, "displaying a preview cannot submit a reward request");
  }
});

test("quest creation is an overlay with a stable editor identity and no task-list layout insertions", async t => {
  const ui = await screen({ get: async () => ({ time, summary: {}, tasks: [] }) }); t.after(ui.cleanup);
  const created = ui.create();
  const main = () => nodes(ui.render()).filter(n => n.type === "Editor");
  assert.equal(main().length, 0); assert.equal(created.creationModal.visible, false);
  ui.press("New Quest"); assert.equal(ui.create().creationModal.visible, true);
  ui.create().creationModal.onClose(); assert.equal(ui.create().creationModal.visible, false);
  ui.press("Upcoming tasks"); ui.press("New Quest");
  assert.equal(ui.create().time, created.time); assert.equal(ui.create().onSave.name, created.onSave.name);
  assert.equal(ui.create().tone, "parchment");
  assert.equal(ui.calls.length, 0); assert.equal(ui.events.length, 0);
  assert.equal(main().length, 0, "editor never enters the scrolling page flow");
});

test("archive uses the existing delete route; failed archive keeps the row and never produces a reward", async t => {
  let rows = [task("Read")], fail = true;
  const ui = await screen({ get: async () => ({ time, summary: {}, tasks: rows }), remove: async route => {
    if (fail) throw new Error("offline");
    assert.equal(route, "tasks/Read"); rows = [];
  } }); t.after(ui.cleanup);
  ui.press("Show details for Read"); ui.press("Archive Read"); await tick(); assert.ok(button(ui.render(), "Edit Read"));
  fail = false; ui.press("Archive Read"); await tick();
  assert.equal(button(ui.render(), "Edit Read"), undefined);
  assert.deepEqual(ui.calls, [["DELETE", "tasks/Read"], ["DELETE", "tasks/Read"]]);
  assert.equal(ui.events.length, 0);
});

test("failed edit retains editor; cancel and filter changes close it without mutations", async t => {
  const ui = await screen({ get: async () => ({ time, summary: {}, tasks: [task("Read")] }), patch: async () => { throw new Error("offline"); } }); t.after(ui.cleanup);
  ui.press("Show details for Read"); ui.press("Edit Read");
  assert.equal(ui.editor().tone, "parchment");
  await assert.rejects(ui.editor().onSave({ title: "Draft" }), /offline/);
  assert.ok(ui.editor()); ui.editor().onCancel(); assert.equal(ui.editor(), undefined);
  ui.press("Edit Read"); ui.press("All tasks"); assert.equal(ui.editor(), undefined);
  assert.equal(ui.calls.length, 1); assert.equal(ui.events.length, 0);
});

test("initial load error does not fabricate an empty schedule and retry recovers the real list", async t => {
  let fail = true;
  const ui = await screen({ get: async () => {
    if (fail) throw new Error("offline");
    return { time, summary: { dueToday: 1, completedToday: 0 }, tasks: [task("Recovered")] };
  } }); t.after(ui.cleanup);
  assert.equal(nodes(ui.render()).some(n => n.type === "EmptyState"), false);
  assert.ok(nodes(ui.render()).some(n => n.props.accessibilityRole === "alert"));
  assert.equal(ui.create().disabled, true);
  fail = false;
  nodes(ui.render()).find(n => n.props.title === "Refresh tasks").props.onPress(); await tick();
  assert.ok(button(ui.render(), "Complete Recovered"));
  assert.equal(ui.create().disabled, false); assert.equal(ui.events.length, 0);
});

test("recurring editor defaults to no end, validates inclusive bounds, saves and clears end dates", async () => {
  const ui = editor(); ui.input("Task title", "Read"); ui.press("Repeat: Daily");
  assert.equal(field(ui.render(), "Repeat end date").props.value, "");
  ui.input("Repeat end date", "2026-10-04"); ui.press("Add task"); await tick();
  assert.equal(ui.submissions.length, 0); assert.match(text(ui.render()), /on or after/);
  ui.input("Repeat end date", time.date); ui.press("Add task"); await tick();
  assert.equal(ui.submissions[0].endDate, time.date);
  const edit = editor({ initial: task("Read", { repeatType: "WEEKLY", repeatDays: ["MON"], startDate: "2026-10-05", endDate: "2026-11-01" }) });
  assert.equal(field(edit.render(), "Repeat end date").props.value, "2026-11-01");
  edit.input("Repeat end date", ""); edit.press("Save changes"); await tick();
  assert.equal(edit.submissions[0].endDate, null);
  assert.equal(scheduling.recurrenceLabel(task("Read", { repeatType: "DAILY", endDate: "2026-10-05" })), "Daily · through 2026-10-05");
});

test("public banner editor preserves legacy recurrence/dates without exposing or writing endDate", async () => {
  for (const repeat of ["Never", "Daily", "Weekly", "Monthly", "Custom weekdays"]) {
    const ui = editor({ endDates: false });
    ui.input("Task title", "Read"); ui.press(`Repeat: ${repeat}`);
    if (repeat === "Custom weekdays") ui.press("Monday");
    assert.equal(field(ui.render(), "Repeat end date"), undefined);
    ui.input(repeat === "Never" ? "Due date" : "Start date", "2026-10-05");
    ui.input("Due time", "09:30"); ui.press("Add task"); await tick();
    assert.equal(ui.submissions.length, 1);
    assert.equal(Object.hasOwn(ui.submissions[0], "endDate"), false);
    assert.equal(ui.submissions[0].startDate, "2026-10-05");
    assert.equal(ui.submissions[0].dueTime, "09:30");
  }
  const ui = editor({ endDates: false, initial: task("Read", { repeatType: "DAILY", endDate: "2026-11-01" }) });
  assert.equal(button(ui.render(), "Save changes").props.disabled, true);
  ui.press("Save changes"); await tick();
  assert.equal(ui.submissions.length, 0, "an unexpected stored bound must never be silently cleared or rescheduled");
});

test("public task-write boundary rejects every endDate value before network activity", async () => {
  const calls = [], saving = load("../src/tasks/saveTask.ts", {
    "./scheduling": scheduling,
    "../api/routes": { apiRoutes: { tasks: "tasks", task: id => `tasks/${id}` } },
    "../api/client": { api: { post: async (...args) => { calls.push(args); return { data: { taskId: "new" } }; },
      patch: async (...args) => { calls.push(args); return { data: { taskId: "existing" } }; } } },
  });
  for (const id of [undefined, "existing"]) {
    for (const endDate of [undefined, null, "2026-11-01"]) {
      await assert.rejects(saving.saveTask({ title: "Read", endDate }, id), { code: "RECURRING_END_DATES_UNAVAILABLE" });
    }
  }
  assert.equal(calls.length, 0);
  assert.equal(await saving.saveTask({ title: "Read", startDate: "2026-10-05" }), "new");
  assert.equal(await saving.saveTask({ title: "Rename" }, "existing"), "existing");
  assert.equal(calls.length, 2);
});

test("every build variant keeps undeployed end-date writes disabled", () => {
  for (const variant of ["production", "testflight-ads", "reward-qualification"]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import {recurringEndDatesEnabled} from ${JSON.stringify(new URL("../src/tasks/scheduling.ts", import.meta.url).href)}; if(recurringEndDatesEnabled({ recurringEndDates: true }) !== false) process.exit(1);`],
    { env: { ...process.env, EXPO_PUBLIC_AD_BUILD_VARIANT: variant }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
});

test("unsupported separate dates stay visibly read-only and legacy one-off dates keep their payload", async () => {
  const ui = editor({ endDates: false });
  assert.equal(field(ui.render(), "Separate start date").props.editable, false);
  assert.equal(field(ui.render(), "Due date").props.editable, true);
  ui.input("Task title", "Legacy due date"); ui.input("Due date", "2026-10-06");
  ui.press("Add task"); await tick();
  assert.equal(ui.submissions[0].startDate, "2026-10-06");
  for (const field of ["dueDate", "recurrenceEndDate", "endDate"]) assert.equal(Object.hasOwn(ui.submissions[0], field), false);
  ui.press("Schedule options"); ui.press("Repeat: Daily");
  assert.equal(field(ui.render(), "Separate due date").props.editable, false);
  assert.equal(field(ui.render(), "Recurrence end date").props.editable, false);
});

test("saveTask rejects every prepared v2 field before any network mutation", async () => {
  const save = load("../src/tasks/saveTask.ts", { "../api/client": { api: { post: () => assert.fail("unexpected write"), patch: () => assert.fail("unexpected write") } },
    "./scheduling": scheduling, "../api/routes": { apiRoutes: { tasks: "/tasks", task: id => `/tasks/${id}` } } });
  for (const key of ["dueDate", "recurrenceEndDate", "scheduleTimeZone", "scheduleSchemaVersion"]) {
    await assert.rejects(save.saveTask({ title: "Keep", [key]: null }), { code: "SCHEDULE_WRITES_UNAVAILABLE" });
  }
  await assert.rejects(save.saveTask({ title: "Keep", endDate: null }), { code: "RECURRING_END_DATES_UNAVAILABLE" });
});

test("Tasks uses the explicit occurrence helper for calendar rows and never falls back after failure", async t => {
  const row = task("Dated", { repeatType: "DAILY", isDueToday: false });
  const occurrence = { taskId: row.taskId, occurrenceId: `Dated#${time.date}`, occurrenceDate: time.date,
    scheduleRevision: `v1:${"a".repeat(64)}`, completed: false, canComplete: true, reason: null };
  const calendarData = { tasks: [row], occurrences: [occurrence], time, pagination: { nextCursor: null } };
  let fail = true;
  const ui = await screen({ get: async () => ({ tasks: [row], time, summary: {} }), calendarData,
    post: () => assert.fail("occurrence must never use the legacy POST"), occurrenceComplete: async () => {
      if (fail) throw new Error("offline"); return { task: { ...row, completedToday: true }, time, rewards: { xp: 47, coins: 7 } };
    } }); t.after(ui.cleanup);
  const press = () => button(ui.render(), `Complete Dated, ${time.date}`).props.onPress();
  press(); await tick(); assert.equal(ui.events.length, 0); assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0][0], "OCCURRENCE"); assert.equal(ui.calls[0][1], "test-user"); assert.deepEqual(ui.calls[0][2], occurrence);
  fail = false; press(); await tick(); assert.equal(ui.events.length, 1); assert.deepEqual(ui.events[0].rewards, { xp: 47, coins: 7 });
  press(); await tick(); assert.equal(ui.calls.length, 2, "confirmed occurrence is not submitted twice even before a delayed read catches up");
});

test("Tasks uses server end-date support for both creates and edits, never for unrelated v2 fields", async t => {
  const row = task("Read", { repeatType: "DAILY", startDate: time.date, endDate: time.date });
  const ui = await screen({ get: async () => ({ time, tasks: [row], capabilities: { recurringEndDates: true } }) });
  t.after(ui.cleanup);
  assert.equal(ui.create().capabilities.recurringEndDates, true);
  const input = { title: "Read", repeatType: "DAILY", startDate: time.date, endDate: time.date };
  await ui.create().onSave(input);
  ui.press("Show details for Read"); ui.press("Edit Read");
  assert.equal(ui.editor().capabilities.recurringEndDates, true);
  await ui.editor().onSave({ ...input, endDate: null });
  assert.deepEqual(ui.calls, [["POST", "tasks", { ...input, active: true }], ["PATCH", "tasks/Read", { ...input, endDate: null }]]);
  await assert.rejects(ui.create().onSave({ ...input, dueDate: time.date }), { code: "SCHEDULE_WRITES_UNAVAILABLE" });
  assert.equal(ui.calls.length, 2);
  for (const value of [undefined, false, "true", 1]) {
    assert.equal(scheduling.recurringEndDatesEnabled({ recurringEndDates: value }), false);
  }
});

test("bounded creates pin the profile day, and legacy edits validate against local creation day", async () => {
  const add = editor();
  add.input("Task title", "Read"); add.press("Repeat: Daily");
  add.input("Repeat end date", "2026-02-29"); add.press("Add task"); await tick();
  assert.equal(add.submissions.length, 0);
  add.input("Repeat end date", time.date); add.press("Add task"); await tick();
  assert.equal(add.submissions[0].startDate, time.date);
  const edit = editor({ initial: task("Read", { repeatType: "DAILY", createdAt: "2026-10-05T03:00:00Z" }) });
  edit.input("Repeat end date", "2026-10-03"); edit.press("Save changes"); await tick();
  assert.equal(edit.submissions.length, 0);
  edit.input("Repeat end date", "2026-10-04"); edit.press("Save changes"); await tick();
  assert.equal(edit.submissions[0].endDate, "2026-10-04");
  const once = editor({ initial: task("Read", { repeatType: "DAILY", endDate: time.date }) });
  once.press("Repeat: Never"); once.press("Save changes"); await tick();
  assert.equal(once.submissions[0].endDate, null);
});

test("retry after a failed reminder clears a previously saved bound without creating another task", async () => {
  let fail = true;
  const ui = editor({ modal: true, save: async () => "confirmed",
    reminder: { choice: "NONE", clock: "", reset() {}, save: async () => { if (fail) throw new Error("offline"); } } });
  ui.input("Task title", "Read"); ui.press("Repeat: Daily");
  ui.input("Repeat end date", time.date); ui.press("Add task"); await tick();
  fail = false;
  ui.input("Repeat end date", ""); ui.press("Add task"); await tick();
  assert.deepEqual(ui.ids, [undefined, "confirmed"]);
  assert.equal(ui.submissions[1].endDate, null);
  assert.equal(ui.submissions[1].startDate, time.date);
});

test("timed task drafts retry the same create key after a lost response", async () => {
  const ui = editor({ modal: true, dailyChecks: true, save: async () => {
    if (ui.submissions.length === 1) throw new Error("offline");
    return "one-quest";
  } });
  ui.input("Task title", "Water");
  ui.press("Repeat: Daily");
  ui.press("Add check-in time");
  ui.input("Check-in time 1", "18:00");
  ui.input("Check-in time 2", "09:00");
  ui.press("Add task"); await tick();
  assert.equal(ui.closes(), 0);
  assert.equal(field(ui.render(), "Check-in time 1").props.value, "18:00");
  ui.press("Add task"); await tick();
  assert.deepEqual(ui.submissions.map(value => value.dailyTimes), [["09:00", "18:00"], ["09:00", "18:00"]]);
  assert.deepEqual(ui.submissions[0], ui.submissions[1]);
  assert.match(ui.requestIds[0], /^[a-zA-Z0-9_-]{16,80}$/);
  assert.equal(ui.requestIds[0], ui.requestIds[1]);
  assert.equal(ui.closes(), 1);
});

test("check-in progress excludes retired times while retaining their saved state", () => {
  const time = { completedAt: "2026-10-05T13:00:00Z" };
  assert.deepEqual(scheduling.checkInProgress([{ ...time, scheduled: false }, { ...time, scheduled: true },
    { completedAt: null, scheduled: true }]), { completed: 1, total: 2, allDone: false });
  assert.equal(scheduling.multipleDailyOccurrencesEnabled({}), false);
});
