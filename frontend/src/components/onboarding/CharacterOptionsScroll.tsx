import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Platform, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from "react-native";
import MaskedView from "@react-native-masked-view/masked-view";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { uiTheme as ui } from "../../theme/theme";
import { UiText } from "../ui/Primitives";

export const OPTIONS_EDGE_FADE = 10;
export function optionsScrollEdges(viewport: number, content: number, offset: number) {
  if (![viewport, content, offset].every(Number.isFinite) || viewport <= 0 || content <= viewport + 1) return { above: false, below: false };
  const end = content - viewport, position = Math.max(0, Math.min(offset, end));
  return { above: position > 1, below: position < end - 1 };
}

export default function CharacterOptionsScroll({ expanded, keyboardOpen, compact, scrollRef, children }: {
  expanded: boolean; keyboardOpen: boolean; compact: boolean; scrollRef: RefObject<ScrollView | null>; children: ReactNode;
}) {
  const metrics = useRef({ viewport: 0, content: 0, offset: 0, above: false, below: false });
  const [edges, setEdges] = useState({ above: false, below: false, viewport: 0 });
  const update = (patch: Partial<typeof metrics.current>) => {
    const current = metrics.current;
    const resized = patch.viewport !== undefined && patch.viewport !== current.viewport;
    Object.assign(current, patch);
    const next = optionsScrollEdges(current.viewport, current.content, current.offset);
    if (resized || next.above !== current.above || next.below !== current.below) {
      Object.assign(current, next); setEdges({ ...next, viewport: current.viewport });
    }
  };
  const above = expanded && edges.above, below = expanded && edges.below;
  const fill = expanded || keyboardOpen;
  const fade = Math.min(0.5, OPTIONS_EDGE_FADE / (edges.viewport || 1));
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => update({ offset: event.nativeEvent.contentOffset.y,
    viewport: event.nativeEvent.layoutMeasurement.height, content: event.nativeEvent.contentSize.height });
  // The native alpha mask reveals the actual PageBackground, not a flat-color
  // approximation. Only the controls are masked; the preview is a sibling.
  const mask = <Svg width="100%" height="100%" accessible={false} aria-hidden accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" pointerEvents="none">
    <Defs><LinearGradient id="character-options-fade" x1="0" y1="0" x2="0" y2="1">
      <Stop offset="0" stopColor="white" stopOpacity={above ? 0 : 1} />
      <Stop offset={fade} stopColor="white" stopOpacity="1" />
      <Stop offset={1 - fade} stopColor="white" stopOpacity="1" />
      <Stop offset="1" stopColor="white" stopOpacity={below ? 0 : 1} />
    </LinearGradient></Defs><Rect width="100%" height="100%" fill="url(#character-options-fade)" />
  </Svg>;
  const webMask = Platform.OS === "web" ? { maskImage: `linear-gradient(to bottom, ${above ? "transparent" : "black"}, black ${OPTIONS_EDGE_FADE}px, black calc(100% - ${OPTIONS_EDGE_FADE}px), ${below ? "transparent" : "black"})` } as ViewStyle : undefined;
  const content = <ScrollView ref={scrollRef} testID="adventure-customization-scroll" accessibilityLabel="Adventurer customization options"
    keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
    showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} alwaysBounceVertical={false}
    bounces={edges.above || edges.below} decelerationRate="normal" removeClippedSubviews={false} scrollEventThrottle={32}
    onLayout={event => update({ viewport: event.nativeEvent.layout.height })}
    onContentSizeChange={(_width, content) => update({ content })}
    onScroll={onScroll} onScrollEndDrag={onScroll} onMomentumScrollEnd={onScroll}
    style={[styles.scroll, fill && styles.fill]}
    contentContainerStyle={[styles.content, compact && styles.compactContent, expanded && styles.expandedContent]}>
    {children}
  </ScrollView>;
  return <View testID="character-options-panel" style={[styles.panel, fill && styles.expandedPanel]}>
    {Platform.OS === "web" ? <View testID="character-options-mask" style={[styles.mask, fill && styles.fill, webMask]}>{content}</View>
      : <MaskedView testID="character-options-mask" style={[styles.mask, fill && styles.fill]} maskElement={mask}>{content}</MaskedView>}
    {expanded && <View testID="character-options-hint" pointerEvents="none" accessible={false} aria-hidden
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.hint}>
      <UiText accessible={false} allowFontScaling={false} style={styles.hintText}>{below ? "More options ↓" : above ? "↑ Options above" : ""}</UiText>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { flexGrow: 0, flexShrink: 1, flexBasis: "auto", minHeight: 0 },
  expandedPanel: { flexGrow: 3, flexShrink: 1, flexBasis: 0 },
  mask: { flexShrink: 1, minHeight: 0 }, fill: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1, flexBasis: "auto", minHeight: 0 },
  content: { gap: 8 }, compactContent: { gap: 4 }, expandedContent: { paddingTop: 12, paddingBottom: 24 },
  hint: { height: 18, alignItems: "center", justifyContent: "center" },
  hintText: { color: ui.colors.secondaryText, fontSize: 11, lineHeight: 14 },
});
