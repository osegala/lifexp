import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as dates from "../src/tasks/calendar.ts";
import * as scheduling from "../src/tasks/scheduling.ts";
import * as theme from "../src/theme/theme.ts";
import * as dateFormat from "../src/utils/dateFormat.ts";
import { noticeImport, noticeJsxRuntime } from "./notice-test-support.mjs";
function load(path, imports = {}) {
  const exports = {}, source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function("exports", "require", source)(exports, id => {
    if (id === "react/jsx-runtime") return noticeJsxRuntime;
    if (id in imports) return imports[id];
    const notice = noticeImport(id, imports); if (notice !== undefined) return notice;
    if (id === "./ui/FantasyMaterial") return "Material";
    throw new Error(`Unmocked import ${id}`);
  }); return exports;
}
const { loadCalendarPages } = load("../src/tasks/calendarLoader.ts", { "./calendar": dates });
const tick = () => new Promise(setImmediate);
const time = { date: "2026-12-03", timeZone: "America/New_York", weekday: "THU" };
const task = (id, patch = {}) => ({ taskId: id, title: id, description: null, taskSize: "NORMAL", repeatType: "DAILY", repeatDays: [], active: true, archived: false, completed: false, completedToday: false, isDueToday: true, isScheduledToday: true, xpReward: 35, coinReward: 4, currentStreak: 0, bestStreak: 0, ...patch });
const occurrence = (id, day, patch = {}) => ({ occurrenceId: `${id}#${day}`, taskId: id, occurrenceDate: day, timeZone: time.timeZone, scheduleRevision: `v1:${"a".repeat(64)}`, scheduled: true, completed: false, completionSource: "NONE", completedAt: null, completedLocalDate: null, completedTimeZone: null, canComplete: day === time.date, reason: day === time.date ? null : "FUTURE_OCCURRENCE", ...patch });
const legacy = tasks => ({ time, tasks, summary: { total: tasks.length, active: tasks.length, dueToday: 1, completedToday: 0, scheduledToday: 1 } });
const response = (tasks = [], occurrences = [], patch = {}) => ({ ...legacy(tasks), occurrences, calendar: { from: "2026-11-30", to: "2027-01-10", historyScope: "CURRENT_RULE_WITH_CONFIRMED_COMPLETIONS", summaryScope: "PAGE" }, capabilities: { occurrenceReads: true, dateSpecificCompletion: true, newScheduleWrites: false, maxRangeDays: 42, maxTasksPerPage: 50 }, pagination: { nextCursor: null }, ...patch });

test("Today/Tomorrow isolate daily, weekly, monthly and legacy completion", () => {
  const rows = [task("Daily", { completedToday: true, lastCompletedDate: time.date, isDueToday: false }), task("Friday", { repeatType: "WEEKLY", repeatDays: ["FRI"], isDueToday: false }), task("One", { repeatType: "NONE", startDate: "2026-12-04", isDueToday: false }), task("Undated", { repeatType: "NONE" }), task("Off", { active: false })];
  assert.deepEqual(dates.questsOnDay(legacy(rows), null, time.date).map(row => [row.task.taskId, row.completed]), [["Undated", false], ["Daily", true]]);
  const tomorrow = dates.questsOnDay(legacy(rows), null, "2026-12-04");
  assert.deepEqual(tomorrow.map(row => row.task.taskId), ["Daily", "Friday", "One"]);
  assert.ok(tomorrow.every(row => row.completed === false && row.canComplete === false));
  assert.deepEqual(dates.questsOnDay(legacy(rows), null, "2026-12-02"), []);
  assert.equal(dates.legacyScheduledOn(task("Month", { repeatType: "MONTHLY", startDate: "2026-01-31" }), "2026-02-28"), true);
  assert.equal(dates.legacyScheduledOn(task("End", { endDate: time.date }), "2026-12-04"), false);
});

test("server occurrence truth overrides series completion, retains unknown history and overdue one-offs", () => {
  const series = [task("Daily", { completedToday: true }), task("Overdue", { repeatType: "NONE", startDate: "2026-10-01" })];
  const data = response(series, [occurrence("Daily", time.date, { completed: true, canComplete: false }), occurrence("Daily", "2026-12-04"), occurrence("Daily", "2026-12-02", { completed: null, completionSource: "UNKNOWN", canComplete: false })]);
  assert.equal(dates.questsOnDay(legacy(series), data, "2026-12-04")[0].completed, false);
  assert.equal(dates.questsOnDay(legacy(series), data, "2026-12-02")[0].completed, null);
  const today = dates.questsOnDay(legacy(series), data, time.date);
  assert.equal(today.find(row => row.task.taskId === "Daily").completed, true);
  assert.equal(today.find(row => row.task.taskId === "Overdue").overdue, true);
  data.occurrences.push(occurrence("Daily", "2026-12-05", { completed: true, completionSource: "LEDGER", canComplete: false }));
  assert.equal(dates.questsOnDay(legacy(series), data, "2026-12-05")[0].completed, true);
});

