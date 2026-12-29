import GameNotice from "./ui/GameNotice";
import { useRef, useState } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { apiError } from "../api/client";
import { colors, radius, spacing, uiTheme as ui } from "../theme/theme";
import type { Task, TaskSize, TasksResponse } from "../types";
import { DAY_NAMES, TASK_SIZE_OPTIONS, WEEKDAYS, multipleDailyOccurrencesEnabled, recurringEndDatesEnabled, type TaskInput } from "../tasks/scheduling";
import ButtonSurface, { buttonHitArea } from "./ui/ButtonSurface";
import LifeInput from "./LifeInput";
import ScheduleInput from "./ScheduleInput";
import { formatDate, formatTime } from "../utils/dateFormat";
import { UiPressable } from "./ui/Primitives";
import { useTaskReminder } from "../notifications/useTaskReminder";
import { REMINDER_OPTIONS, reminderTiming, validClock } from "../notifications/model";
import TaskCreateModal, { type TaskCreationPresentation } from "./TaskCreateModal";

type RepeatChoice = Task["repeatType"] | "CUSTOM";
const REPEAT_OPTIONS: { value: RepeatChoice; label: string }[] = [
  { value: "NONE", label: "Never" }, { value: "DAILY", label: "Daily" },
  { value: "WEEKLY", label: "Weekly" }, { value: "MONTHLY", label: "Monthly" },
  { value: "CUSTOM", label: "Custom weekdays" },
];

