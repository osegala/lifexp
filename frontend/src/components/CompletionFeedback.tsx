import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Modal, Platform, StatusBar, Text, findNodeHandle } from "react-native";
import { api } from "../api/client";
import { apiRoutes } from "../api/routes";
import { completionAnnouncement, completionFrame, completionTiming, completionXpProgress, type CompletionEvent } from "../feedback/completion";
import { useGameFeedback } from "../context/GameFeedbackContext";
import { setGameFeedbackActive } from "../feedback/notices";
import type { AchievementsResponse } from "../types";
import VictoryPanel from "./VictoryPanel";

export default function CompletionFeedback({ event, onDone }: { event: CompletionEvent; onDone: (id: string) => void }) {
  const [reducedMotion, setReducedMotion] = useState<boolean | null>(null);
  const [frame, setFrame] = useState(() => completionFrame(event, 0));
  const [shown, setShown] = useState(false);
  const [rewardNames, setRewardNames] = useState<Record<string, string[]>>({});
  const progress = useRef(new Animated.Value(0)).current;
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  const finished = useRef(false), didShow = useRef(false), heading = useRef<Text>(null);
  const feedback = useGameFeedback();
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    animation.current?.stop();
    onDone(event.id);
  }, [event.id, onDone]);
  const acknowledge = useCallback(() => {
    if (finished.current) return;
    feedback.acknowledge();
    finish(); // Receipt already committed; no request, reward calculation or credit here.
  }, [feedback, finish]);
  const announcement = `${completionAnnouncement(event)} Claim Rewards acknowledges rewards already added.`;
  const { newAchievements } = event.response;
  const { motion } = completionTiming(event);

  useEffect(() => {
    let active = true;
    setGameFeedbackActive("completion", true);
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReducedMotion(value); })
      .catch(() => { if (active) setReducedMotion(true); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    return () => { active = false; subscription.remove(); setGameFeedbackActive("completion", false); };
  }, []);

  useEffect(() => {
    if (!shown || reducedMotion === null || finished.current) return;
    progress.setValue(reducedMotion ? 1 : 0);
    setFrame(completionFrame(event, reducedMotion ? 1 : 0));
    let active = true;
    const listener = progress.addListener(({ value }) => {
      if (active && !finished.current) setFrame(completionFrame(event, completionXpProgress(event, value)));
    });
    const playback = Animated.timing(progress, { toValue: 1, duration: motion, easing: Easing.linear, useNativeDriver: false });
    animation.current = playback;
    if (!reducedMotion) playback.start();
    // No automatic dismissal: Claim/close/back are usable immediately, including for screen readers.
    return () => { active = false; playback.stop(); if (animation.current === playback) animation.current = null;
      progress.removeListener(listener); progress.setValue(0); };
  }, [event, progress, shown, reducedMotion, motion]);

  useEffect(() => {
    if (!newAchievements.length) return;
    let active = true;
    void api.get<AchievementsResponse>(apiRoutes.achievements).then(({ data }) => {
      if (active) setRewardNames(Object.fromEntries(data.achievements.map(a => [a.achievementId, (a.rewards ?? []).map(r => r.name)])));
    }).catch(() => { /* Confirmed awards remain visible without optional Shop details. */ });
    return () => { active = false; };
  }, [newAchievements]);

  return <Modal visible animationType="none" presentationStyle="overFullScreen" statusBarTranslucent accessibilityLabel={announcement}
    onRequestClose={finish} onShow={() => {
      if (didShow.current || finished.current) return;
      didShow.current = true;
      setShown(true); // Animate after native presentation, never behind an unopened Modal.
      event.trace?.("presented");
      feedback.presented(event.id, event.response.progression.level > event.response.progression.previousLevel ? "level"
        : newAchievements.length ? "achievement" : "complete", () => event.trace?.("sound"));
      if (Platform.OS !== "web") {
        const target = findNodeHandle(heading.current);
        if (target) AccessibilityInfo.setAccessibilityFocus(target);
        AccessibilityInfo.announceForAccessibility(announcement);
      }
    }}>
    <StatusBar barStyle="dark-content" />
    <VictoryPanel event={event} frame={reducedMotion !== false ? completionFrame(event, 1) : frame} reducedMotion={reducedMotion} progress={progress} rewardNames={rewardNames}
      headingRef={heading} onDismiss={finish} onAcknowledge={acknowledge} />
  </Modal>;
}