test("date labels span DST, leap/month/year boundaries, server timezones and exactly 42 days", () => {
  for (const [day, next] of [["2026-03-08", "2026-03-09"], ["2026-11-01", "2026-11-02"], ["2028-02-28", "2028-02-29"], ["2026-12-31", "2027-01-01"]]) assert.equal(dates.shiftDay(day, 1), next);
  for (const day of ["1900-01-01", "2026-12-31", "2028-02-29", "9998-12-31"]) {
    const range = dates.monthWindow(day), days = dates.calendarDays(range.from);
    assert.equal(days.length, 42); assert.equal(days.at(-1), range.to); assert.ok(days.every(dates.validDay)); assert.ok(days.includes(day));
  }
  assert.equal(dates.shiftMonth("2026-12-31", 1), "2027-01-01"); assert.equal(dates.validDay("2026-02-30"), false);
  const row = task("Travel");
  assert.equal(dates.questsOnDay({ ...legacy([row]), time: { ...time, date: "2027-01-01", timeZone: "Asia/Tokyo" } }, null, "2027-01-02")[0].canComplete, false);
});

test("all 50-series pages are account/range scoped; partial, oversized, duplicate and changing-day results fail closed", async () => {
  const calls = [], a = task("a"), b = task("b");
  const data = await loadCalendarPages(async (id, query) => { calls.push([id, query]); return query.cursor ? response([b], [occurrence("b", time.date)]) : response([a], [occurrence("a", time.date)], { pagination: { nextCursor: "next" } }); }, "owner", "2026-11-30", "2027-01-10");
  assert.equal(data.tasks.length, 2); assert.equal(data.occurrences.length, 2);
  assert.deepEqual(calls, [["owner", { from: "2026-11-30", to: "2027-01-10", limit: 50 }], ["owner", { from: "2026-11-30", to: "2027-01-10", limit: 50, cursor: "next" }]]);
  for (const bad of [response([a], [], { pagination: { nextCursor: "loop" } }), response([], [occurrence("missing", time.date)]), response([a], [occurrence("a", "2027-02-01")]), response(Array.from({ length: 51 }, (_, i) => task(String(i))))]) await assert.rejects(loadCalendarPages(async () => bad, "owner", "2026-11-30", "2027-01-10"), { code: "CALENDAR_INCOMPLETE" });
  await assert.rejects(loadCalendarPages(async () => { throw new Error("offline"); }, "owner", "2026-11-30", "2027-01-10"), /offline/);
  for (const [from, to] of [["2026-11-30", "2027-01-11"], ["2026-02-30", "2026-03-02"], [time.date, "2026-12-02"]]) await assert.rejects(loadCalendarPages(async () => assert.fail("must reject before request"), "owner", from, to));
  let page = 0;
  await assert.rejects(loadCalendarPages(async () => response([], [], { time: { ...time, date: page++ ? "2026-12-04" : time.date }, pagination: { nextCursor: "next" } }), "owner", "2026-11-30", "2027-01-10"), { code: "CALENDAR_INCOMPLETE" });
});

function hooks() {
  const state = [], effects = [], cleanups = []; let index = 0;
  const react = { useState: initial => { const key = index++; if (!(key in state)) state[key] = typeof initial === "function" ? initial() : initial; return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }]; }, useRef: initial => react.useState({ current: initial })[0], useCallback: fn => fn,
    useEffect: (fn, deps) => { const key = index++, previous = state[key]; if (!previous || deps.some((dep, i) => dep !== previous[i])) { state[key] = deps; effects.push(() => { cleanups[key]?.(); cleanups[key] = fn(); }); } } };
  return { react, render: fn => { index = 0; const value = fn(); effects.splice(0).forEach(fn => fn()); return value; }, cleanup: () => cleanups.forEach(fn => fn?.()) };
}
const native = { Platform: { select: value => value.default }, ...Object.fromEntries(["View", "Text", "Pressable", "ScrollView", "ActivityIndicator"].map(key => [key, key])), StyleSheet: { create: value => value } };
const primitives = Object.fromEntries(["UiPressable", "UiText", "SurfaceCard", "ScreenShell", "SectionHeader", "FilterChip", "EmptyState"].map(key => [key, key]));
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value?.props ? [value, ...nodes(value.props.children)] : [];

