import type { Task, TaskCheckIn, TaskSize, TasksResponse } from "../types";

export const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const TASK_SIZE_OPTIONS: { value: TaskSize; label: string; xp: number }[] = [
  { value: "QUICK", label: "Quick", xp: 10 },
  { value: "SMALL", label: "Small", xp: 20 },
  { value: "NORMAL", label: "Normal", xp: 35 },
  { value: "CHALLENGING", label: "Challenging", xp: 50 },
  { value: "BIG", label: "Big", xp: 75 },
];
export type TaskView = "Today" | "Upcoming" | "All";
export type TaskInput = Pick<Task, "title" | "description" | "taskSize" | "repeatType" | "repeatDays" | "startDate" | "endDate" | "dueTime"> & { dailyTimes?: string[] | null };

// Build 37 release profiles explicitly forbid writes. A development client also
// needs an affirmative response from a backend with compatible writers and reminders.
export function recurringEndDatesEnabled(capabilities?: TasksResponse["capabilities"]) {
  return (process.env.EXPO_PUBLIC_APP_ENV?.trim() || "dev") === "dev" && !process.env.EXPO_PUBLIC_AD_BUILD_VARIANT
    && capabilities?.recurringEndDates === true;
}

export function multipleDailyOccurrencesEnabled(capabilities?: TasksResponse["capabilities"]) {
  return (process.env.EXPO_PUBLIC_APP_ENV?.trim() || "dev") === "dev" && !process.env.EXPO_PUBLIC_AD_BUILD_VARIANT
    && capabilities?.multipleDailyOccurrences === true;
}

export function recurrenceLabel(task: Pick<Task, "repeatType" | "repeatDays" | "startDate" | "endDate">) {
  if (task.repeatType === "NONE") return "Does not repeat";
  const end = task.endDate ? ` · through ${task.endDate}` : "";
  if (task.repeatType === "DAILY") return `Daily${end}`;
  if (task.repeatType === "MONTHLY") return `Monthly · day ${Number(task.startDate?.slice(8))}${end}`;
  const days = WEEKDAYS.filter(day => task.repeatDays.includes(day));
  return (days.length === 1 ? `Every ${DAY_NAMES[WEEKDAYS.indexOf(days[0])]}`
    : days.map(day => day[0] + day.slice(1).toLowerCase()).join(", ")) + end;
}

export function tasksForView(tasks: Task[], view: TaskView, serverDate: string, includeCompletedToday = false) {
  return tasks.filter(task => !task.archived && (view === "All"
    || (view === "Today" ? task.active && (task.isDueToday || (includeCompletedToday && task.completedToday))
      : task.active && !!task.nextScheduledDate && task.nextScheduledDate > serverDate)))
    .sort((a, b) => (view === "Today" && includeCompletedToday ? Number(a.completedToday) - Number(b.completedToday) : 0)
      || (view === "Upcoming" ? (a.nextScheduledDate ?? "").localeCompare(b.nextScheduledDate ?? "") : 0)
      || (a.dueTime ?? "24:00").localeCompare(b.dueTime ?? "24:00")
      || a.title.localeCompare(b.title));
}

/** Completion belongs to the displayed local date, never every row of a series. */
export function occurrenceCompleted(task: Task, occurrenceDate: string | null | undefined, serverDate: string) {
  if (!occurrenceDate || !serverDate || occurrenceDate > serverDate) return false;
  if (task.repeatType === "NONE") return task.completed || (occurrenceDate === serverDate && task.completedToday);
  return task.lastCompletedDate ? task.lastCompletedDate === occurrenceDate
    : occurrenceDate === serverDate && task.completedToday;
}


export function checkInProgress(checkIns: TaskCheckIn[]) {
  const scheduled = checkIns.filter(check => check.scheduled);
  const completed = scheduled.filter(check => check.completedAt !== null).length;
  return { completed, total: scheduled.length, allDone: scheduled.length > 0 && completed === scheduled.length };
}
