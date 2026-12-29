import { showGameNotice } from "../../src/feedback/notices";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import type { AxiosRequestConfig } from "axios";

import { api, apiError } from "../../src/api/client";
import { apiRoutes } from "../../src/api/routes";
import TasksContent from "../../src/components/TasksContent";
import TaskEditor from "../../src/components/TaskEditor";
import { saveTask } from "../../src/tasks/saveTask";
import { useAuth } from "../../src/context/AuthContext";
import { useBuildingFeedback, useCompletionFeedback } from "../../src/context/CompletionFeedbackContext";
import { buildingUpgrades } from "../../src/base/buildingProgress";
import { completionEvent } from "../../src/feedback/completion";
import { startCompletionTrace } from "../../src/feedback/completionTrace";
import { useGameFeedback } from "../../src/context/GameFeedbackContext";
import type { CompletionResponse, Task, TaskOccurrence, TasksResponse } from "../../src/types";
import { completeOccurrence } from "../../src/tasks/occurrences";
import { monthWindow } from "../../src/tasks/calendar";
import { useTaskCalendar } from "../../src/tasks/useTaskCalendar";
import type { WorldResponse } from "../../src/types/progression";
import { multipleDailyOccurrencesEnabled, type TaskInput, type TaskView } from "../../src/tasks/scheduling";
import { playerCache } from "../../src/cache/playerData";
import { SupersededCacheRead } from "../../src/cache/PlayerCache";

