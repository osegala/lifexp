import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { TaskCalendarResponse } from "../types";
import { calendarDays, monthWindow, shiftMonth, validDay } from "../tasks/calendar";
import { formatDate } from "../utils/dateFormat";
import { uiTheme as ui } from "../theme/theme";
import { UiPressable, UiText } from "./ui/Primitives";

export default function TaskCalendar({ month, selectedDate, today, data, onMonth, onSelect }: {
  month: string; selectedDate: string; today: string; data: TaskCalendarResponse | null;
  onMonth: (day: string) => void; onSelect: (day: string) => void;
}) {
  const [width, setWidth] = useState(308);
  const days = calendarDays(monthWindow(month).from);
  const firstWeekday = new Date(`${days[0]}T00:00:00Z`).getUTCDay();
  const weekdayLabels = ["S", "M", "T", "W", "T", "F", "S"];
  return <View style={styles.calendar} onLayout={event => setWidth(Math.max(308, event.nativeEvent.layout.width))}>
    <View style={styles.navigation}>
      <UiText variant="section" accessibilityRole="header" style={styles.month}>{new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month.slice(0, 7)}-01T12:00:00Z`))}</UiText>
      {([-1, 1] as const).map(direction => {
        const next = shiftMonth(month, direction), disabled = !validDay(next) || !validDay(monthWindow(next).to);
        return <UiPressable key={direction} accessibilityRole="button" accessibilityLabel={direction < 0 ? "Previous month" : "Next month"}
          disabled={disabled} accessibilityState={{ disabled }} onPress={() => onMonth(next)} style={styles.arrow}>
          <UiText variant="label">{direction < 0 ? "‹" : "›"}</UiText>
        </UiPressable>;
      })}
    </View>
    <ScrollView horizontal showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.gridContainer} accessibilityLabel="Month calendar. Swipe sideways if needed on a narrow screen.">
      <View style={[styles.grid, { width }]}>
        {Array.from({ length: 7 }, (_, index) => <View key={index} style={styles.cell}><UiText variant="caption" accessible={false}>{weekdayLabels[(firstWeekday + index) % 7]}</UiText></View>)}
        {days.map(day => {
          const rows = data?.occurrences.filter(row => row.occurrenceDate === day) ?? [];
          const completed = rows.filter(row => row.completed === true).length, unknown = rows.some(row => row.completed === null);
          const selected = day === selectedDate;
          return <UiPressable key={day} accessibilityRole="button" accessibilityLabel={`${formatDate(day, { year: true })}${day === today ? ", today" : ""}, ${data ? `${rows.length} tasks, ${completed} completed${unknown ? ", completion history unknown" : ""}` : "schedule not loaded"}`}
            accessibilityState={{ selected }} feedback="selection" onPress={() => onSelect(day)} style={[styles.cell, styles.day, selected && styles.selected]}>
            <UiText variant="label" style={[day.slice(0, 7) !== month.slice(0, 7) && styles.secondary, selected && styles.selectedText]}>{Number(day.slice(8))}</UiText>
            <UiText variant="caption" style={selected && styles.selectedText} accessible={false}>{rows.length ? `${completed ? "✓" : "•"}${unknown ? " ?" : ""}` : " "}</UiText>
          </UiPressable>;
        })}
      </View>
    </ScrollView>
    <UiText variant="caption" style={styles.secondary}>• Scheduled · ✓ Completed · ? History unknown</UiText>
    <UiText variant="caption" style={styles.secondary}>Current schedule with confirmed completions; earlier schedule edits may not be represented.</UiText>
  </View>;
}
const styles = StyleSheet.create({
  calendar: { gap: ui.spacing.sm }, navigation: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  arrow: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: ui.colors.controlBorder, borderRadius: 8 },
  month: { flexGrow: 1, flexShrink: 1 }, gridContainer: { flexGrow: 1 },
  grid: { minWidth: 308, flexDirection: "row", flexWrap: "wrap" },
  cell: { width: `${100 / 7}%`, minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  day: { minHeight: 56, borderRadius: 8, borderWidth: 1, borderColor: ui.colors.border },
  selected: { backgroundColor: ui.colors.primary, borderColor: ui.colors.primary }, selectedText: { color: ui.colors.onPrimary },
  secondary: { color: ui.colors.secondaryText },
});
