import type { TasksResponse } from "../types";
import { api } from "../api/client";
import { apiRoutes } from "../api/routes";
import { multipleDailyOccurrencesEnabled, recurringEndDatesEnabled, type TaskInput } from "./scheduling";

export async function saveTask(input: TaskInput, savedTaskId?: string, clientRequestId?: string, capabilities?: TasksResponse["capabilities"]) {
  if (["dueDate", "recurrenceEndDate", "scheduleTimeZone", "scheduleSchemaVersion"].some(key => Object.hasOwn(input, key))) {
    throw Object.assign(new Error("Separate task dates need a scheduling update. Your existing task has not changed."), { code: "SCHEDULE_WRITES_UNAVAILABLE" });
  }
  if (Object.hasOwn(input, "endDate") && !recurringEndDatesEnabled(capabilities)) {
    throw Object.assign(new Error("Repeat end dates are unavailable in this release."), { code: "RECURRING_END_DATES_UNAVAILABLE" });
  }
  if (Object.hasOwn(input, "dailyTimes") && !multipleDailyOccurrencesEnabled(capabilities)) {
    throw Object.assign(new Error("Multiple daily times are unavailable in this release."), { code: "DAILY_TIMES_UNAVAILABLE" });
  }
  const response = savedTaskId
    ? await api.patch<{ taskId: string }>(apiRoutes.task(savedTaskId), input, { timeout: 15_000 })
    : await api.post<{ taskId: string }>(apiRoutes.tasks, {
      ...input, active: true, ...(clientRequestId ? { clientRequestId } : {}),
    }, { timeout: 15_000 });
  return response.data.taskId;
}
