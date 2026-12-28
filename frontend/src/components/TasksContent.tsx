import GameNotice from "./ui/GameNotice";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { Task, TaskCalendarResponse, TaskOccurrence, TasksResponse } from "../types";
import { checkInProgress, multipleDailyOccurrencesEnabled, occurrenceCompleted, recurrenceLabel, TASK_SIZE_OPTIONS, tasksForView, type TaskView } from "../tasks/scheduling";
import { formatDate, formatTime } from "../utils/dateFormat";
import { uiTheme as ui } from "../theme/theme";
import { BadgePill } from "./ui/Indicators";
import { EmptyState, FilterChip, ScreenShell, SectionHeader, SurfaceCard, UiPressable, UiText } from "./ui/Primitives";
import { questsOnDay, shiftDay, type DayQuest } from "../tasks/calendar";
import TaskCalendar from "./TaskCalendar";
import LifeButton from "./LifeButton";
import { IconUtilityButton } from "./ui/Buttons";
import type { TaskCreationPresentation } from "./TaskCreateModal";

type Props = {
  data: TasksResponse | null;
  calendar?: {
    data: TaskCalendarResponse | null; loading: boolean; error: string; unavailable: boolean;
    mode: "List" | "Calendar"; month: string; selectedDate: string;
    refresh: (force?: boolean) => Promise<void>; onMode: (mode: "List" | "Calendar") => void;
    onMonth: (day: string) => void; onSelect: (day: string) => void;
  };
  view: TaskView;
  editing: string | null;
  loading: boolean;
  busy: string | null;
  loadError: string;
  completionError: string;
  reminderNotice: string;
  onView: (view: TaskView) => void;
  onRetry: () => void;
  onComplete: (task: Task, occurrence?: TaskOccurrence) => void;
  onEdit: (task: Task) => void;
  onArchive: (task: Task) => void;
  renderCreateEditor: (presentation: TaskCreationPresentation) => ReactNode;
  renderEditor: (task: Task) => ReactNode;
};