export default function TasksScreen() {
  const { user, refreshUser, triggerDashboardRefresh } = useAuth();
  const userId = user?.id;
  const celebrate = useCompletionFeedback();
  const feedback = useGameFeedback();
  const { enqueue: enqueueBuildings } = useBuildingFeedback();
  const completing = useRef(false);
  const confirmedCompletions = useRef(new Set<string>());
  const [data, setData] = useState(() => userId == null ? null : playerCache.peek(userId, "tasks"));
  const [view, setView] = useState<TaskView>("Today");
  const [mode, setMode] = useState<"List" | "Calendar">("List");
  const [month, setMonth] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [calendarFocused, setCalendarFocused] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [loading, setLoading] = useState(!data);
  const [busy, setBusy] = useState<string | null>(null);
  const [completionError, setCompletionError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reminderNotice, setReminderNotice] = useState("");
  // Cached tasks can be displayed before refresh, but cannot establish write support.
  const [capabilities, setCapabilities] = useState<TasksResponse["capabilities"]>();
  const loadVersion = useRef(0);
  const calendarMonth = mode === "Calendar" ? month || data?.time.date || "" : data?.time.date || "";
  const range = calendarMonth ? monthWindow(calendarMonth) : { from: "", to: "" };
  const calendar = useTaskCalendar(userId == null ? undefined : String(userId), data?.time, range.from, range.to, calendarFocused);

  const loadTasks = useCallback(async () => {
    if (userId == null) return;
    const version = ++loadVersion.current;
    const accountCurrent = playerCache.accountCurrent(userId);
    const current = () => version === loadVersion.current && accountCurrent();
    const showCached = () => {
      const cached = playerCache.peek(userId, "tasks");
      if (current() && cached) { setData(cached); setLoading(false); }
    };
    showCached();
    const hydration = playerCache.hydrate(userId, "tasks").then(showCached);
    try {
      setLoading(!playerCache.peek(userId, "tasks"));
      const data = await playerCache.refresh(userId, "tasks", async () =>
        (await api.get<TasksResponse>(apiRoutes.tasks, { params: { includeCapabilities: true }, expectedUserId: String(userId) } as AxiosRequestConfig)).data);
      if (current()) { setData(data); setCapabilities(data.capabilities); setLoadError(""); }
    } catch (error) {
      if (current() && !(error instanceof SupersededCacheRead)) {
        setCapabilities(undefined);
        setLoadError(apiError(error, "Could not refresh tasks. Showing the last saved schedule.").message);
      }
    } finally {
      await hydration;
      if (current()) setLoading(false);
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    setCalendarFocused(true);
    void loadTasks();
    // Server dates remain authoritative across midnight, timezone changes and app resume.
    const timer = setInterval(() => { if (AppState.currentState === "active") void loadTasks(); }, 60_000);
    const subscription = AppState.addEventListener("change", state => { if (state === "active") void loadTasks(); });
    return () => { setCalendarFocused(false); setCapabilities(undefined); clearInterval(timer); subscription.remove(); loadVersion.current++; };
  }, [loadTasks]));

  async function createTask(input: TaskInput, savedTaskId?: string, clientRequestId?: string) {
    try {
      if (userId == null) return;
      setBusy("create");
      playerCache.invalidate(userId, ["tasks", "goals"]);
      const current = playerCache.accountCurrent(userId);
      const taskId = await saveTask(input, savedTaskId, clientRequestId, capabilities);
      if (!current()) return;
      playerCache.invalidate(userId, ["tasks", "goals"]);
      calendar.invalidate();
      await loadTasks();
      void calendar.refresh(true);
      return taskId;
    } finally {
      setBusy(null);
    }
  }

  async function editTask(task: Task, input: TaskInput) {
    try {
      if (userId == null) return;
      setBusy(task.taskId);
      playerCache.invalidate(userId, ["tasks", "goals"]);
      const current = playerCache.accountCurrent(userId);
      await saveTask(input, task.taskId, undefined, capabilities);
      if (!current()) return;
      playerCache.invalidate(userId, ["tasks", "goals"]);
      calendar.invalidate();
      await loadTasks();
      void calendar.refresh(true);
      return task.taskId;
    } finally { setBusy(null); }
  }

  async function completeTask(task: Task, occurrence?: TaskOccurrence) {
    const requestId = occurrence?.occurrenceTime ? occurrence.occurrenceId : JSON.stringify([task.taskId, task.repeatType === "NONE" ? "once" : data?.time.date]);
    if (completing.current || busy !== null || (occurrence ? !occurrence.canComplete || occurrence.completed !== false : !task.isDueToday)
      || (occurrence?.occurrenceTime && !multipleDailyOccurrencesEnabled(capabilities))
      || userId == null || confirmedCompletions.current.has(requestId)) return;
    completing.current = true;
    const trace = startCompletionTrace();
    trace?.("tap");
    feedback.interaction("tap");
    const currentAccount = playerCache.accountCurrent(userId);
    try {
      setBusy(task.taskId);
      setCompletionError("");
      trace?.("pending");
      const previousWorld = playerCache.peek(userId, "world");
      playerCache.invalidate(userId);
      trace?.("request");
      const response = { data: occurrence ? await completeOccurrence(String(userId), occurrence)
        : (await api.post<CompletionResponse>(apiRoutes.completeTask(task.taskId), {}, { expectedUserId: String(userId) } as AxiosRequestConfig)).data };
      trace?.("response");
      if (!currentAccount()) return;
      confirmedCompletions.current.add(requestId);
      if ("checkInOnly" in response.data) {
        calendar.invalidate();
        await calendar.refresh(true);
        return;
      }
      const result = response.data;
      confirmedCompletions.current.add(completionEvent(result).id);
      playerCache.invalidate(userId);
      calendar.invalidate();
      loadVersion.current++; // A pre-completion background read must not undo this confirmed result.
      const cached = playerCache.peek(userId, "tasks");
      if (cached) {
        const tasks = cached.tasks.map(item => item.taskId === task.taskId ? { ...item, ...result.task } : item);
        const confirmed = { ...cached, tasks, summary: { ...cached.summary,
          dueToday: tasks.filter(item => !item.archived && item.isDueToday).length,
          completedToday: tasks.filter(item => !item.archived && item.completedToday).length } };
        playerCache.set(userId, "tasks", confirmed);
        setData(confirmed);
      }
      const profile = playerCache.peek(userId, "profile");
      if (profile) playerCache.set(userId, "profile", { ...profile, xp: result.player.xp, coins: result.player.coins,
        level: result.progression.level, xpIntoLevel: result.progression.xpIntoLevel,
        xpForNextLevel: result.progression.xpForNextLevel, xpToNextLevel: result.progression.xpToNextLevel });
      trace?.("state");
      celebrate(result, user, trace);
      triggerDashboardRefresh();
      // Presentation and reconciliation never hold the mutation lock. A newer
      // mutation/account supersedes this optional building read and stale GETs.
      const worldCurrent = playerCache.checkpoint(userId, "world");
      void Promise.allSettled([loadTasks(), calendar.refresh(true), refreshUser(), api.get<WorldResponse>(apiRoutes.world, { timeout: 3000 })
        .then(({ data: world }) => {
          if (currentAccount() && worldCurrent()) enqueueBuildings({ id: completionEvent(result).id,
            upgrades: buildingUpgrades(previousWorld, world) });
        })]);
    } catch (error) {
      if (!currentAccount()) return;
      trace?.("failed");
      feedback.failure();
      const failure = apiError(error, "Could not complete the task.");
      setCompletionError(failure.message);
      showGameNotice("Tasks", failure.message, "error");
      if (occurrence?.occurrenceTime || ["TASK_ALREADY_COMPLETED", "TASK_SCHEDULE_CHANGED", "TASK_OCCURRENCE_CHANGED", "OCCURRENCE_NOT_TODAY"].includes(failure.code ?? "")) {
        calendar.invalidate(); void calendar.refresh(true); void loadTasks();
      }
    } finally {
      completing.current = false;
      setBusy(null);
    }
  }

  async function archiveTask(task: Task) {
    try {
      if (userId == null) return;
      setBusy(task.taskId);
      playerCache.invalidate(userId, ["tasks", "goals"]);
      const current = playerCache.accountCurrent(userId);
      await api.delete(apiRoutes.task(task.taskId));
      if (!current()) return;
      playerCache.invalidate(userId, ["tasks", "goals"]);
      calendar.invalidate();
      await loadTasks();
      void calendar.refresh(true);
    } catch (error) {
      showGameNotice("Tasks", apiError(error, "Could not archive the task.").message, "error");
    } finally {
      setBusy(null);
    }
  }

  return <TasksContent data={data} view={view} editing={editing} loading={loading} busy={busy}
    calendar={{ ...calendar, mode, month: calendarMonth, selectedDate: selectedDate || data?.time.date || "",
      onMode: value => { setMode(value); setEditing(null); },
      onMonth: value => { setMonth(value); setSelectedDate(value); setEditing(null); },
      onSelect: value => { setSelectedDate(value); setEditing(null); } }}
    loadError={loadError} completionError={completionError} reminderNotice={reminderNotice}
    onView={option => { setView(option); setEditing(null); }} onRetry={() => void loadTasks()}
    onComplete={(task, occurrence) => void completeTask(task, occurrence)} onEdit={task => setEditing(task.taskId)}
    onArchive={task => void archiveTask(task)}
    renderCreateEditor={creationModal => <TaskEditor tone="parchment" creationModal={creationModal} time={data?.time} capabilities={capabilities}
      disabled={busy !== null || !data} onSave={createTask} onReminderNotice={setReminderNotice} />}
    renderEditor={task => <TaskEditor tone="parchment" task={task} time={data?.time} capabilities={capabilities} disabled={busy !== null}
      onSave={input => editTask(task, input)} onCancel={() => setEditing(null)} onReminderNotice={setReminderNotice} />} />;
}
