import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { GameFeedback } from "../feedback/gameFeedback";
import { nativeFeedbackPort } from "../feedback/nativeFeedback";
import { useAuth } from "./AuthContext";

const Context = createContext<GameFeedback | null>(null);
export function GameFeedbackProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const scope = user?.onboardingCompleted ? String(user.id) : null;
  const [feedback] = useState(() => new GameFeedback(AsyncStorage, nativeFeedbackPort()));
  useEffect(() => {
    feedback.lifecycle(scope, AppState.currentState === "active");
    void feedback.hydrate();
    const listener = AppState.addEventListener("change", state => feedback.lifecycle(scope, state === "active"));
    return () => { listener.remove(); feedback.lifecycle(null, false); };
  }, [feedback, scope]);
  return <Context.Provider value={feedback}>{children}</Context.Provider>;
}
export function useGameFeedback() {
  const feedback = useContext(Context);
  if (!feedback) throw new Error("GameFeedbackProvider is required");
  return feedback;
}
const handledPresses = new WeakSet<object>();
/** Optional so shared controls remain usable outside the authenticated game. */
export function useInteractionFeedback() {
  const feedback = useContext(Context);
  return (kind: "button" | "tap" | "selection", event?: { nativeEvent?: object }) => {
    if (!feedback) return;
    const key = event?.nativeEvent ?? event;
    if (key) {
      if (handledPresses.has(key)) return;
      handledPresses.add(key);
    }
    feedback.interaction(kind);
  };
}
export function useFeedbackSettings() {
  const feedback = useGameFeedback();
  const state = useSyncExternalStore(feedback.subscribe, feedback.getSnapshot, feedback.getSnapshot);
  return { ...state, set: feedback.set };
}
