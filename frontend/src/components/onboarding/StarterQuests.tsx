import { StyleSheet, View } from "react-native";
import type { AdventureDraft, QuestDraft } from "../../onboarding/adventure";
import { TASK_SIZE_OPTIONS } from "../../tasks/scheduling";
import { useGameFeedback } from "../../context/GameFeedbackContext";
import { uiTheme as ui } from "../../theme/theme";
import LifeInput from "../LifeInput";
import { SecondaryButton } from "../ui/Buttons";
import { FilterChip, SurfaceCard, UiText } from "../ui/Primitives";

/** Both builders use the same supported title/schedule/effort fields as Tasks. No date writes or reward estimates. */
export function QuestFields({ quest, disabled, onChange, guided = false }: {
  quest: QuestDraft; disabled: boolean; guided?: boolean; onChange(patch: Partial<QuestDraft>): void;
}) {
  const feedback = useGameFeedback();
  const select = (patch: Partial<QuestDraft>) => { feedback.setupSelection(); onChange(patch); };
  return <View style={styles.list}>
    <UiText variant="label">{guided ? "1. Name your quest" : "Quest name"}</UiText>
    <LifeInput tone="parchment" accessibilityLabel="Quest name" value={quest.title}
      placeholder="One small, meaningful action" maxLength={200} editable={!disabled} onChangeText={title => onChange({ title })} />
    <UiText variant="label">{guided ? "2. Choose when it repeats" : "Recurrence"}</UiText>
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Quest recurrence">
      {(["NONE", "DAILY"] as const).map(repeatType => <FilterChip key={repeatType} label={repeatType === "NONE" ? "One-time" : "Daily"}
        selected={quest.repeatType === repeatType} disabled={disabled} style={styles.schedule}
        onPress={() => select({ repeatType })} />)}
    </View>
    <UiText variant="caption" style={styles.secondary}>One-time is one goal. Daily creates a fresh occurrence each day.</UiText>
    <UiText variant="label">{guided ? "3. Choose the effort" : "Quest effort"}</UiText>
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Quest effort">{TASK_SIZE_OPTIONS.map(size => <FilterChip key={size.value} label={size.label} style={styles.effort}
      selected={quest.taskSize === size.value} disabled={disabled} onPress={() => select({ taskSize: size.value })} />)}</View>
    {guided && <UiText variant="caption" style={styles.secondary}>Choose a manageable effort. It determines the rewards when you complete the quest.</UiText>}
  </View>;
}
export default function StarterQuests({ draft, disabled, onChange, onMore }: {
  draft: AdventureDraft; disabled: boolean; onChange(id: string, patch: Partial<QuestDraft>): void; onMore(): void;
}) {
  const selected = draft.quests.filter(q => q.selected), first = selected[0];
  return <View style={styles.list}>
    {first && <SurfaceCard framed style={styles.card}>
      <QuestFields quest={first} disabled={disabled} guided onChange={patch => onChange(first.id, patch)} />
    </SurfaceCard>}
    {selected.length > 1 && <UiText variant="caption" accessibilityLiveRegion="polite" style={styles.secondary}>
      {selected.length - 1} additional {selected.length === 2 ? "quest" : "quests"} saved in your draft.
    </UiText>}
    <UiText variant="caption" style={styles.optional}>OPTIONAL</UiText>
    <SecondaryButton title="Create More Quests" disabled={disabled} onPress={onMore} />
    <UiText variant="caption" style={styles.secondary}>One quest is enough. Nothing is saved to an account yet.</UiText>
  </View>;
}
const styles = StyleSheet.create({
  list: { gap: 12 }, card: { gap: 12, padding: 16 }, secondary: { color: ui.colors.secondaryText },
  optional: { color: ui.colors.primary, letterSpacing: 1, fontWeight: "700", marginTop: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 }, schedule: { minHeight: 48, flexGrow: 1 },
  effort: { minHeight: 48 },
});
