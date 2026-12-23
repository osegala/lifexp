import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { clearLocalAppearance } from "../avatar/localAppearance";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { progressKey } from "../onboarding/progress";
import { ADVENTURE_KEY, readAdventure } from "../onboarding/adventure";
import { playerCache } from "../cache/playerData";

export const BASE_LAYOUT_STORAGE_KEY = "lifexp.base.building-layouts.v1";

export async function clearLocalAccountData(userId?: string | number) {
  const clearLayout = Platform.OS === "web"
    ? Promise.resolve(globalThis.localStorage?.removeItem(BASE_LAYOUT_STORAGE_KEY))
    : SecureStore.deleteItemAsync(BASE_LAYOUT_STORAGE_KEY);
  const appearance = userId === undefined ? Promise.resolve() : clearLocalAppearance(userId);
  const onboarding = userId === undefined ? Promise.resolve() : AsyncStorage.removeItem(progressKey(userId));
  const cache = userId === undefined ? Promise.resolve() : playerCache.clearUser(userId);
  const adventure = (async () => {
    if (userId === undefined) return;
    const draft = readAdventure(await AsyncStorage.getItem(ADVENTURE_KEY));
    if (draft?.account.subject === String(userId)) await AsyncStorage.removeItem(ADVENTURE_KEY);
  })();
  await Promise.allSettled([appearance, clearLayout, onboarding, cache, adventure]);
}