test("List/Calendar selection preserves occurrence states, unknown history, retry and day empty states", () => {
  const h = hooks(), callbacks = [], series = [task("Daily", { completedToday: true })];
  const Content = load("../src/components/TasksContent.tsx", { react: h.react, "react-native": native, "@expo/vector-icons/MaterialCommunityIcons": "Icon", "../theme/theme": theme, "../tasks/calendar": dates, "../tasks/scheduling": scheduling, "../utils/dateFormat": dateFormat, "./LifeButton": "LifeButton", "./TaskCalendar": "Calendar", "./ui/Indicators": { BadgePill: "Badge" }, "./ui/Primitives": primitives }).default;
  const data = response(series, [occurrence("Daily", time.date, { completed: true, canComplete: false }), occurrence("Daily", "2026-12-04"), occurrence("Daily", "2026-12-02", { completed: null, canComplete: false })]);
  const props = { data: legacy(series), view: "Today", busy: null, loading: false, editing: null, loadError: "", completionError: "", reminderNotice: "", calendar: { data, loading: false, error: "", unavailable: false, mode: "List", month: time.date, selectedDate: time.date, onMode: mode => { props.calendar.mode = mode; }, onMonth() {}, onSelect: day => { props.calendar.selectedDate = day; }, refresh: async () => callbacks.push("retry") }, onComplete: (...args) => callbacks.push(args), onView() {}, onEdit() {}, onArchive() {}, renderCreateEditor: () => null, renderEditor: () => null };
  const render = () => h.render(() => Content(props));
  let tree = render(); assert.deepEqual(nodes(tree).filter(node => node.type === "SectionHeader").map(node => node.props.title), ["Today", "Tomorrow"]);
  const buttons = nodes(tree).filter(node => node.props.accessibilityLabel?.startsWith("Complete "));
  assert.equal(buttons.length, 2); assert.equal(buttons[0].props.accessibilityState.checked, true); assert.equal(buttons[1].props.accessibilityState.checked, false); assert.ok(buttons.every(button => button.props.disabled));
  nodes(tree).find(node => node.type === "FilterChip" && node.props.label === "Calendar").props.onPress(); tree = render(); assert.ok(nodes(tree).find(node => node.type === "Calendar"));
  props.calendar.selectedDate = "2026-12-02"; tree = render(); assert.ok(nodes(tree).find(node => node.type === "Badge" && node.props.label === "Completion history unknown"));
  assert.equal(nodes(tree).find(node => node.props.accessibilityLabel?.startsWith("Complete ")).props.accessibilityState.checked, "mixed");
  props.calendar.error = "offline"; props.calendar.data = null; tree = render(); assert.equal(nodes(tree).some(node => node.type === "EmptyState"), false);
  nodes(tree).find(node => node.props.title === "Retry calendar").props.onPress(); assert.equal(callbacks[0], "retry");
  props.calendar.mode = "List"; props.data = legacy([]); props.calendar.error = ""; assert.equal(nodes(render()).filter(node => node.type === "EmptyState").length, 2);
});

test("month grid exposes 42 date labels, selected/unknown states and touch-friendly targets", () => {
  const Calendar = load("../src/components/TaskCalendar.tsx", { react: { useState: initial => [initial, () => {}] }, "react-native": native, "../tasks/calendar": dates, "../utils/dateFormat": dateFormat, "../theme/theme": theme, "./ui/Primitives": primitives }).default;
  let month, selected;
  const tree = Calendar({ month: time.date, selectedDate: time.date, today: time.date, data: response([task("Daily")], [occurrence("Daily", time.date, { completed: null })]), onMonth: value => { month = value; }, onSelect: value => { selected = value; } });
  const buttons = nodes(tree).filter(node => node.props.accessibilityRole === "button"); assert.equal(buttons.length, 44);
  buttons.find(node => node.props.accessibilityLabel === "Next month").props.onPress(); assert.equal(month, "2027-01-01");
  const current = buttons.find(node => node.props.accessibilityState.selected); assert.match(current.props.accessibilityLabel, /today, 1 tasks, 0 completed, completion history unknown/); current.props.onPress(); assert.equal(selected, time.date); assert.equal(current.props.style[1].minHeight, 56);
  assert.ok(nodes(tree).some(node => Array.isArray(node.props.style) && node.props.style[0]?.minWidth === 308));
});