// Presentation only. Preserve the canonical flat ordering; tasks have no category field.
export default function TasksContent(props: Props) {
  const dailyCheckInsEnabled = multipleDailyOccurrencesEnabled(props.data?.capabilities);
  const [creating, setCreating] = useState(false);
  const [expandedTask, setExpandedTask] = useState<string | null>(null);
  const tasks = tasksForView(props.data?.tasks ?? [], props.view, props.data?.time.date ?? "", true);
  function renderTask(task: Task, row?: DayQuest) {
    const key = row ? `${task.taskId}:${row.date}` : task.taskId;
    const expanded = expandedTask === key;
    const checkIns = row?.occurrence?.checkIns;
    const scheduledTimes = task.dailyTimes ?? [];
    const progress = checkIns ? checkInProgress(checkIns) : null;
    const occurrence = row?.occurrence;
    const completed = scheduledTimes.length ? progress?.allDone === true : row ? row.completed === true : occurrenceCompleted(task, props.view === "Upcoming" ? task.nextScheduledDate : props.data?.time.date,
      props.data?.time.date ?? "");
    const disabled = scheduledTimes.length > 0 || props.busy !== null || props.loading || !!props.loadError || (row ? !row.canComplete || (!!props.calendar?.error && !props.calendar.unavailable) : props.view === "Upcoming" || !task.isDueToday || completed);
    return <View key={key} style={[styles.task, completed && styles.completed]}>
      {props.editing === task.taskId && (!row || expandedTask === key) ? props.renderEditor(task) : <>
        <View style={styles.row}>
          {!scheduledTimes.length && <UiPressable accessibilityRole="button" accessibilityLabel={`Complete ${task.title}${row ? `, ${row.date}` : ""}`}
            accessibilityHint={completed ? "Already completed" : row?.completed === null ? "Completion history is unknown" : (row ? row.date > (props.data?.time.date ?? "") : props.view === "Upcoming") ? "Available on its scheduled day" : disabled ? "Task is not currently available" : "Confirm task completion"}
            accessibilityState={{ disabled, checked: row?.completed === null ? "mixed" : completed, busy: props.busy === task.taskId }} disabled={disabled}
            onPress={() => props.onComplete(task, row?.occurrence)} style={styles.complete}>
            <View style={[styles.check, completed && styles.completeDone, disabled && !completed && styles.disabled]}><MaterialCommunityIcons name="check" size={20} style={{ opacity: completed ? 1 : 0 }}
              color={completed ? ui.colors.onPrimary : disabled ? ui.colors.disabledText : ui.colors.primary} accessible={false} aria-hidden /></View>
          </UiPressable>}
          <UiPressable accessibilityRole="button" accessibilityLabel={`${expanded ? "Hide" : "Show"} details for ${task.title}`}
            accessibilityState={{ expanded }} onPress={() => setExpandedTask(expanded ? null : key)} style={styles.disclosure}>
          <View style={styles.copy}>
            <UiText variant="label" style={styles.taskTitle}>{task.title}</UiText>
            <UiText variant="caption" style={styles.secondary}>{recurrenceLabel(task)}{task.dueTime ? ` · ${formatTime(task.dueTime)}` : ""}</UiText>
            {!!task.nextScheduledDate && <UiText variant="caption" style={styles.secondary}>Next: {formatDate(task.nextScheduledDate, { weekday: false })}</UiText>}
            <UiText variant="caption" style={styles.secondary}>
              {TASK_SIZE_OPTIONS.find(option => option.value === task.taskSize)?.label ?? "Normal"}
              {` · +${task.xpReward} XP · +${task.coinReward} coin${task.coinReward === 1 ? "" : "s"}${scheduledTimes.length ? " once per day" : ""}`}
            </UiText>
            <View style={styles.badges}>
              {completed && <BadgePill label={(row ? row.date === props.data?.time.date : task.completedToday) ? "Completed today" : "Completed"} tone="success" />}
              {row?.completed === null && <BadgePill label="Completion history unknown" />}
              {row?.date && row.date > (props.data?.time.date ?? "") && <BadgePill label="Scheduled · unavailable until that day" />}
              {row?.overdue && <BadgePill label="Overdue" />}
              {!task.active && <BadgePill label="Inactive" />}
              {props.busy === task.taskId && <UiText variant="caption" accessibilityLiveRegion="polite">Updating task…</UiText>}
            </View>
          </View>
            <MaterialCommunityIcons name={expanded ? "chevron-up" : "chevron-right"} size={ui.size.smallIcon} color={ui.colors.secondaryText} accessible={false} />
          </UiPressable>
        </View>
        {checkIns && progress && occurrence && <>
          <UiText variant="caption" accessibilityLiveRegion="polite">
            {progress.total
              ? progress.completed + "/" + progress.total + " completed"
              : "Saved check-ins"}
          </UiText>
          {checkIns.map(check => {
            const unavailable = !dailyCheckInsEnabled || !check.canComplete || props.busy !== null || props.loading || !!props.loadError || !!props.calendar?.error || !!props.calendar?.loading;
            return <UiPressable key={check.occurrenceId} accessibilityRole="button"
              accessibilityLabel={`${task.title}, ${formatTime(check.time)}, ${check.completedAt ? "completed" : "check in"}`}
              accessibilityState={{ disabled: unavailable, checked: !!check.completedAt }} disabled={unavailable} style={styles.action}
              onPress={() => props.onComplete(task, { ...occurrence, occurrenceId: check.occurrenceId, occurrenceTime: check.time,
                completed: false, reason: null, canComplete: true })}>
              <UiText variant="label">{formatTime(check.time)} · {check.completedAt ? "Completed" : check.canComplete && dailyCheckInsEnabled ? "Check in" : row?.date && row.date < (props.data?.time.date ?? "") ? "Check-in closed" : "Unavailable"}</UiText>
            </UiPressable>;
          })}
        </>}
        {expanded && <>
          {!!task.description && <UiText variant="caption" style={styles.secondary}>{task.description}</UiText>}
          {task.repeatType === "NONE" && !!task.startDate && <UiText variant="caption" style={styles.secondary}>Due: {formatDate(task.startDate, { year: true })}</UiText>}
          {task.repeatType !== "NONE" && <UiText variant="caption" style={styles.secondary}>Streak {task.currentStreak} · best {task.bestStreak}</UiText>}
        <View style={styles.actions}>
          <UiPressable accessibilityRole="button" accessibilityLabel={`Edit ${task.title}`} accessibilityState={{ disabled: props.busy !== null }}
            disabled={props.busy !== null} onPress={() => props.onEdit(task)} style={[styles.action, props.busy !== null && styles.disabled]}>
            <MaterialCommunityIcons name="pencil-outline" color={props.busy !== null ? ui.colors.disabledText : ui.colors.secondaryText} size={ui.size.smallIcon} accessible={false} aria-hidden />
            <UiText variant="label" style={props.busy !== null ? styles.disabledText : styles.secondary}>Edit</UiText>
          </UiPressable>
          <UiPressable accessibilityRole="button" accessibilityLabel={`Archive ${task.title}`} accessibilityState={{ disabled: props.busy !== null }}
            disabled={props.busy !== null} onPress={() => props.onArchive(task)} style={[styles.action, props.busy !== null && styles.disabled]}>
            <MaterialCommunityIcons name="archive-outline" color={props.busy !== null ? ui.colors.disabledText : ui.colors.danger} size={ui.size.smallIcon} accessible={false} aria-hidden />
            <UiText variant="label" style={props.busy !== null ? styles.disabledText : styles.error}>Archive</UiText>
          </UiPressable>
        </View>
        </>}
      </>}
    </View>;
  }
  const calendar = props.calendar;
  function daySection(day: string, title: string) {
    if (!props.data) return null;
    const rows = questsOnDay(props.data, calendar?.data ?? null, day);
    return <SurfaceCard key={day} framed style={styles.list}>
      <SectionHeader title={title} subtitle={formatDate(day, { year: true })}
        trailing={<UiText variant="caption">{rows.length} task{rows.length === 1 ? "" : "s"}</UiText>} />
      {rows.map(row => renderTask(row.task, row))}
      {!rows.length && <EmptyState title={`No tasks ${title === "Today" ? "for today" : title === "Tomorrow" ? "for tomorrow" : "on this day"}.`}
        description="Your other tasks are available in All." />}
    </SurfaceCard>;
  }
  return <ScreenShell keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" keyboardSafe testID="tasks-page"
    overlay={props.renderCreateEditor({ visible: creating, onClose: () => setCreating(false) })}>
    <View style={styles.titleBlock}>
      <View style={styles.header}>
      <View style={styles.heading}>
        <UiText variant="display" accessibilityRole="header" aria-level={1}>Tasks</UiText>
      </View>
      <IconUtilityButton icon="plus" variant="primary" accessibilityLabel="New Quest" accessibilityHint="Opens quest creation"
        accessibilityState={{ expanded: creating }} onPress={() => setCreating(true)} />
      </View>
      <UiText variant="caption" style={styles.secondary}>Turn small steps into a stronger you.</UiText>
    </View>
    {!!props.reminderNotice && <GameNotice title="Reminder status" message={props.reminderNotice} variant="info" />}
    {!!props.completionError && <GameNotice title="Task not completed" message={props.completionError} variant="error" />}
    {!!props.loadError && <GameNotice title="Tasks unavailable" message={props.loadError} variant="error" style={styles.notice}>
      <LifeButton tone="parchment" variant="secondary" title="Refresh tasks" onPress={props.onRetry} disabled={props.loading} />
    </GameNotice>}
    {calendar && <View style={styles.filters}>{(["List", "Calendar"] as const).map(mode => <FilterChip key={mode} label={mode}
      selected={calendar.mode === mode} onPress={() => calendar.onMode(mode)} style={styles.segment} />)}</View>}
    <View style={styles.schedule}>
      {calendar?.mode !== "Calendar" && <View style={styles.filters}>{(["Today", "Upcoming", "All"] as TaskView[]).map(view =>
        <FilterChip key={view} label={view} style={styles.segment} selected={props.view === view} onPress={() => props.onView(view)} />)}</View>}
      {props.data && <View style={styles.summary}>
        <UiText variant="caption">{formatDate(props.data.time.date, { timeZone: props.data.time.timeZone })}</UiText>
        <UiText variant="caption" style={styles.secondary}>{props.data.summary.dueToday} due · {props.data.summary.completedToday} completed</UiText>
      </View>}
    </View>
    {props.loading && <View accessibilityLiveRegion="polite" style={styles.loading}>
      <ActivityIndicator color={ui.colors.primary} accessibilityLabel="Loading tasks" />
      <UiText variant="caption" style={styles.secondary}>{props.data ? "Refreshing your schedule…" : "Loading your schedule…"}</UiText>
    </View>}
    {!!calendar?.error && <GameNotice title={calendar.unavailable ? "Calendar update required" : "Calendar unavailable"} message={calendar.error} variant="info">
      <LifeButton tone="parchment" variant="secondary" title="Retry calendar" disabled={calendar.loading} onPress={() => void calendar.refresh(true)} />
    </GameNotice>}
    {calendar?.loading && <View accessibilityLiveRegion="polite" style={styles.loading}><ActivityIndicator accessibilityLabel="Loading calendar" color={ui.colors.primary} /><UiText variant="caption">Loading all calendar pages…</UiText></View>}
    {props.data && calendar && (calendar.mode === "Calendar" ? <>
      <SurfaceCard framed><TaskCalendar month={calendar.month} selectedDate={calendar.selectedDate} today={props.data.time.date}
        data={calendar.data} onMonth={calendar.onMonth} onSelect={calendar.onSelect} /></SurfaceCard>
      {calendar.data && daySection(calendar.selectedDate, "Selected day")}
    </> : props.view === "Today" ? <>
      {!calendar.data && <UiText variant="caption" style={styles.secondary}>Today uses server availability. Tomorrow previews the saved schedule; future tasks cannot be completed.</UiText>}
      {daySection(props.data.time.date, "Today")}
      {daySection(shiftDay(props.data.time.date, 1), "Tomorrow")}
    </> : null)}
    {props.data && calendar?.mode !== "Calendar" && (!calendar || props.view !== "Today") && <SurfaceCard framed style={styles.list}>
      <SectionHeader title={props.view === "Today" ? "Today's tasks" : props.view === "Upcoming" ? "Upcoming tasks" : "All tasks"}
        subtitle={props.view === "Upcoming" ? "Next available occurrence of each task." : undefined}
        trailing={<UiText variant="caption" style={styles.secondary}>{tasks.length} task{tasks.length === 1 ? "" : "s"}</UiText>} />
      {tasks.map(task => renderTask(task))}
      {!props.loading && tasks.length === 0 && <EmptyState
        title={props.view === "Today" ? "Nothing scheduled for today." : props.view === "Upcoming" ? "No upcoming tasks." : "No tasks yet."}
        description={props.view === "All" ? "Add a task to take your next step." : "Check All for your other tasks, or add something new."}
        action={<LifeButton tone="parchment" title="Add a task" onPress={() => setCreating(true)} />} />}
    </SurfaceCard>}
  </ScreenShell>;
}

