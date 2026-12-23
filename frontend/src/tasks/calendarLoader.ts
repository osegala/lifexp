import type { TaskCalendarQuery, TaskCalendarResponse } from "../types";
import { validDay } from "./calendar";

type Read = (accountId: string, query: TaskCalendarQuery) => Promise<TaskCalendarResponse>;
const invalid = () => Object.assign(new Error("The calendar could not be loaded completely. Please retry."), { code: "CALENDAR_INCOMPLETE" });

/** Exhaust all series pages before publishing any calendar truth. No persistent cache. */
export async function loadCalendarPages(read: Read, accountId: string, from: string, to: string) {
  if (!validDay(from) || !validDay(to) || to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 >= 42) throw invalid();
  let result: TaskCalendarResponse | undefined, cursor: string | undefined;
  const cursors = new Set<string>(), tasks = new Set<string>(), occurrences = new Set<string>();
  // Safety cap is an error, never a truncated/empty calendar claiming success.
  for (let page = 0; page < 100; page++) {
    const next = await read(accountId, { from, to, limit: 50, ...(cursor ? { cursor } : {}) });
    if (next.tasks.length > 50 || next.calendar.from !== from || next.calendar.to !== to
      || (result && (next.time.date !== result.time.date || next.time.timeZone !== result.time.timeZone))) throw invalid();
    for (const task of next.tasks) { if (tasks.has(task.taskId)) throw invalid(); tasks.add(task.taskId); }
    for (const row of next.occurrences) {
      if (!next.tasks.some(task => task.taskId === row.taskId) || occurrences.has(row.occurrenceId)
        || (row.occurrenceDate !== null && (!validDay(row.occurrenceDate) || row.occurrenceDate < from || row.occurrenceDate > to))) throw invalid();
      occurrences.add(row.occurrenceId);
    }
    result = result ? { ...result, tasks: [...result.tasks, ...next.tasks], occurrences: [...result.occurrences, ...next.occurrences], pagination: next.pagination } : next;
    const token = next.pagination.nextCursor;
    if (token === null) return result;
    if (typeof token !== "string" || !token || cursors.has(token)) throw invalid();
    cursors.add(token); cursor = token;
  }
  throw invalid();
}