test("prepared independent date semantics reject invalid ordering while unsupported writes remain off", () => {
  const valid = { startDate: time.date, dueDate: "2026-12-04", recurrenceEndDate: "2026-12-05" };
  assert.equal(dates.validateTaskDates(valid, true), null); assert.equal(dates.validateTaskDates({ startDate: null, dueDate: null, recurrenceEndDate: null }, false), null);
  for (const value of [{ ...valid, dueDate: "2026-12-02" }, { ...valid, recurrenceEndDate: time.date }, { ...valid, startDate: "2026-02-30" }]) assert.ok(dates.validateTaskDates(value, true));
  assert.match(dates.validateTaskDates(valid, false), /Only repeating/); assert.equal(scheduling.recurringEndDatesEnabled(), false);
});

test("hook reuses window reads, fails closed, supersedes stale accounts and refreshes on resume", async t => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const h = hooks(), calls = []; let resume, fail = false, pending;
  const Hook = load("../src/tasks/useTaskCalendar.ts", { react: h.react, "react-native": { AppState: { currentState: "active", addEventListener: (_, fn) => { resume = fn; return { remove() {} }; } } }, "../api/client": { apiError: (error, message) => ({ message: error.message || message }) }, "./calendarLoader": { loadCalendarPages }, "./occurrences": { loadTaskCalendar: async (account, query) => { calls.push([account, query]); if (pending) return pending; if (fail) throw Object.assign(new Error("unavailable"), { code: "OCCURRENCE_API_UNAVAILABLE" }); return response(); } } }).useTaskCalendar;
  t.after(h.cleanup); let account = "owner";
  const render = () => h.render(() => Hook(account, time, "2026-11-30", "2027-01-10"));
  render(); await tick(); let state = render(); assert.ok(state.data); assert.equal(calls.length, 1);
  await state.refresh(); assert.equal(calls.length, 1); resume("active"); await tick(); assert.equal(calls.length, 2);
  fail = true; state.invalidate(); await state.refresh(true); state = render(); assert.equal(state.data, null); assert.equal(state.unavailable, true);
  fail = false; let finish; pending = new Promise(resolve => { finish = resolve; });
  const old = state.refresh(true); account = "other"; render(); finish(response()); pending = null; await old; await tick();
  state = render(); assert.ok(calls.some(call => call[0] === "other")); assert.ok(state.data);
  t.mock.timers.tick(60_001); await tick(); assert.ok(calls.length >= 5);
});

test("a full 50-series page and final page merge without losing any occurrence", async () => {
  const first = Array.from({ length: 50 }, (_, i) => task(`series-${i}`)); let count = 0;
  const data = await loadCalendarPages(async () => count++ ? response([task("last")], [occurrence("last", time.date)])
    : response(first, first.map(row => occurrence(row.taskId, time.date)), { pagination: { nextCursor: "last-page" } }), "owner", "2026-11-30", "2027-01-10");
  assert.equal(count, 2); assert.equal(data.tasks.length, 51); assert.equal(data.occurrences.length, 51); assert.equal(data.pagination.nextCursor, null);
});

test("mutation invalidation cannot publish an older in-flight calendar; unfocused screens do not fetch", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const h = hooks(); let finish, enabled = false, calls = 0;
  const Hook = load("../src/tasks/useTaskCalendar.ts", { react: h.react, "react-native": { AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } },
    "../api/client": { apiError: error => ({ message: error.message }) }, "./calendarLoader": { loadCalendarPages },
    "./occurrences": { loadTaskCalendar: async () => { calls++; return new Promise(resolve => { finish = resolve; }); } } }).useTaskCalendar;
  t.after(h.cleanup);
  const render = () => h.render(() => Hook("owner", time, "2026-11-30", "2027-01-10", enabled));
  render(); await tick(); assert.equal(calls, 0);
  enabled = true; render(); await tick(); assert.equal(calls, 1);
  const pending = render().refresh(true); render().invalidate(); finish(response([task("stale")], [occurrence("stale", time.date)]));
  await pending; assert.equal(render().data, null, "a pre-mutation read never restores stale truth");
});
