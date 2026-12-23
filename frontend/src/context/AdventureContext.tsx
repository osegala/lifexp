import "react-native-get-random-values";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AdventureStore } from "../onboarding/AdventureStore";

export function adventureId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, "0")).join("");
}
const Context = createContext<AdventureStore | null>(null);
export function AdventureProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new AdventureStore(AsyncStorage, adventureId));
  useEffect(() => { void store.load(); }, [store]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
export function useAdventure() {
  const store = useContext(Context);
  if (!store) throw new Error("AdventureProvider is required");
  return { ...useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot), store };
}
