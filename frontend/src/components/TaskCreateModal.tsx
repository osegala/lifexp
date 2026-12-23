import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, findNodeHandle, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { uiTheme as ui } from "../theme/theme";
import { IconUtilityButton, SecondaryButton } from "./ui/Buttons";
import { SurfaceCard, UiText } from "./ui/Primitives";

export type TaskCreationPresentation = { visible: boolean; onClose(): void };

export default function TaskCreateModal({ visible, busy, onClose, children }: TaskCreationPresentation & { busy: boolean; children: ReactNode }) {
  const insets = useSafeAreaInsets(), heading = useRef<Text>(null);
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReducedMotion(value); }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    return () => { active = false; listener.remove(); };
  }, []);
  const close = () => { if (!busy) onClose(); };
  return <Modal visible={visible} transparent presentationStyle="overFullScreen" statusBarTranslucent
    allowSwipeDismissal={false} animationType={reducedMotion ? "none" : "fade"} onRequestClose={close}
    onShow={() => {
      if (Platform.OS === "web") (heading.current as unknown as { focus?: () => void })?.focus?.();
      else { const node = findNodeHandle(heading.current); if (node) AccessibilityInfo.setAccessibilityFocus(node); }
    }}>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <View testID="quest-create-backdrop" style={[styles.backdrop, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}>
        <SurfaceCard framed testID="quest-create-sheet" style={styles.sheet} accessibilityViewIsModal onAccessibilityEscape={close}>
          <View style={styles.header}>
            <UiText ref={heading} tabIndex={-1} variant="section" accessibilityRole="header" aria-level={1} style={styles.title}>New Quest</UiText>
            <IconUtilityButton icon="close" accessibilityLabel="Close new quest" disabled={busy} onPress={close} />
          </View>
          <UiText variant="caption" style={styles.secondary}>Close to keep this draft while you browse Tasks.</UiText>
          <ScrollView testID="quest-create-scroll" style={styles.scroll} contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false}>
            {children}
          </ScrollView>
          <SecondaryButton title="Cancel" disabled={busy} onPress={close} />
        </SurfaceCard>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 12, backgroundColor: "rgba(20, 35, 28, 0.52)" },
  sheet: { width: "100%", maxWidth: 520, maxHeight: "100%", flexShrink: 1, padding: 16, gap: 8 },
  header: { flexDirection: "row", alignItems: "center", gap: 8 }, title: { flex: 1 },
  secondary: { color: ui.colors.secondaryText },
  scroll: { flexShrink: 1, minHeight: 0 }, content: { paddingTop: 4, paddingBottom: 16 },
});
