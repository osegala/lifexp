import type { AxiosRequestConfig } from "axios";
import { api } from "../api/client";
import { apiRoutes } from "../api/routes";
import type { CompletionResponse, TaskCalendarQuery, TaskCalendarResponse, TaskOccurrence } from "../types";

/** Additive API only: old task caches/servers cannot authorize a calendar action. */
export async function loadTaskCalendar(accountId: string, query: TaskCalendarQuery) {
  if (!accountId) throw new Error("An authenticated account is required.");
  const { data } = await api.get<TaskCalendarResponse>(apiRoutes.tasks,
    { params: query, expectedUserId: accountId } as AxiosRequestConfig);
  if (!data || data.capabilities?.occurrenceReads !== true || data.capabilities?.dateSpecificCompletion !== true
    || data.calendar?.from !== query.from || data.calendar?.to !== query.to
    || !Array.isArray(data.occurrences) || !Array.isArray(data.tasks) || !data.pagination) {
    throw Object.assign(new Error("Calendar scheduling is unavailable on this server."), { code: "OCCURRENCE_API_UNAVAILABLE" });
  }
  // Deliberately no persistent cache or empty-body compatibility fallback.
  return data;
}

export async function completeOccurrence(accountId: string, occurrence: TaskOccurrence) {
  if (!accountId || !occurrence.canComplete || occurrence.completed !== false || occurrence.reason !== null
    || !/^v1:[a-f0-9]{64}$/.test(occurrence.scheduleRevision)) {
    throw Object.assign(new Error("Reload an eligible task occurrence before completing it."), { code: "OCCURRENCE_NOT_ELIGIBLE" });
  }
  const { data } = await api.post<CompletionResponse | { checkInOnly: true; occurrence: TaskOccurrence }>(apiRoutes.completeTask(occurrence.taskId), {
    occurrenceDate: occurrence.occurrenceDate,
    scheduleRevision: occurrence.scheduleRevision,
    ...(occurrence.occurrenceTime ? { occurrenceTime: occurrence.occurrenceTime } : {}),
  }, { expectedUserId: accountId } as AxiosRequestConfig);
  return data;
}
