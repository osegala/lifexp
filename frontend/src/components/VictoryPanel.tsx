import type { Ref } from "react";
import { Animated, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, Image as SvgImage, LinearGradient, Mask, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { DEFAULT_AVATAR_SCENE } from "../avatar/scene";
import { completionEntries, completionFrame, completionMilestone, completionRewards, completionTiming, questCompletionMessages, VICTORY_SEQUENCE, type CompletionEvent } from "../feedback/completion";
import { uiTheme as ui } from "../theme/theme";
import PageBackground from "./ui/PageBackground";
import { IconUtilityButton, PrimaryButton } from "./ui/Buttons";
import { BadgePill, ResourcePill } from "./ui/Indicators";
import { SurfaceCard, UiText } from "./ui/Primitives";
import XPBar from "./XPBar";

type Props = { event: CompletionEvent; frame: ReturnType<typeof completionFrame>; reducedMotion: boolean | null;
  progress: Animated.Value; rewardNames: Record<string, string[]>; onDismiss: () => void; onAcknowledge: () => void;
  headingRef?: Ref<Text> };

/** Receipt-driven foreground UI; acknowledgment is a local callback, never a reward mutation. */
export default function VictoryPanel({ event, frame, reducedMotion, progress, rewardNames, onDismiss, onAcknowledge, headingRef }: Props) {
  const insets = useSafeAreaInsets(), { width, height, fontScale } = useWindowDimensions();
  const compact = width < 360 || height < 700;
  const entries = completionEntries(event), rewards = completionRewards(event), milestone = completionMilestone(event);
  const final = entries.at(-1)!.response;
  const { motion } = completionTiming(event), sequence = VICTORY_SEQUENCE;
  const moving = reducedMotion === false;
  const shieldReveal = moving ? {
    opacity: progress.interpolate({ inputRange: [0, sequence.shieldStart / motion, sequence.shieldEnd / motion, 1], outputRange: [0, 0, 1, 1], extrapolate: "clamp" }),
    transform: [{ scale: progress.interpolate({ inputRange: [0, sequence.shieldStart / motion, sequence.shieldPeak / motion, sequence.shieldEnd / motion, 1],
      outputRange: [.9, .9, 1.02, 1, 1], extrapolate: "clamp" }) }],
  } : undefined;
  const glow = moving ? { opacity: progress.interpolate({ inputRange: [0, sequence.highlightStart / motion, sequence.xpStart / motion, .5, 1],
    outputRange: [0, .3, .12, 0, 0], extrapolate: "clamp" }) } : styles.hidden;
  const highlight = moving ? { opacity: progress.interpolate({ inputRange: [0, sequence.highlightStart / motion, sequence.highlightPeak / motion, sequence.highlightEnd / motion, 1],
    outputRange: [0, 0, .65, 0, 0], extrapolate: "clamp" }) } : styles.hidden;
  const sides = { paddingLeft: Math.max(insets.left, ui.spacing.md), paddingRight: Math.max(insets.right, ui.spacing.md) };
  return <PageBackground testID="quest-reward-panel" accessibilityViewIsModal onAccessibilityEscape={onDismiss}>
    <Svg pointerEvents="none" accessible={false} aria-hidden width="100%" height={compact ? 250 : 320} style={styles.scene}>
      <Defs>
        <LinearGradient id="victory-garden-fade" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="white" /><Stop offset="0.4" stopColor="white" />
          <Stop offset="0.75" stopColor="white" stopOpacity={0.35} /><Stop offset="1" stopColor="white" stopOpacity={0} />
        </LinearGradient>
        <Mask id="victory-garden-mask" x="0" y="0" width="100%" height="100%" maskUnits="userSpaceOnUse" maskType="alpha">
          <Rect width="100%" height="100%" fill="url(#victory-garden-fade)" />
        </Mask>
      </Defs>
      <SvgImage href={DEFAULT_AVATAR_SCENE} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" mask="url(#victory-garden-mask)" />
    </Svg>
    <View style={[styles.top, sides, { paddingTop: Math.max(insets.top, ui.spacing.sm) }]}>
      <IconUtilityButton icon="close" accessibilityLabel="Dismiss completion feedback" onPress={onDismiss} />
    </View>
    <ScrollView testID="victory-scroll" style={styles.scroll} contentContainerStyle={[styles.body, sides]}
      showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <View style={[styles.content, compact && styles.compactContent]}>
        <SurfaceCard framed style={[styles.receipt, milestone && styles.milestone]}>
          <View testID="victory-medallion" pointerEvents="none" accessible={false} aria-hidden
            accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={[styles.medallion, compact && styles.compactMedallion]}>
            <Svg width="100%" height="100%" viewBox="0 0 144 144" accessible={false}>
              <Defs><RadialGradient id="victory-crest-light" cx="50%" cy="50%" r="50%">
                <Stop offset="0" stopColor={ui.colors.ivory} /><Stop offset="1" stopColor={ui.colors.ivory} stopOpacity={0.2} />
              </RadialGradient></Defs>
              <Circle cx="72" cy="72" r="70" fill="url(#victory-crest-light)" stroke={ui.colors.gold} strokeOpacity={0.7} />
              <Circle cx="72" cy="72" r="62" fill={ui.colors.primaryPressed} stroke={ui.colors.gold} strokeOpacity={0.5} />
            </Svg>
            <Animated.View testID="victory-shield-glow" style={[styles.emblemLayer, glow]}>
              <Svg width="100%" height="100%" viewBox="0 0 144 144" accessible={false}>
                <Defs><RadialGradient id="victory-earned-glow" cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor={ui.colors.onPrimary} /><Stop offset=".6" stopColor={ui.colors.gold} stopOpacity={0.6} />
                  <Stop offset="1" stopColor={ui.colors.gold} stopOpacity={0} />
                </RadialGradient></Defs>
                <Circle cx="72" cy="72" r="72" fill="url(#victory-earned-glow)" />
              </Svg>
            </Animated.View>
            <Animated.View testID="victory-shield-reveal" style={[styles.emblemLayer, shieldReveal]}>
              <Svg width="100%" height="100%" viewBox="0 0 144 144" accessible={false}>
              {/* Optical centering accounts for the PNG's transparent margins while preserving its aspect ratio. */}
              <SvgImage testID="victory-crest" href={require("../../assets/ui/fantasy/victory-crest.png")}
                x="-6" y="0" width="160" height="160" preserveAspectRatio="xMidYMid meet" />
              </Svg>
            </Animated.View>
            <Animated.View testID="victory-check-highlight" style={[styles.emblemLayer, highlight]}>
              <Svg width="100%" height="100%" viewBox="0 0 144 144" accessible={false}>
                <Path d="M96 51L98 58L105 60L98 62L96 69L94 62L87 60L94 58Z" fill={ui.colors.onPrimary} />
              </Svg>
            </Animated.View>
          </View>
          <View style={styles.heading}>
            <UiText variant="display" ref={headingRef} accessibilityRole="header" style={[styles.title, compact && styles.compactTitle]}>
              {entries.length > 1 ? "Quests complete" : "Quest complete"}
            </UiText>
            {final.progression.level > event.response.progression.previousLevel && <BadgePill tone="success" label={`Level Up! · Level ${final.progression.level}`} style={styles.centered} />}
            {entries.map(entry => <UiText key={entry.id} style={styles.quest}>{entry.response.task.title}</UiText>)}
          </View>
          <View style={[styles.rewards, fontScale > 1.3 && styles.stacked]}>
            <View testID="quest-awarded-xp" style={[styles.reward, fontScale > 1.3 && styles.stackedReward]}>
              <ResourcePill resource="xp" tone="plaque" value={`+${rewards.xp} XP`} style={styles.rewardPill} textStyle={styles.rewardText} />
            </View>
            <View testID="quest-awarded-coins" style={[styles.reward, fontScale > 1.3 && styles.stackedReward]}>
              <ResourcePill resource="coins" tone="plaque" value={`+${rewards.coins} coins`} style={styles.rewardPill} textStyle={styles.rewardText} />
            </View>
          </View>
          {rewards.worldPoints > 0 && <View testID="quest-awarded-world-points" style={styles.worldPoints}>
            <ResourcePill resource="worldPoints" tone="plaque" value={`+${rewards.worldPoints} World Points`} style={styles.worldPill} />
          </View>}
          <View style={styles.progressCard}>
            <View style={styles.progressRow}><UiText variant="label" style={styles.onDark}>Level {frame.level}</UiText>
              <UiText variant="caption" testID="victory-xp-count" style={styles.onDark}>{frame.xpIntoLevel !== null
                ? `${frame.xpIntoLevel} / ${frame.xpForNextLevel} XP` : "Level up!"}</UiText></View>
            <XPBar tone="parchment" label="Level experience" progress={frame.progress} />
            <UiText variant="caption" style={styles.onDark}>{frame.coins} coins total{typeof final.player.worldPoints === "number" ? ` · ${final.player.worldPoints} World Points total` : ""}</UiText>
          </View>
          {entries.flatMap(entry => questCompletionMessages(entry.response)).map((message, index) => <UiText key={index} variant="label" style={styles.achievementName}>{message}</UiText>)}
          {event.response.newAchievements.map(achievement => <View key={achievement.achievementId} style={styles.achievement}>
            <UiText variant="label" style={styles.achievementName}>{achievement.name}</UiText>
            <UiText variant="caption" style={styles.secondary}>{rewardNames[achievement.achievementId]?.length
              ? `Achievement requirement met: ${rewardNames[achievement.achievementId].join(", ")}. Check Shop to purchase; not automatically owned or equipped.`
              : "Achievement earned. Check Shop for related cosmetics."}</UiText>
          </View>)}
        </SurfaceCard>
      </View>
    </ScrollView>
    <View style={[styles.footer, sides, { paddingBottom: Math.max(insets.bottom, ui.spacing.md) }]}>
      <PrimaryButton title="Claim Rewards" feedback="none" accessibilityLabel="Claim Rewards"
        accessibilityHint="Acknowledge rewards already added. No additional coins or XP are granted."
        onPress={onAcknowledge} style={styles.claim} />
    </View>
  </PageBackground>;
}

const styles = StyleSheet.create({
  scene: { position: "absolute", top: 0, left: 0, right: 0, width: "100%" },
  top: { alignItems: "flex-end", paddingBottom: ui.spacing.sm },
  scroll: { flex: 1 }, body: { flexGrow: 1, justifyContent: "center", alignItems: "center", paddingTop: ui.spacing.xl, paddingBottom: ui.spacing.md },
  content: { width: "100%", maxWidth: 480, paddingTop: ui.spacing.xxl }, compactContent: { paddingTop: ui.spacing.xl },
  receipt: { gap: ui.spacing.md, padding: ui.spacing.lg }, milestone: { gap: ui.spacing.lg },
  medallion: { width: 144, height: 144, alignSelf: "center", marginTop: -96 },
  compactMedallion: { width: 120, height: 120, marginTop: -80 },
  emblemLayer: { ...StyleSheet.absoluteFill }, hidden: { opacity: 0 },
  heading: { alignItems: "center", gap: ui.spacing.sm }, title: { color: ui.colors.primary, textAlign: "center" }, compactTitle: { ...ui.type.section },
  quest: { textAlign: "center", color: ui.colors.text }, centered: { alignSelf: "center" },
  rewards: { flexDirection: "row", flexWrap: "wrap", gap: ui.spacing.sm }, stacked: { flexDirection: "column", flexWrap: "nowrap" },
  reward: { flexGrow: 1, flexBasis: 120, flexShrink: 1 },
  stackedReward: { width: "100%", flexBasis: "auto", flexGrow: 0, flexShrink: 0 },
  rewardPill: { alignSelf: "stretch", justifyContent: "center", minHeight: 64, paddingHorizontal: ui.spacing.md },
  rewardText: { ...ui.type.section, color: ui.colors.onPrimary, textAlign: "center" },
  worldPoints: { alignItems: "center" }, worldPill: { minHeight: 40, paddingHorizontal: ui.spacing.lg, alignSelf: "center" },
  progressCard: { gap: ui.spacing.sm, borderRadius: ui.radius.md, backgroundColor: ui.colors.primaryPressed, padding: ui.spacing.md },
  progressRow: { flexDirection: "row", flexWrap: "wrap", gap: ui.spacing.sm, justifyContent: "space-between" },
  onDark: { color: ui.colors.onPrimary }, secondary: { color: ui.colors.secondaryText },
  achievement: { gap: ui.spacing.xs, borderLeftWidth: 2, borderLeftColor: ui.colors.gold, paddingLeft: ui.spacing.sm },
  achievementName: { color: ui.colors.primary },
  footer: { alignItems: "center", paddingTop: ui.spacing.sm }, claim: { width: "100%", maxWidth: 480, minHeight: 56 },
});
