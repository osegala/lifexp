import { Switch, View, StyleSheet } from "react-native";
import { SectionHeader, SurfaceCard, UiText } from "./ui/Primitives";
import { useFeedbackSettings } from "../context/GameFeedbackContext";
import { uiTheme as ui } from "../theme/theme";

export default function FeedbackSettings() {
  const settings = useFeedbackSettings();
  return <SurfaceCard framed style={styles.card}>
    <SectionHeader title="Sound & haptics" />
    <UiText variant="caption">Music can play in Silent Mode at your system volume. Turn each option off here at any time. Visual rewards are always available.</UiText>
    {([ ["music", "Background Music"], ["sounds", "Sound Effects"], ["haptics", "Haptic Feedback"] ] as const).map(([key, label]) =>
      <View key={key} style={styles.row}>
        <UiText style={styles.label}>{label}</UiText>
        <Switch accessibilityLabel={label} value={settings[key]} disabled={!settings.ready}
          onValueChange={value => settings.set(key, value)} trackColor={{ true: ui.colors.primary }} />
      </View>)}
    {!!settings.error && <UiText accessibilityRole="alert">{settings.error}</UiText>}
  </SurfaceCard>;
}
const styles = StyleSheet.create({ card: { gap: ui.spacing.sm },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: ui.spacing.md, minHeight: 48 },
  label: { flex: 1 },
});
