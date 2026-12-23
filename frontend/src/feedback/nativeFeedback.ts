import * as Haptics from "expo-haptics";
import type { AudioPlayer } from "expo-audio";
import type { FeedbackEffect, FeedbackPort } from "./gameFeedback";

const sources = {
  complete: require("../../assets/audio/complete.wav"), reward: require("../../assets/audio/reward.wav"),
  achievement: require("../../assets/audio/achievement.wav"), level: require("../../assets/audio/level.wav"),
  purchase: require("../../assets/audio/purchase.wav"), equip: require("../../assets/audio/equip.wav"),
};
const MUSIC_VOLUME = 0.12, DUCKED_MUSIC_VOLUME = 0.04;
function release(resource?: { remove(): void }) {
  try { resource?.remove(); } catch { /* Continue releasing other handles after a native reset. */ }
}
function halt(player?: AudioPlayer) {
  // Expo iOS remove() unregisters the player; it does not explicitly pause AVPlayer.
  // Mute first so a retained/interrupted handle cannot resume audibly during disposal.
  try { if (player) player.volume = 0; } catch { /* Invalidated native handle. */ }
  try { player?.pause(); } catch { /* Still remove the handle. */ }
  release(player);
}

export function nativeFeedbackPort(): FeedbackPort {
  let audio: typeof import("expo-audio") | undefined;
  let music: AudioPlayer | undefined, effect: AudioPlayer | undefined;
  let finishEffect: (() => void) | undefined;
  let preparation: Promise<void> | undefined, warming: Promise<void> | undefined;
  function musicVolume(volume: number) {
    try { if (music) music.volume = volume; } catch { /* A reset handle must not break effect cleanup. */ }
  }
  function prepare() {
    return preparation ??= (async () => {
      audio = await import("expo-audio");
      await audio.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false,
        shouldPlayInBackground: false, interruptionMode: "mixWithOthers" });
    })().catch(error => { preparation = undefined; throw error; });
  }
  function stopMusic() { const player = music; music = undefined; halt(player); }
  function stopEffects(clearPreloads = true) {
    if (finishEffect) finishEffect();
    else { halt(effect); effect = undefined; }
    if (!clearPreloads) return;
    const pending = warming; warming = undefined;
    // Sources are owned by this adapter. A newer warm-up retains ownership of them.
    void (pending ?? Promise.resolve()).catch(() => {}).then(() => {
      if (!warming && audio) for (const source of Object.values(sources)) void audio.clearPreloadedSource(source).catch(() => {});
    });
  }
  function warm() {
    if (warming) return warming;
    const pending = prepare().then(async () => {
      await Promise.all(Object.values(sources).map(source => audio!.preload(source)));
    });
    warming = pending;
    return pending.catch(error => { if (warming === pending) warming = undefined; throw error; });
  }
  return {
    prepare, warm,
    music() {
      if (!audio || music) return;
      const player = audio.createAudioPlayer(require("../../assets/audio/elven-companion.mp3"), { keepAudioSessionActive: true });
      music = player;
      try { player.loop = true; player.volume = effect ? DUCKED_MUSIC_VOLUME : MUSIC_VOLUME; player.play(); }
      catch (error) { music = undefined; halt(player); throw error; }
    },
    effect(name: FeedbackEffect) {
      if (!audio) return Promise.resolve();
      finishEffect?.();
      const player = audio.createAudioPlayer(sources[name], { updateInterval: 100, keepAudioSessionActive: true });
      effect = player;
      musicVolume(DUCKED_MUSIC_VOLUME);
      return new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let subscription: { remove(): void } | undefined;
        let settled = false;
        function cleanup() {
          if (settled) return false;
          settled = true;
          clearTimeout(timer); release(subscription);
          if (effect === player) effect = undefined;
          if (finishEffect === done) finishEffect = undefined;
          halt(player);
          musicVolume(MUSIC_VOLUME); // No player is created/resumed after Music OFF.
          return true;
        }
        function done() { if (cleanup()) resolve(); }
        finishEffect = done;
        try {
          player.volume = 0.3;
          subscription = player.addListener("playbackStatusUpdate", status => { if (status.didJustFinish) done(); });
          timer = setTimeout(done, 2500);
          player.play();
          // iOS consumes a preloaded source once. Refill while the current cue plays.
          warming = undefined; void warm().catch(() => {});
        } catch (error) { if (cleanup()) reject(error); }
      });
    },
    async haptic(kind) {
      if (kind === "button") await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      else if (kind === "tap") await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      else if (kind === "selection") await Haptics.selectionAsync();
      else if (kind === "error") await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      else await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    stopMusic, stopEffects,
    stop() { stopMusic(); stopEffects(); },
  };
}