const styles = StyleSheet.create({
  titleBlock: { gap: ui.spacing.xs },
  header: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: ui.spacing.md },
  heading: { flexGrow: 1, flexShrink: 1, gap: ui.spacing.xs },
  onPrimary: { color: ui.colors.onPrimary },
  secondary: { color: ui.colors.secondaryText },
  error: { color: ui.colors.danger },
  notice: { gap: ui.spacing.md },
  filters: { alignSelf: "flex-start", flexDirection: "row", flexWrap: "wrap", gap: ui.spacing.xs, paddingVertical: 4 },
  segment: { paddingHorizontal: 16 },
  schedule: { gap: ui.spacing.sm },
  summary: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", gap: ui.spacing.xs },
  loading: { flexDirection: "row", alignItems: "center", gap: ui.spacing.sm },
  list: { gap: 0, padding: 14 },
  task: { gap: ui.spacing.xs, paddingVertical: 8, borderBottomWidth: 1, borderColor: ui.colors.border, backgroundColor: "transparent" },
  completed: { borderColor: ui.colors.border },
  row: { flexDirection: "row", alignItems: "center", gap: ui.spacing.sm },
  disclosure: { flex: 1, flexDirection: "row", alignItems: "center", gap: ui.spacing.xs },
  copy: { flex: 1, minWidth: 0, gap: 1 },
  taskTitle: { color: ui.colors.text },
  complete: { minWidth: 44, minHeight: 44, alignItems: "center" },
  check: { width: 27, height: 27, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: ui.colors.controlBorder, borderRadius: 5, backgroundColor: ui.colors.surface },
  completeDone: { backgroundColor: ui.colors.primary, borderColor: ui.colors.primary },
  disabled: { backgroundColor: ui.colors.disabled, borderColor: ui.colors.disabled },
  disabledText: { color: ui.colors.disabledText },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: ui.spacing.xs },
  actions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: ui.spacing.sm, borderTopWidth: 1, borderTopColor: ui.colors.divider },
  action: { flexDirection: "row", alignItems: "center", gap: ui.spacing.xs, paddingHorizontal: ui.spacing.sm, borderRadius: ui.radius.md },
});
