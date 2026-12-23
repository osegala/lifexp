export type FeedbackSettings = { music: boolean; sounds: boolean; haptics: boolean };
export type FeedbackEffect = "complete" | "reward" | "achievement" | "level" | "purchase" | "equip";
export type HapticKind = "button" | "tap" | "selection" | "success" | "celebration" | "error";
export type FeedbackState = FeedbackSettings & { ready: boolean; error: string | null };
// Missing legacy preferences are ambiguous: never turn music on just because storage is empty.
export const FEEDBACK_DEFAULTS: FeedbackSettings = { music: false, sounds: false, haptics: false };
export const FEEDBACK_STORAGE_KEY = "evrenthia.feedback.v1";
export interface FeedbackPort {
  prepare(): Promise<void>;
  warm(): Promise<void>;
  music(): void;
  effect(effect: FeedbackEffect): Promise<void>;
  haptic(kind: HapticKind): Promise<void>;
  stopMusic(): void;
  stopEffects(clearPreloads?: boolean): void;
  stop(): void;
}
interface Storage { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown> }

/** Presentation only. No reward/account APIs; one owner for the entire application. */
export class GameFeedback {
  private state: FeedbackState = { ...FEEDBACK_DEFAULTS, ready: false, error: null };
  private listeners = new Set<() => void>();
  private hydrated?: Promise<void>;
  private writes = Promise.resolve();
  private queue = Promise.resolve();
  private epoch = 0;
  private musicEpoch = 0;
  private scope: string | null = null;
  private active = false;
  private seen = new Set<string>();
  private lastInteraction = -Infinity;
  private actionSequence = 0;
  private newAccountDefaultEligible = false;
  constructor(private storage: Storage, private port: FeedbackPort, private now = Date.now) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<FeedbackState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }
  hydrate = () => this.hydrated ??= (async () => {
    try {
      const raw = await this.storage.getItem(FEEDBACK_STORAGE_KEY);
      const saved = JSON.parse(raw ?? "{}");
      this.newAccountDefaultEligible = raw === null;
      const settings = { ...FEEDBACK_DEFAULTS };
      for (const key of Object.keys(settings) as (keyof FeedbackSettings)[]) {
        if (typeof saved?.[key] === "boolean") settings[key] = saved[key];
      }
      this.update({ ...settings, ready: true });
    } catch { this.update({ ready: true, error: "Could not read feedback preferences. Feedback is off." }); }
    this.reconcileMusic(); this.warmEffects();
  })();
  // Called only after a signup observed in this app and successful confirmation/sign-in.
  // Existing/malformed/explicit preferences always win, including an explicit Music OFF.
  newAccountDefaults = async () => {
    await this.hydrate();
    if (this.newAccountDefaultEligible) this.set("music", true);
  };
  set = (key: keyof FeedbackSettings, value: boolean) => {
    if (!this.state.ready) return;
    this.newAccountDefaultEligible = false;
    this.update({ [key]: value, error: null });
    const { music, sounds, haptics } = this.state;
    this.writes = this.writes.then(async () => {
      try { await this.storage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify({ music, sounds, haptics })); }
      catch { this.update({ error: "Could not save feedback preferences. Try again." }); }
    });
    if (key === "music") this.reconcileMusic();
    if (key === "sounds") {
      if (!value) { this.epoch++; this.queue = Promise.resolve(); this.port.stopEffects(); }
      else this.warmEffects();
    }
  };
  lifecycle = (scope: string | null, active: boolean) => {
    if (scope === this.scope && active === this.active) return;
    if (scope !== this.scope) { this.seen.clear(); this.lastInteraction = -Infinity; }
    this.scope = scope; this.active = active;
    this.epoch++; this.musicEpoch++; this.queue = Promise.resolve(); this.port.stop();
    this.reconcileMusic(); this.warmEffects();
  };
  private allowed() { return this.state.ready && !!this.scope && this.active; }
  private reconcileMusic() {
    const epoch = ++this.musicEpoch;
    this.port.stopMusic();
    if (this.allowed() && this.state.music) void this.port.prepare().then(() => {
      if (epoch === this.musicEpoch && this.allowed() && this.state.music) this.port.music();
    }).catch(() => { if (epoch === this.musicEpoch) this.unavailable(); });
  }
  private warmEffects() {
    const epoch = this.epoch;
    if (this.allowed() && this.state.sounds) void this.port.warm().catch(() => {
      if (epoch === this.epoch && this.allowed()) this.unavailable();
    });
  }
  private unavailable() { this.update({ error: "Audio is unavailable on this device. Your game progress is unaffected." }); }
  interaction = (kind: "button" | "tap" | "selection" = "tap", setup = false) => {
    if (!(setup ? this.state.ready && this.active : this.allowed()) || !this.state.haptics || this.now() - this.lastInteraction < 100) return;
    this.lastInteraction = this.now();
    void this.port.haptic(kind).catch(() => {});
  };
  selection = () => this.interaction("selection");
  // Pre-account choice feedback uses the same device preference/port; no audio or game event is enabled.
  setupSelection = () => this.interaction("selection", true);
  failure = () => { if (this.allowed() && this.state.haptics) void this.port.haptic("error").catch(() => {}); };
  acknowledge = () => { if (this.allowed() && this.state.haptics) void this.port.haptic("success").catch(() => {}); };
  action = (effect: "purchase" | "equip") => this.confirmed(`action:${++this.actionSequence}`, [effect]);
  confirmed = (id: string, effects: FeedbackEffect[], onSound?: () => void, deferSound = false) => {
    if (!this.scope || this.seen.has(id)) return;
    this.seen.add(id);
    if (!this.allowed()) return;
    if (this.state.haptics) void this.port.haptic(effects.some(e => e === "level" || e === "achievement")
      ? "celebration" : "success").catch(() => {});
    if (!deferSound) this.play(effects, onSound);
  };
  presented = (id: string, effect: FeedbackEffect, onSound?: () => void) => {
    const key = `victory:${id}`;
    if (!this.scope || this.seen.has(key)) return;
    this.seen.add(key);
    if (!this.allowed() || !this.state.sounds) return;
    // A newly visible receipt replaces its predecessor's cue; it never waits
    // behind a closed victory screen. Keep preloaded short effects available.
    this.epoch++; this.queue = Promise.resolve(); this.port.stopEffects(false);
    this.play([effect], onSound);
  };
  private play(effects: FeedbackEffect[], onSound?: () => void) {
    if (!this.state.sounds) return;
    const epoch = this.epoch;
    this.queue = this.queue.then(async () => {
      if (epoch !== this.epoch || !this.allowed()) return;
      try {
        await this.port.prepare();
        for (const effect of effects) {
          if (epoch !== this.epoch || !this.allowed() || !this.state.sounds) break;
          onSound?.();
          await this.port.effect(effect);
        }
      } catch { if (epoch === this.epoch) this.unavailable(); }
    });
  }
}