export default function TaskEditor({ task, time, capabilities, disabled, onSave, onCancel, onReminderNotice, suggestions, onBusyChange, creationModal, tone = "legacy" }: {
  tone?: "legacy" | "parchment";
  task?: Task;
  time?: TasksResponse["time"];
  capabilities?: TasksResponse["capabilities"];
  disabled: boolean;
  onSave: (input: TaskInput, savedTaskId?: string, clientRequestId?: string) => Promise<string | void>;
  onCancel?: () => void;
  onReminderNotice?: (message: string) => void;
  suggestions?: readonly string[];
  onBusyChange?: (busy: boolean) => void;
  creationModal?: TaskCreationPresentation;
}) {
  const styles = tone === "parchment" ? parchmentStyles : legacyStyles;
  const Action = tone === "parchment" ? UiPressable : Pressable;
  const selectionFeedback = tone === "parchment" ? { feedback: "selection" as const } : {};
  const buttonFeedback = tone === "parchment" ? { feedback: "button" as const } : {};
  const inputAppearance = tone === "parchment" ? { tone: "parchment" as const, style: parchmentStyles.input, placeholderTextColor: ui.colors.subduedText } : {};
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [taskSize, setTaskSize] = useState<TaskSize>(task?.taskSize ?? "NORMAL");
  const [repeat, setRepeat] = useState<RepeatChoice>(task?.repeatType === "WEEKLY" && task.repeatDays.length > 1 ? "CUSTOM" : task?.repeatType ?? "NONE");
  const [days, setDays] = useState(task?.repeatDays ?? []);
  const [startDate, setStartDate] = useState(task?.startDate ?? "");
  const [endDate, setEndDate] = useState(task?.endDate ?? "");
  const [dueTime, setDueTime] = useState(task?.dueTime ?? "");
  const [dailyTimes, setDailyTimes] = useState<string[]>(task?.dailyTimes ?? []);
  const savedDailyTimes = useRef(task?.dailyTimes);
  const canSetDailyTimes = multipleDailyOccurrencesEnabled(capabilities);
  const timed = canSetDailyTimes && repeat !== "NONE" && dailyTimes.length > 0;
  const [scheduleOpen, setScheduleOpen] = useState(!!task);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const savedTaskId = useRef<string | undefined>(task?.taskId);
  const createAttempt = useRef<{ id: string; startDate: string | null } | null>(null);
  const savedEndDate = useRef(task?.endDate);
  const reminder = useTaskReminder(task?.taskId);
  const canSetEnd = recurringEndDatesEnabled(capabilities);
  const readOnlySchedule = (!canSetEnd && !!(savedEndDate.current || endDate)) || (!canSetDailyTimes && !!savedDailyTimes.current);
  const locked = disabled || saving || readOnlySchedule;

  function selectRepeat(value: RepeatChoice) {
    setRepeat(value);
    if (value === "NONE") { setEndDate(""); setDailyTimes([]); }
    if (value === "WEEKLY") setDays([days[0] ?? time?.weekday ?? "MON"]);
    else if (value !== "CUSTOM") setDays([]);
    if (value === "MONTHLY" && !startDate) setStartDate(time?.date ?? "");
  }

  async function save() {
    if (locked || savingRef.current) return;
    Keyboard.dismiss();
    const date = startDate.trim();
    const times = timed ? dailyTimes.map(value => value.trim()).sort() : [];
    if (timed && (times.length < 2 || new Set(times).size !== times.length || times.some(time => !validClock(time)))) {
      return setError("Enter at least two distinct check-in times.");
    }
    if (timed && reminder.choice === "CUSTOM") return setError("Choose a reminder offset or No reminder for daily check-ins.");
    const clock = timed ? times[0] : dueTime.trim();
    const end = !canSetEnd || repeat === "NONE" ? "" : endDate.trim();
    if (!title.trim()) return setError("Enter a task title.");
    if ((repeat === "WEEKLY" || repeat === "CUSTOM") && !days.length) return setError("Choose at least one weekday.");
    if (repeat === "MONTHLY" && !date) return setError("Choose a start date for the monthly task.");
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1900-01-01" || date > "9998-12-31"
      || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) return setError("Enter a valid date, such as Oct 20, 2026.");
    if (clock && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)) return setError("Enter a valid time, such as 9:00 AM.");
    if (end && (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end < "1900-01-01" || end > "9998-12-31"
      || !Number.isFinite(Date.parse(`${end}T00:00:00Z`))
      || new Date(`${end}T00:00:00Z`).toISOString().slice(0, 10) !== end)) return setError("Enter a valid end date.");
    const created = end && !date && task?.createdAt ? new Date(task.createdAt) : undefined;
    const parts = created && Number.isFinite(created.getTime()) && time?.timeZone
      ? new Intl.DateTimeFormat("en-US", { timeZone: time.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(created) : [];
    const part = (type: string) => parts.find(value => value.type === type)?.value;
    const createdDay = parts.length ? `${part("year")}-${part("month")}-${part("day")}` : undefined;
    const recurrenceStart = date || createdDay || time?.date;
    if (end && (!recurrenceStart || end < recurrenceStart)) return setError("The end date must be on or after the start date.");
    if (reminder.loading || reminder.error) return setError("Load the saved reminder before saving. Use Retry reminders below.");
    try { reminderTiming(reminder.choice, reminder.clock, clock); } catch (failure) { return setError((failure as Error).message); }
    savingRef.current = true;
    setSaving(true);
    onBusyChange?.(true);
    setError("");
    let taskSaved = false;
    let creationConfirmed = false;
    try {
      if (timed && !task && !savedTaskId.current && !createAttempt.current) {
        createAttempt.current = { id: "timed-" + Date.now() + "-" + Math.random().toString(36).slice(2), startDate: date || time?.date || null };
      }
      const input: TaskInput = { title: title.trim(), description: description.trim() || null, taskSize,
        repeatType: repeat === "CUSTOM" ? "WEEKLY" : repeat,
        repeatDays: repeat === "WEEKLY" || repeat === "CUSTOM" ? WEEKDAYS.filter(day => days.includes(day)) : [],
        // Pin the default local day for timed creates so a lost-response retry is identical.
        startDate: date || createAttempt.current?.startDate || (!task && end ? time?.date : null),
        ...(canSetEnd && (end || savedEndDate.current) ? { endDate: end || null } : {}),
        dueTime: timed ? null : clock || null,
        ...(canSetDailyTimes && (timed || savedDailyTimes.current) ? { dailyTimes: timed ? times : null } : {})
      };
      const id = await onSave(input, savedTaskId.current, createAttempt.current?.id);
      if (creationModal && !id) throw new Error("Could not confirm the saved quest. Your draft is still here.");
      savedTaskId.current = id || savedTaskId.current;
      createAttempt.current = null;
      if (!task && (end || timed) && !date) setStartDate(input.startDate ?? "");
      savedEndDate.current = end || null;
      savedDailyTimes.current = timed ? times : undefined;
      taskSaved = true;
      if (savedTaskId.current) {
        const message = await reminder.save(savedTaskId.current, clock);
        // Keep permission status visible when the edit form closes after saving.
        if ((task || creationModal) && message) onReminderNotice?.(message);
      }
      if (task) onCancel?.();
      if (!task) {
        setTitle(""); setDescription(""); setTaskSize("NORMAL"); setRepeat("NONE");
        setDays([]); setStartDate(""); setEndDate(""); setDueTime(""); setDailyTimes([]); savedDailyTimes.current = undefined; setScheduleOpen(false);
        savedTaskId.current = undefined; createAttempt.current = null; reminder.reset();
        creationConfirmed = true;
      }
    } catch (failure) {
      setError(taskSaved ? "The task was saved, but its reminder could not be saved. Retry; this will not create another task." : apiError(failure, "Could not save the task. Your changes are still here.").message);
    } finally {
      savingRef.current = false;
      setSaving(false);
      onBusyChange?.(false);
    }
    if (creationConfirmed) creationModal?.onClose();
  }

  const form = <View style={styles.form}>
    {!creationModal && <Text accessibilityRole="header" aria-level={2} style={styles.heading}>{task ? "Edit task" : "Add a task"}</Text>}
    {readOnlySchedule && <GameNotice title="Saved schedule" message="Editing this repeating task is unavailable in this version. You can still view or archive it." variant="info" />}
    {suggestions && <View style={styles.options}>{suggestions.map(suggestion => <Action key={suggestion} {...selectionFeedback}
      accessibilityRole="button" accessibilityLabel={`Use suggestion: ${suggestion}`} accessibilityState={{ disabled: locked }}
      disabled={locked} onPress={() => setTitle(suggestion)} style={styles.chip}>
      <Text style={styles.chipText}>{suggestion}</Text>
    </Action>)}</View>}
    <Text style={styles.label}>Task title</Text>
    <LifeInput {...inputAppearance} accessibilityLabel="Task title" placeholder="What will you do?" maxLength={200} value={title} onChangeText={setTitle} editable={!locked} />
    {tone === "parchment" && <Text style={styles.label}>Description (optional)</Text>}
    <LifeInput {...inputAppearance} accessibilityLabel="Description (optional)" placeholder="Description (optional)" maxLength={2000} value={description} onChangeText={setDescription} editable={!locked} />
    <Text style={styles.label}>Task size</Text>
    <View style={styles.options}>{TASK_SIZE_OPTIONS.map(option => <Action key={option.value} {...selectionFeedback} accessibilityRole="button"
      accessibilityLabel={`${option.label}, ${option.xp} XP`} accessibilityState={{ selected: taskSize === option.value, disabled: locked }}
      aria-pressed={tone === "parchment" ? taskSize === option.value : undefined}
      disabled={locked} onPress={() => setTaskSize(option.value)} style={[styles.sizeChip, taskSize === option.value && styles.selected]}>
      <Text style={[styles.chipText, taskSize === option.value && styles.selectedText]}>{option.label}</Text>
      <Text style={[styles.reward, taskSize === option.value && styles.selectedText]}>+{option.xp} XP</Text>
    </Action>)}</View>
    <Action {...selectionFeedback} accessibilityRole="button" accessibilityLabel="Schedule options" accessibilityState={{ expanded: scheduleOpen, disabled: locked }}
      disabled={locked} onPress={() => setScheduleOpen(value => !value)} style={styles.chip}>
      <Text style={styles.chipText}>Schedule · {REPEAT_OPTIONS.find(option => option.value === repeat)?.label}{dueTime ? ` · ${formatTime(dueTime)}` : ""} {scheduleOpen ? "−" : "+"}</Text>
    </Action>
    {scheduleOpen && <>
    <Text style={styles.label}>Repeat</Text>
    <View style={styles.options}>{REPEAT_OPTIONS.filter(option => option.value !== "NONE" || !(task?.everHadDailyTimes || savedDailyTimes.current)).map(option => <Action key={option.value} {...selectionFeedback} accessibilityRole="button"
      accessibilityLabel={`Repeat: ${option.label}`} accessibilityState={{ selected: repeat === option.value, disabled: locked }} disabled={locked}
      aria-pressed={tone === "parchment" ? repeat === option.value : undefined}
      onPress={() => selectRepeat(option.value)} style={[styles.chip, repeat === option.value && styles.selected]}>
      <Text style={[styles.chipText, repeat === option.value && styles.selectedText]}>{option.label}</Text>
    </Action>)}</View>
    {(repeat === "WEEKLY" || repeat === "CUSTOM") && <View style={styles.options}>{WEEKDAYS.map((day, index) => <Action key={day} {...selectionFeedback}
      accessibilityRole="checkbox" accessibilityLabel={DAY_NAMES[index]} accessibilityState={{ checked: days.includes(day), disabled: locked }} disabled={locked}
      aria-checked={tone === "parchment" ? days.includes(day) : undefined}
      onPress={() => setDays(current => repeat === "WEEKLY" ? [day] : current.includes(day) ? current.filter(value => value !== day) : [...current, day])}
      style={[styles.chip, days.includes(day) && styles.selected]}>
      <Text style={[styles.chipText, days.includes(day) && styles.selectedText]}>{DAY_NAMES[index].slice(0, 3)}</Text>
    </Action>)}</View>}
    {repeat === "NONE" && <>
      <Text style={styles.label}>Start date (separate field unavailable)</Text>
      <ScheduleInput kind="date" {...inputAppearance} accessibilityLabel="Separate start date, unavailable until scheduling update" value="" onChangeText={() => {}} placeholder="Not available yet" editable={false} />
    </>}
    <Text style={styles.label}>{repeat === "NONE" ? "Due date (optional)" : repeat === "MONTHLY" ? "Start date" : "Start date (optional)"}</Text>
    <ScheduleInput kind="date" {...inputAppearance} accessibilityLabel={repeat === "NONE" ? "Due date, optional" : "Start date"} placeholder={time?.date ? formatDate(time.date, { year: true }) : "Oct 20, 2026"}
      value={startDate} onChangeText={setStartDate} autoCapitalize="none" autoCorrect={false} editable={!locked} />
    <Text style={styles.hint}>{repeat === "MONTHLY" ? " Shorter months use their last day, then return to the original day." : repeat !== "NONE" ? " Leave blank to start today." : " Leave blank for an unscheduled task. This existing date also controls earliest availability; saved dates keep their original meaning."}</Text>
    {repeat !== "NONE" && <>
      <Text style={styles.label}>Due date (separate field unavailable)</Text>
      <ScheduleInput kind="date" {...inputAppearance} accessibilityLabel="Separate due date, unavailable until scheduling update" value="" onChangeText={() => {}} placeholder="Not available yet" editable={false} />
    </>}
    {canSetEnd && repeat !== "NONE" && <>
      <Text style={styles.label}>Repeat until (optional)</Text>
      <ScheduleInput kind="date" {...inputAppearance} accessibilityLabel="Repeat end date, optional" placeholder="Never ends"
        value={endDate} onChangeText={setEndDate} autoCapitalize="none" autoCorrect={false} editable={!locked} />
      <Text style={styles.hint}>Leave blank to keep repeating. The selected day is included; past completions stay saved.</Text>
    </>}
    {!canSetEnd && repeat !== "NONE" && <>
      <Text style={styles.label}>Recurrence end date (unavailable)</Text>
      <ScheduleInput kind="date" {...inputAppearance} accessibilityLabel="Recurrence end date, unavailable until notification scheduling update"
        value={endDate} onChangeText={() => {}} placeholder="Not available yet" editable={false} />
      <Text style={styles.hint}>This app and server must both support repeat end dates before you can save them.</Text>
    </>}
    {canSetDailyTimes && repeat !== "NONE" && <>
      <Text style={styles.label} accessibilityRole="header">Repeat throughout the day</Text>
      <Text style={styles.hint}>Add 2 to 8 check-ins. The first completed check-in earns the task’s daily reward.</Text>
      {dailyTimes.map((value, index) => <View key={index} style={styles.options}>
        <ScheduleInput kind="time" {...inputAppearance} accessibilityLabel={`Check-in time ${index + 1}`} value={value} editable={!locked}
          onChangeText={time => setDailyTimes(times => times.map((old, i) => i === index ? time : old))} placeholder="9:00 AM" />
        <Action accessibilityRole="button" accessibilityLabel={`Remove check-in time ${index + 1}`} disabled={locked}
          onPress={() => setDailyTimes(times => times.filter((_, i) => i !== index))} style={styles.chip}>
          <Text style={styles.chipText}>Remove</Text>
        </Action>
      </View>)}
      <Action accessibilityRole="button" disabled={locked || dailyTimes.length >= 8} onPress={() => {
        if (!dailyTimes.length && reminder.choice === "CUSTOM") reminder.setChoice("NONE");
        setDailyTimes(times => times.length ? [...times, ""] : [dueTime, ""]);
      }} style={styles.chip}><Text style={styles.chipText}>Add check-in time</Text></Action>
    </>}
    {!timed && <><Text style={styles.label}>Due time (optional)</Text>
    <ScheduleInput kind="time" {...inputAppearance} accessibilityLabel="Due time, optional" placeholder="9:00 AM" value={dueTime} onChangeText={setDueTime}
      autoCapitalize="none" autoCorrect={false} editable={!locked} /></>}
    <Text style={styles.hint}>Times use {time?.timeZone ?? "your profile timezone"}. Complete anytime on a scheduled day.</Text>
    <Text style={styles.label}>Reminder</Text>
    <View style={styles.options}>{REMINDER_OPTIONS.filter(option => !timed || option.value !== "CUSTOM").map(option => <Action key={option.value} {...selectionFeedback} accessibilityRole="button"
      accessibilityLabel={`Reminder: ${option.label}`} accessibilityState={{ selected: reminder.choice === option.value, disabled: locked || reminder.loading || !!reminder.error }}
      aria-pressed={tone === "parchment" ? reminder.choice === option.value : undefined}
      disabled={locked || reminder.loading || !!reminder.error} onPress={() => reminder.setChoice(option.value)} style={[styles.chip, reminder.choice === option.value && styles.selected]}>
      <Text style={[styles.chipText, reminder.choice === option.value && styles.selectedText]}>{option.label}</Text>
    </Action>)}</View>
    {reminder.choice === "CUSTOM" && <><Text style={styles.label}>Reminder time</Text>
      <ScheduleInput kind="time" {...inputAppearance} accessibilityLabel="Reminder time" value={reminder.clock} onChangeText={reminder.setClock} placeholder="8:45 AM" editable={!locked} /></>}
    <Text style={styles.hint}>{timed ? "One reminder per scheduled check-in. " : "Offsets follow the due time and repeat schedule. Without a due time, choose an explicit time. "}Quiet hours suppress reminders; they are not delayed. Notifications also require enabled preferences and device permission.</Text>
    </>}
    {reminder.loading && <Text style={styles.hint}>Loading saved reminder…</Text>}
    {!!reminder.error && <><GameNotice title="Reminder unavailable" message={reminder.error} variant="error" />
      <Action {...buttonFeedback} accessibilityRole="button" onPress={reminder.retry} style={styles.chip}><Text style={styles.chipText}>Retry reminders</Text></Action></>}
    {!!reminder.notice && <GameNotice title="Reminder status" message={reminder.notice} variant="info" />}
    {task && <Text style={styles.hint}>Changing the schedule starts a new task streak. Past completions and your best streak stay saved.</Text>}
    {!!error && <GameNotice title="Task not saved" message={error} variant="error" />}
    <Action {...buttonFeedback} accessibilityRole="button" accessibilityState={{ disabled: locked, busy: saving }} disabled={locked} onPress={() => void save()}
      style={[styles.save, locked && styles.disabled, tone === "parchment" && buttonHitArea]}>
      {tone === "parchment" && <ButtonSurface disabled={locked} />}<Text style={[styles.saveText, tone === "parchment" && locked && parchmentStyles.disabledText]}>{saving ? "Saving…" : task ? "Save changes" : "Add task"}</Text></Action>
    {onCancel && <Action {...buttonFeedback} accessibilityRole="button" accessibilityLabel="Cancel task editing" disabled={disabled || saving} onPress={onCancel} style={styles.chip}>
      <Text style={styles.chipText}>Cancel</Text>
    </Action>}
  </View>;
  // Form state lives above Modal: dismissing/reopening never loses a draft or
  // an already-created task ID retained after a reminder failure.
  return creationModal ? <TaskCreateModal {...creationModal} busy={saving} onClose={() => {
    if (savingRef.current) return;
    Keyboard.dismiss(); creationModal.onClose();
  }}>{form}</TaskCreateModal> : form;
}

