import type { Task, TaskCalendarResponse, TaskOccurrence, TasksResponse } from "../types";

const DAY = 86_400_000;
export function validDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-01-01" && value <= "9998-12-31"
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
// Arithmetic on calendar labels, never device-local instants or 24-hour DST days.
export function shiftDay(day: string, count: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
}
export function monthWindow(day: string) {
  const first = `${day.slice(0, 7)}-01`, weekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  let from = shiftDay(first, -(weekday + 6) % 7);
  if (from < "1900-01-01") from = "1900-01-01";
  if (shiftDay(from, 41) > "9998-12-31") from = shiftDay("9998-12-31", -41);
  return { from, to: shiftDay(from, 41) };
}
export function shiftMonth(day: string, count: number) {
  const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 10);
}
export function calendarDays(from: string) { return Array.from({ length: 42 }, (_, index) => shiftDay(from, index)); }

export type DayQuest = { task: Task; date: string; occurrence?: TaskOccurrence; completed: boolean | null; canComplete: boolean; overdue?: boolean };
const sort = (rows: DayQuest[]) => rows.sort((a, b) => Number(a.completed === true) - Number(b.completed === true)
  || (a.task.dueTime ?? "24:00").localeCompare(b.task.dueTime ?? "24:00") || a.task.title.localeCompare(b.task.title));

/** Legacy tomorrow is a rule forecast, never authorization or completion history. */
export function legacyScheduledOn(task: Task, day: string) {
  if (!task.active || task.archived || (task.startDate && day < task.startDate) || (task.endDate && day > task.endDate)) return false;
  if (task.repeatType === "DAILY") return true;
  if (task.repeatType === "WEEKLY") return task.repeatDays.includes(["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][new Date(`${day}T00:00:00Z`).getUTCDay()]);
  if (task.repeatType === "MONTHLY" && task.startDate) {
    const next = shiftMonth(day, 1), last = Number(shiftDay(next, -1).slice(8));
    return Number(day.slice(8)) === Math.min(Number(task.startDate.slice(8)), last);
  }
  return task.repeatType === "NONE" && !task.completed && task.startDate === day;
}

export function questsOnDay(legacy: TasksResponse, calendar: TaskCalendarResponse | null, day: string): DayQuest[] {
  const today = legacy.time.date;
  if (!calendar) {
    if (day < today) return []; // A legacy summary cannot reconstruct history.
    return sort(legacy.tasks.filter(task => !task.archived && task.active && (day === today
      ? task.isDueToday || task.completedToday || (!!task.dailyTimes?.length && task.isScheduledToday) : legacyScheduledOn(task, day))).map(task => ({ task, date: day,
      completed: day === today ? task.completedToday || (task.repeatType === "NONE" && task.completed) : false,
      canComplete: day === today && task.isDueToday && !task.completedToday })));
  }
  const tasks = new Map(calendar.tasks.map(task => [task.taskId, task]));
  const rows: DayQuest[] = calendar.occurrences.filter(row => row.occurrenceDate === day || (row.occurrenceDate === null && day === today))
    .flatMap(occurrence => {
      const task = tasks.get(occurrence.taskId);
      return task && !task.archived ? [{ task, date: day, occurrence, completed: occurrence.completed,
        canComplete: occurrence.canComplete && occurrence.completed === false && day <= today }] : [];
    });
  // Phase 3 places dated one-offs on their due/legacy start date. Keep overdue
  // tasks visible today; use the legacy server-authorized action only for these.
  if (day === today) for (const task of calendar.tasks) {
    if (task.repeatType === "NONE" && task.startDate && task.startDate < today && task.active && !task.archived
      && task.isDueToday && !task.completed && !rows.some(row => row.task.taskId === task.taskId)) {
      rows.push({ task, date: day, completed: false, canComplete: true, overdue: true });
    }
  }
  return sort(rows);
}

export type TaskDates = { startDate: string | null; dueDate: string | null; recurrenceEndDate: string | null };
/** Prepared v2 semantics only; no writer currently accepts this shape. */
export function validateTaskDates(dates: TaskDates, recurring: boolean) {
  for (const [name, value] of Object.entries(dates)) if (value !== null && !validDay(value)) return `Enter a valid ${name === "recurrenceEndDate" ? "recurrence end date" : name === "dueDate" ? "due date" : "start date"}.`;
  if (dates.startDate && dates.dueDate && dates.dueDate < dates.startDate) return "The due date must be on or after the start date.";
  if (!recurring && dates.recurrenceEndDate) return "Only repeating tasks have a recurrence end date.";
  if (dates.recurrenceEndDate && ((dates.startDate && dates.recurrenceEndDate < dates.startDate)
    || (dates.dueDate && dates.recurrenceEndDate < dates.dueDate))) return "The recurrence end date must be on or after the start and due dates.";
  return null;
}
