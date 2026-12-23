import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { HAIR_STYLE_IDS, HAIR_COLORS, SKIN_COLORS, type AppearanceColor, type AvatarAppearance } from "../../avatar/appearance";
import { useGameFeedback } from "../../context/GameFeedbackContext";
import { uiTheme as ui } from "../../theme/theme";
import AvatarRenderer from "../AvatarRenderer";
import LifeInput from "../LifeInput";
import { SecondaryButton } from "../ui/Buttons";
import { FilterChip, SurfaceCard, UiPressable, UiText } from "../ui/Primitives";
import { useAdventureLayout } from "./AdventureFrame";
import CharacterOptionsScroll from "./CharacterOptionsScroll";
import { characterControl, dismissCharacterKeyboard } from "./characterKeyboard";

export function StarterHeroPreview({ appearance, expanded = false }: { appearance: AvatarAppearance; expanded?: boolean }) {
  const { fit, keyboardOpen } = useAdventureLayout();
  // Empty inventory: use only base-body and freely available appearance layers, never paid clothing previews/grants.
  return <SurfaceCard framed style={[styles.previewFrame, fit && styles.flexPreviewFrame, fit && expanded && styles.expandedPreviewFrame, fit && keyboardOpen && styles.keyboardPreviewFrame]}>
    <View testID="adventure-hero-floor" accessible accessibilityLabel="Your adventurer preview"
      style={[styles.previewFloor, fit ? styles.flexPreviewFloor : styles.fixedPreviewFloor]}>
    <View style={styles.preview}><AvatarRenderer {...appearance} cosmetics={[]} showBackground={false} grounded /></View>
  </View></SurfaceCard>;
}
function Palette({ title, options, value, disabled, onSelect }: {
  title: string; options: readonly AppearanceColor[]; value: string; disabled: boolean; onSelect(id: string): void;
}) {
  const feedback = useGameFeedback();
  return <View style={styles.group}>
    <UiText variant="label">{title}: {options.find(option => option.id === value)?.name}</UiText>
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={title}>{options.map(option =>
      <UiPressable key={option.id} feedback="none" accessibilityRole="radio" accessibilityLabel={`${title}: ${option.name}`}
        accessibilityState={{ checked: option.id === value, disabled }} disabled={disabled}
        onPress={characterControl(() => { feedback.setupSelection(); onSelect(option.id); })}
        style={[styles.swatchShell, value === option.id && styles.chosen]}>
        <View style={[styles.swatch, { backgroundColor: option.color }]} />
        {value === option.id && <UiText accessible={false} style={styles.check}>✓</UiText>}
      </UiPressable>)}</View>
  </View>;
}
export default function StarterHero({ appearance, displayName, disabled, onAppearance, onName }: {
  appearance: AvatarAppearance; displayName: string; disabled: boolean;
  onAppearance(patch: Partial<AvatarAppearance>): void; onName(name: string): void;
}) {
  const [allHair, setAllHair] = useState(false);
  const [customize, setCustomize] = useState(false);
  const options = useRef<ScrollView>(null);
  const { compact, keyboardOpen } = useAdventureLayout();
  useEffect(() => { options.current?.scrollTo({ y: 0, animated: false }); }, [customize]);
  const feedback = useGameFeedback();
  const select = (patch: Partial<AvatarAppearance>) => characterControl(() => { feedback.setupSelection(); onAppearance(patch); });
  return <View testID="adventure-hero-form" style={[styles.group, styles.flexHero, compact && styles.compactGroup]}>
    <StarterHeroPreview appearance={appearance} expanded={customize} />
    <CharacterOptionsScroll scrollRef={options} expanded={customize} keyboardOpen={keyboardOpen} compact={compact}>
    <View style={styles.fieldGroup}>
    <UiText variant="label">Adventurer name</UiText>
    <LifeInput tone="parchment" accessibilityLabel="Adventurer name" placeholder="Your hero’s name" maxLength={100}
      value={displayName} editable={!disabled} onChangeText={onName} autoCapitalize="words"
      returnKeyType="done" submitBehavior="blurAndSubmit" onSubmitEditing={dismissCharacterKeyboard}
      onFocus={() => options.current?.scrollTo({ y: 0, animated: false })} />
    </View>
    <View style={styles.fieldGroup}>
    <UiText variant="label" style={styles.centered}>Base Character</UiText>
    <View style={[styles.row, styles.characterChoices]} accessibilityRole="radiogroup" accessibilityLabel="Base Character">{(["BOY", "GIRL"] as const).map(bodyType => <FilterChip key={bodyType}
      label={bodyType === "BOY" ? "Boy" : "Girl"} selected={appearance.bodyType === bodyType} disabled={disabled}
      style={styles.choice} onPress={select({ bodyType })} />)}</View>
    </View>
    <SecondaryButton title={customize ? "Keep this look / close options" : "Customize hair & skin"}
      accessibilityHint={customize ? "Closes customization without changing your selections" : "Opens scrollable appearance options below your adventurer"}
      onPress={characterControl(() => setCustomize(!customize))} />
    {customize && <>
    <UiText variant="label">Hairstyle</UiText>
    <View style={styles.row}>{[null, ...(allHair ? HAIR_STYLE_IDS : HAIR_STYLE_IDS.slice(0, 6))].map(hairId =>
      <FilterChip key={hairId ?? "bald"} label={hairId === null ? "No hair" : hairId.split("/").at(-1)!.replace(/(^|-)([a-z])/g, (_, dash, letter) => `${dash ? " " : ""}${letter.toUpperCase()}`)}
        selected={appearance.hairId === hairId} disabled={disabled} style={styles.choice} onPress={select({ hairId })} />)}</View>
    <SecondaryButton title={allHair ? "Show fewer hairstyles" : "See all 20 hairstyles"} onPress={characterControl(() => setAllHair(!allHair))} />
    <Palette title="Hair color" options={HAIR_COLORS} value={appearance.hairColorId} disabled={disabled} onSelect={hairColorId => onAppearance({ hairColorId })} />
    <Palette title="Skin tone" options={SKIN_COLORS} value={appearance.skinColorId} disabled={disabled} onSelect={skinColorId => onAppearance({ skinColorId })} />
    <UiText variant="caption" style={styles.secondary}>Your look is yours to change. Clothing, equipment and more customization await in Avatar.</UiText>
    </>}
    </CharacterOptionsScroll>
  </View>;
}
const styles = StyleSheet.create({
  group: { gap: 8 }, compactGroup: { gap: 4 }, fieldGroup: { gap: 4 },
  flexHero: { flex: 1, minHeight: 0 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  choice: { minHeight: 48 }, secondary: { color: ui.colors.secondaryText },
  previewFrame: { padding: 8 },
  flexPreviewFrame: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 128, maxHeight: 256 },
  expandedPreviewFrame: { flexGrow: 2, maxHeight: 208 },
  keyboardPreviewFrame: { minHeight: 80, maxHeight: 96 },
  previewFloor: { backgroundColor: "#B8C5AD", borderRadius: ui.radius.sm, overflow: "hidden", alignItems: "center", justifyContent: "flex-end" },
  flexPreviewFloor: { flex: 1, minHeight: 0 },
  fixedPreviewFloor: { height: 216 },
  preview: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  centered: { textAlign: "center" }, characterChoices: { justifyContent: "center" },
  swatchShell: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: "transparent", alignItems: "center", justifyContent: "center" },
  chosen: { borderColor: ui.colors.primary, backgroundColor: ui.colors.parchment },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: ui.colors.controlBorder },
  check: { position: "absolute", right: -1, bottom: -1, backgroundColor: ui.colors.primary, color: ui.colors.onPrimary, fontSize: 12, lineHeight: 18, width: 18, textAlign: "center", borderRadius: 9 },
});