const legacyStyles = StyleSheet.create({
  form: { gap: spacing.sm },
  heading: { color: colors.text, fontSize: 18, fontWeight: "700" },
  label: { color: colors.text, fontWeight: "700" },
  options: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center", borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  sizeChip: { minWidth: "30%", minHeight: 48, flexGrow: 1, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.sm },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.mutedText, fontWeight: "700" },
  reward: { color: colors.accent, fontSize: 12 },
  selectedText: { color: colors.background },
  hint: { color: colors.mutedText, fontSize: 13, lineHeight: 19 },
  error: { color: colors.danger },
  save: { minHeight: 48, padding: spacing.sm, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
  saveText: { color: colors.background, fontSize: 16, fontWeight: "700" },
  disabled: { opacity: 0.6 },
});

const parchmentStyles = StyleSheet.create({
  ...legacyStyles,
  form: { gap: ui.spacing.sm },
  heading: { ...ui.type.section, color: ui.colors.text, fontFamily: Platform.select(ui.font.display), marginBottom: ui.spacing.sm },
  label: { ...ui.type.label, color: ui.colors.text, marginTop: ui.spacing.sm },
  options: { flexDirection: "row", flexWrap: "wrap", gap: ui.spacing.sm },
  chip: { minHeight: ui.size.target, minWidth: ui.size.target, justifyContent: "center", alignItems: "center", borderWidth: 1,
    borderColor: ui.colors.controlBorder, backgroundColor: ui.colors.surface, borderRadius: ui.radius.md,
    paddingHorizontal: ui.spacing.sm, paddingVertical: ui.spacing.sm },
  sizeChip: { minWidth: "30%", minHeight: ui.size.target, flexGrow: 1, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderColor: ui.colors.controlBorder, borderRadius: ui.radius.md, padding: ui.spacing.sm },
  selected: { backgroundColor: ui.colors.primary, borderColor: ui.colors.primary },
  chipText: { ...ui.type.label, color: ui.colors.secondaryText, textAlign: "center", flexShrink: 1 },
  reward: { ...ui.type.caption, color: ui.colors.secondaryText },
  selectedText: { color: ui.colors.onPrimary },
  hint: { ...ui.type.caption, color: ui.colors.secondaryText },
  error: { ...ui.type.body, color: ui.colors.danger },
  save: { minHeight: 52, padding: 12, borderRadius: ui.radius.md, backgroundColor: "transparent",
    alignItems: "center", justifyContent: "center", marginTop: ui.spacing.sm },
  saveText: { ...ui.type.label, color: ui.colors.onPrimary, textAlign: "center" },
  disabled: { opacity: 1, backgroundColor: ui.colors.disabled },
  disabledText: { color: ui.colors.text },
  input: { minHeight: ui.size.target, backgroundColor: ui.colors.elevated, color: ui.colors.text,
    borderWidth: 1, borderColor: ui.colors.controlBorder, borderRadius: ui.radius.md, padding: ui.spacing.md,
    ...ui.type.body, fontFamily: Platform.select(ui.font.body) },
});
