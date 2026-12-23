import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, findNodeHandle, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, Image as SvgImage, LinearGradient, Mask, Rect, Stop } from "react-native-svg";
import { useGameFeedback } from "../../context/GameFeedbackContext";
import { adventureProgress, remainingMessage, type AdventureDraft } from "../../onboarding/adventure";
import { uiTheme as ui } from "../../theme/theme";
import { ScreenShell, UiPressable, UiText } from "../ui/Primitives";
import ButtonSurface from "../ui/ButtonSurface";
import PageBackground from "../ui/PageBackground";

const AdventureLayout = createContext({ fit: false, compact: false, keyboardOpen: false });
export const useAdventureLayout = () => useContext(AdventureLayout);

export function AdventureChoice({ label, selected, single = false, compact = false, disabled, onPress, style }: {
  label: string; selected: boolean; single?: boolean; compact?: boolean; disabled?: boolean; onPress(): void; style?: StyleProp<ViewStyle>;
}) {
  const feedback = useGameFeedback();
  return <UiPressable feedback="none" accessibilityRole={single ? "radio" : "checkbox"} accessibilityLabel={label}
    accessibilityState={{ checked: selected, disabled: !!disabled }} disabled={disabled}
    onPress={() => { feedback.setupSelection(); onPress(); }}
    style={[styles.choice, compact && styles.compactChoice, selected && styles.selected, disabled && { opacity: 0.6 }, style]}>
    <ButtonSurface variant={selected ? "primary" : "secondary"} disabled={!!disabled} />
    <UiText variant="label" style={[styles.choiceText, selected && styles.selectedText]}>{label}</UiText>
    <UiText accessible={false} style={selected ? styles.selectedText : styles.secondary}>{selected ? "✓" : "+"}</UiText>
  </UiPressable>;
}

export function AdventureGarden() {
  const { width } = useWindowDimensions();
  return <View testID="adventure-welcome-art" style={[styles.garden, { maxHeight: width * 1312 / 1199 }]}>
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" accessible={false} pointerEvents="none">
      <Defs><LinearGradient id="adventure-garden-fade" x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor="white" stopOpacity="0" />
        <Stop offset="0.2" stopColor="white" stopOpacity="1" />
        <Stop offset="0.72" stopColor="white" stopOpacity="1" />
        <Stop offset="1" stopColor="white" stopOpacity="0" />
      </LinearGradient>
        <Mask id="adventure-garden-mask" x="0" y="0" width="100%" height="100%" maskUnits="userSpaceOnUse" maskType="alpha">
          <Rect width="100%" height="100%" fill="url(#adventure-garden-fade)" />
        </Mask>
      </Defs>
      <SvgImage href={require("../../../assets/onboarding/welcome-landscape.png")} width="100%" height="100%" preserveAspectRatio="xMidYMin slice" mask="url(#adventure-garden-mask)" />
    </Svg>
  </View>;
}

function AdventureProgress({ draft, compact }: { draft: AdventureDraft; compact: boolean }) {
  const percent = adventureProgress(draft), fill = useRef(new Animated.Value(percent)).current;
  useEffect(() => {
    let active = true;
    // Start with no motion until the accessibility preference has been resolved.
    const animate = (reduce: boolean) => {
      fill.stopAnimation();
      if (reduce) fill.setValue(percent);
      else Animated.timing(fill, { toValue: percent, duration: 180, useNativeDriver: false }).start();
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce => { if (active) animate(reduce); }).catch(() => { if (active) fill.setValue(percent); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", animate);
    return () => { active = false; fill.stopAnimation(); subscription.remove(); };
  }, [fill, percent]);
  return <View style={[styles.progressGroup, compact && styles.compactProgress]}>
    <View style={styles.progressLabel}><UiText variant="caption" style={styles.brand}>YOUR FIRST CHAPTER</UiText>
      <UiText variant="caption" style={styles.secondary}>{percent}%</UiText></View>
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Adventure setup"
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent} percent. ${remainingMessage(draft)}` }}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent} percent. ${remainingMessage(draft)}`} style={styles.track}>
      <Animated.View style={[styles.fill, { width: fill.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] }) }]} />
    </View>
    <UiText variant="caption" accessibilityLiveRegion="polite" style={styles.secondary}>{remainingMessage(draft)}</UiText>
  </View>;
}

