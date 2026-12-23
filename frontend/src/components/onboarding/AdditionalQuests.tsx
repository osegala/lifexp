import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { AdventureDraft, QuestDraft } from "../../onboarding/adventure";
import { TASK_SIZE_OPTIONS } from "../../tasks/scheduling";
import { uiTheme as ui } from "../../theme/theme";
import { SecondaryButton } from "../ui/Buttons";
import { SurfaceCard, UiText } from "../ui/Primitives";
import { QuestFields } from "./StarterQuests";

export default function AdditionalQuests({ draft, disabled, onChange, onAdd, onRemove }: {
  draft: AdventureDraft; disabled: boolean; onChange(id: string, patch: Partial<QuestDraft>): void;
  onAdd(): string; onRemove(id: string): void;
}) {
  const quests = draft.quests.filter(q => q.selected), additional = quests.slice(1);
  const [editing, setEditing] = useState<string | null>(null);
  // A newly added blank draft is immediately durable and stays editable after interruption.
  const current = additional.find(q => q.id === editing) ?? additional.find(q => !q.title.trim());
  return <View style={styles.list}>
    <SurfaceCard style={styles.summary}><UiText variant="caption" style={styles.secondary}>YOUR FIRST QUEST</UiText>
      <UiText variant="label">{quests[0]?.title}</UiText></SurfaceCard>
    {!additional.length && <UiText style={styles.secondary}>Have another small goal in mind? Add up to two more quests, or return with just your first.</UiText>}
    {additional.map(quest => <SurfaceCard key={quest.id} style={styles.summary}>
      <UiText variant="label">{quest.title.trim() || "Name your new quest"}</UiText>
      <UiText variant="caption" style={styles.secondary}>{quest.repeatType === "DAILY" ? "Daily" : "One-time"} · {TASK_SIZE_OPTIONS.find(size => size.value === quest.taskSize)?.label}</UiText>
      <View style={styles.actions}>
        <SecondaryButton title={current?.id === quest.id ? "Editing" : "Edit"} accessibilityLabel={`Edit ${quest.title || "new quest"}`} disabled={disabled || current?.id === quest.id}
          onPress={() => setEditing(quest.id)} style={styles.action} />
        <SecondaryButton title="Remove" accessibilityLabel={`Remove ${quest.title || "new quest"}`} disabled={disabled}
          onPress={() => { setEditing(null); onRemove(quest.id); }} style={styles.action} />
      </View>
    </SurfaceCard>)}
    {current && <SurfaceCard framed style={styles.editor}><QuestFields quest={current} disabled={disabled}
      onChange={patch => { setEditing(current.id); onChange(current.id, patch); }} /></SurfaceCard>}
    <SecondaryButton title="Add a Quest" disabled={disabled || quests.length >= 3 || draft.quests.length >= 8 || quests.some(q => !q.title.trim())}
      onPress={() => setEditing(onAdd())} />
    <UiText variant="caption" accessibilityLiveRegion="polite" style={styles.secondary}>{quests.length} of 3 quests · Edits are saved on this device. You can change quests later.</UiText>
  </View>;
}
const styles = StyleSheet.create({
  list: { gap: 12 }, summary: { gap: 8 }, editor: { padding: 16 },
  secondary: { color: ui.colors.secondaryText }, actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  action: { flexGrow: 1, flexBasis: 100 },
});
