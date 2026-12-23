import type { TaskSize } from "../types";

export const GOALS = [
  ["habits", "Build better habits"], ["organized", "Stay organized"],
  ["procrastination", "Stop procrastinating"], ["focus", "Improve my focus"],
  ["motivation", "Feel more motivated"], ["myself", "Make time for myself"], ["other", "Something else"],
] as const;
export const PRIORITIES = [
  ["cleaning", "Cleaning"], ["exercise", "Exercise"], ["studying", "Studying"], ["reading", "Reading"],
  ["sleep", "Better sleep"], ["selfcare", "Self-care"], ["work", "Work"], ["water", "Drinking water"],
  ["organization", "Organization"], ["mindfulness", "Mindfulness"], ["creative", "Creative hobbies"], ["other", "Other"],
] as const;
export type Goal = typeof GOALS[number][0];
export type Priority = typeof PRIORITIES[number][0];
export type StarterQuest = {
  id: string; priority: Priority; title: string; repeatType: "NONE" | "DAILY"; taskSize: TaskSize;
};
const titles: Record<Priority, [string, string]> = {
  cleaning: ["Tidy one area for 5 minutes", "Put away five things"],
  exercise: ["Move your body for 10 minutes", "Take a short stretch break"],
  studying: ["Complete a 10-minute study session", "Review one page of notes"],
  reading: ["Read for 5 minutes", "Choose your next chapter"],
  sleep: ["Begin a short bedtime routine", "Put tomorrow’s essentials by the door"],
  selfcare: ["Take a 5-minute personal break", "Make time for something you enjoy"],
  work: ["Complete one focused work session", "Choose one small next action"],
  water: ["Drink a glass of water", "Fill your water bottle"],
  organization: ["Plan tomorrow’s top priority", "Clear one small space"],
  mindfulness: ["Pause for a quiet minute", "Step outside for a short break"],
  creative: ["Spend 5 minutes on a creative hobby", "Write down one creative idea"],
  other: ["Take one small step toward your goal", "Make 5 minutes for yourself"],
};

/** Selection order is intentional; no randomization, AI, inferred diagnosis or network call. */
export function starterSuggestions(priorities: readonly Priority[]): StarterQuest[] {
  const selected = [...new Set(priorities)].filter(id => Object.hasOwn(titles, id));
  if (!selected.length) return [];
  const entries = selected.slice(0, 4).map(priority => ({ priority, variant: 0 }));
  if (entries.length === 1) entries.push({ priority: entries[0].priority, variant: 1 });
  return entries.map(({ priority, variant }) => ({
    id: `${priority}-${variant}`, priority, title: titles[priority][variant],
    // Daily is always an explicit user choice, never inferred from a priority.
    repeatType: "NONE",
    taskSize: variant === 0 && ["exercise", "studying", "work"].includes(priority) ? "SMALL" : "QUICK",
  }));
}