export default function AdventureFrame({ draft, title, subtitle, children, footer }: {
  draft: AdventureDraft; title: string; subtitle: string; children: ReactNode; footer?: ReactNode;
}) {
  const scroll = useRef<ScrollView>(null), heading = useRef<Text>(null);
  const dimensions = useWindowDimensions(), insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState(dimensions.height), [overflow, setOverflow] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const fit = ["welcome", "goal", "avatar"].includes(draft.step);
  const compact = fit && viewport - insets.top - insets.bottom < 700;
  useEffect(() => setViewport(dimensions.height), [dimensions.height]);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (Platform.OS === "web") (heading.current as unknown as { focus?: () => void })?.focus?.();
    else { const node = findNodeHandle(heading.current); if (node) AccessibilityInfo.setAccessibilityFocus(node); }
  }, [draft.step, title]);
  const header = <>
    <AdventureProgress draft={draft} compact={compact} />
    <View style={[styles.heading, fit && styles.fitHeading]}>
      <UiText ref={heading} variant="display" style={fit && (compact ? styles.compactTitle : styles.fitTitle)} tabIndex={-1} accessibilityRole="header" aria-level={1}>{title}</UiText>
      <UiText style={[styles.secondary, compact && styles.compactBody]}>{subtitle}</UiText>
    </View>
  </>;
  const actions = <View testID="adventure-actions" style={[styles.actions, compact && styles.compactActions]}>{footer}</View>;
  // Character creation owns one options scroller. The preview and navigation
  // never sit inside an outer ScrollView (including during keyboard avoidance).
  if (draft.step === "avatar") return <AdventureLayout.Provider value={{ fit, compact, keyboardOpen }}>
    <PageBackground><KeyboardAvoidingView style={styles.fixedFrame} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <View testID="adventure-character-frame" onLayout={event => setViewport(event.nativeEvent.layout.height)}
        style={[styles.characterContent, { paddingTop: insets.top + 8, paddingBottom: keyboardOpen ? 8 : insets.bottom + 8, gap: compact ? 4 : 8 }]}>
        {!keyboardOpen && header}
        {children}
        {actions}
      </View>
    </KeyboardAvoidingView></PageBackground>
  </AdventureLayout.Provider>;
  return <AdventureLayout.Provider value={{ fit, compact, keyboardOpen }}><ScreenShell scrollRef={scroll} keyboardSafe
    onLayout={event => setViewport(event.nativeEvent.layout.height)}
    onContentSizeChange={(_width, height) => {
      const exceeds = height > viewport + 1;
      setOverflow(exceeds);
      if (!exceeds && overflow) scroll.current?.scrollTo({ y: 0, animated: false });
    }} bounces={overflow} alwaysBounceVertical={false}
    contentContainerStyle={[styles.content, fit && { minHeight: viewport, gap: compact ? 4 : 8,
      paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]} testID="adventure-scroll">
    {header}
    {children}
    {actions}
  </ScreenShell></AdventureLayout.Provider>;
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, maxWidth: 520, gap: 20 },
  fixedFrame: { flex: 1 },
  characterContent: { flex: 1, minHeight: 0, width: "100%", maxWidth: 520, alignSelf: "center", paddingHorizontal: 16 },
  heading: { gap: 8 }, brand: { color: ui.colors.primary, letterSpacing: 1, fontWeight: "700" },
  fitHeading: { gap: 4 }, fitTitle: { fontSize: 26, lineHeight: 30 },
  compactTitle: { fontSize: 24, lineHeight: 28 }, compactBody: { fontSize: 14, lineHeight: 20 },
  compactProgress: { gap: 2 }, compactActions: { gap: 4, marginTop: 0 },
  secondary: { color: ui.colors.secondaryText }, actions: { gap: 8, marginTop: 4 },
  progressGroup: { gap: 7 }, progressLabel: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  track: { height: 8, borderRadius: 4, backgroundColor: ui.colors.parchment, overflow: "hidden", borderWidth: 1, borderColor: ui.colors.border },
  fill: { height: "100%", backgroundColor: ui.colors.primary, borderRadius: 4 },
  // Flex uses the space left by measured native text/buttons. Top alignment retains
  // the castle; the minimum keeps the meadow path recognizable without distortion.
  garden: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 220, marginHorizontal: -16, overflow: "hidden" },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, padding: 14,
    borderRadius: ui.radius.md, borderWidth: 1, borderColor: "transparent", backgroundColor: "transparent" },
  selected: { borderColor: "transparent" },
  choiceText: { flex: 1 }, selectedText: { color: ui.colors.onPrimary },
  compactChoice: { minHeight: 48, padding: 8, gap: 6 },
});
