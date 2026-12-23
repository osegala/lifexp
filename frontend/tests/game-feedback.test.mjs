import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

function load(path, imports = {}) {
  const exports = {};
  new Function("exports", "require", ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText)(exports, id => { if (!(id in imports)) throw new Error(`Unmocked ${id}`); return imports[id]; });
  return exports;
}
const { GameFeedback, FEEDBACK_DEFAULTS, FEEDBACK_STORAGE_KEY } = load("../src/feedback/gameFeedback.ts");
const tick = () => new Promise(setImmediate);
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
function fixture(saved = null, preparation = Promise.resolve()) {
  const calls = [], writes = [];
  const storage = { getItem: async () => saved, setItem: async (key, value) => { writes.push([key, value]); } };
  const port = { prepare: () => preparation, warm: async () => {}, music: () => calls.push("music"),
    stopMusic: () => calls.push("stop"), stopEffects: () => calls.push("stop"), stop: () => calls.push("stop"),
    effect: async effect => calls.push(effect), haptic: async kind => calls.push(`haptic:${kind}`) };
  let now = 1000;
  const engine = new GameFeedback(storage, port, () => now);
  engine.lifecycle("account", true);
  return { engine, storage, port, calls, writes, advance: () => { now += 101; } };
}

test("pre-account choice haptics use the saved preference without enabling music, sounds or game rewards", async () => {
  const f = fixture('{"haptics":true,"music":true,"sounds":true}');
  f.engine.lifecycle(null, true); await f.engine.hydrate(); f.calls.length = 0;
  f.engine.setupSelection(); f.engine.setupSelection(); await tick();
  assert.deepEqual(f.calls, ["haptic:selection"]);
  f.advance(); f.engine.set("haptics", false); f.engine.setupSelection(); await tick();
  assert.deepEqual(f.calls, ["haptic:selection"]);
  f.advance(); f.engine.set("haptics", true); f.engine.lifecycle(null, false); f.calls.length = 0;
  f.engine.setupSelection(); await tick(); assert.deepEqual(f.calls, []);
});

test("feedback defaults are opt-in; independent validated preferences survive restart and writes stay ordered", async () => {
  const f = fixture(); await f.engine.hydrate();
  assert.deepEqual(f.engine.getSnapshot(), { ...FEEDBACK_DEFAULTS, ready: true, error: null });
  f.engine.confirmed("one", ["complete", "reward"]); await tick(); assert.deepEqual(f.calls, ["stop", "stop", "stop"]);
  f.engine.set("sounds", true); f.engine.set("haptics", true); f.engine.set("sounds", false); await tick();
  assert.equal(f.writes.length, 3); assert.equal(f.writes[0][0], FEEDBACK_STORAGE_KEY);
  const restored = fixture(f.writes.at(-1)[1]); await restored.engine.hydrate();
  assert.deepEqual(restored.engine.getSnapshot(), { music: false, sounds: false, haptics: true, ready: true, error: null });
  const invalid = fixture('{"music":"true","sounds":true,"other":true}'); await invalid.engine.hydrate();
  assert.equal(invalid.engine.getSnapshot().music, false); assert.equal(invalid.engine.getSnapshot().sounds, true);
});

test("confirmed transitions play distinct effects once, with strongest haptic; loading and rerenders cannot replay", async () => {
  const f = fixture('{"sounds":true,"haptics":true}'); await f.engine.hydrate();
  const effects = ["complete", "reward", "level", "achievement", "purchase", "equip"];
  f.engine.confirmed("completion:task:day", effects); f.engine.confirmed("completion:task:day", effects); await tick();
  assert.deepEqual(f.calls.filter(c => c !== "stop"), ["haptic:celebration", ...effects]);
  f.engine.selection(); f.engine.selection(); f.advance(); f.engine.selection();
  assert.equal(f.calls.filter(c => c === "haptic:selection").length, 2);
  f.engine.set("sounds", false); f.engine.confirmed("purchase:2", ["purchase"]); await tick();
  assert.equal(f.calls.filter(c => c === "purchase").length, 1);
  f.engine.set("sounds", true); f.engine.confirmed("purchase:2", ["purchase"]); await tick();
  assert.equal(f.calls.filter(c => c === "purchase").length, 1, "enabling sound does not replay past events");
  f.engine.action("equip"); f.engine.action("equip"); await tick();
  assert.equal(f.calls.filter(c => c === "equip").length, 3, "separate confirmed equip transitions are not mistaken for rerenders");
});

test("background/logout/settings changes cancel pending audio initialization and queued effects; navigation keeps one owner", async () => {
  const pending = deferred(), f = fixture('{"music":true,"sounds":true}', pending.promise);
  await f.engine.hydrate(); f.engine.confirmed("pending", ["complete", "reward"]);
  f.engine.lifecycle("account", true); // Same account/foreground: navigation is a no-op.
  f.engine.lifecycle(null, false); pending.resolve(); await tick();
  assert.equal(f.calls.includes("music"), false); assert.equal(f.calls.includes("complete"), false);
  f.engine.lifecycle("other-account", true); await tick(); assert.equal(f.calls.filter(c => c === "music").length, 1);
  f.engine.lifecycle("other-account", false); f.engine.confirmed("background", ["reward"]); await tick();
  assert.equal(f.calls.includes("reward"), false);
  f.engine.lifecycle("other-account", true); await tick();
  assert.equal(f.calls.filter(c => c === "music").length, 2);
});

test("storage/audio/haptics failures remain presentation errors without gameplay or network side effects", async () => {
  const f = fixture(); f.storage.getItem = async () => { throw new Error("unavailable"); };
  await f.engine.hydrate(); assert.match(f.engine.getSnapshot().error, /read feedback/);
  f.storage.setItem = async () => { throw new Error("disk full"); }; f.engine.set("sounds", true); await tick();
  assert.match(f.engine.getSnapshot().error, /save feedback/);
  f.port.prepare = async () => { throw new Error("native module missing"); };
  f.engine.confirmed("one", ["complete"]); await tick(); assert.match(f.engine.getSnapshot().error, /Audio is unavailable/);
  f.engine.set("haptics", true); f.port.haptic = async () => { throw new Error("unsupported"); };
  f.engine.selection(); await tick();
  assert.doesNotMatch(readFileSync(new URL("../src/feedback/gameFeedback.ts", import.meta.url), "utf8"), /fetch\(|api\.|coins\s*[+=]|xp\s*[+=]/);
});

test("confirmed success haptics respect opt-in and unsupported devices without waiting for sound playback", async () => {
  const preparation = deferred(), f = fixture('{"haptics":true,"sounds":true}', preparation.promise);
  await f.engine.hydrate();
  const attempts = [];
  f.port.haptic = async kind => { attempts.push(kind); throw new Error("unsupported hardware"); };
  f.engine.confirmed("first", ["complete"]); f.engine.confirmed("first", ["complete"]);
  f.engine.confirmed("second", ["level"]);
  assert.deepEqual(attempts, ["success", "celebration"], "haptics happen before the pending audio preparation");
  await tick();
  assert.equal(f.engine.getSnapshot().error, null);
  f.engine.set("haptics", false); f.engine.confirmed("third", ["complete"]);
  assert.equal(attempts.length, 2);
  preparation.resolve(); await tick();
});

test("native adapter permits opted-in playback in silent mode, mixes politely and releases interrupted players without recording", async () => {
  const players = [], modes = [], haptics = [];
  const create = source => {
    const p = { source, plays: 0, removed: 0, play() { this.plays++; }, remove() { this.removed++; },
      addListener(_, fn) { this.status = fn; return { remove() {} }; } };
    players.push(p); return p;
  };
  const source = readFileSync(new URL("../src/feedback/nativeFeedback.ts", import.meta.url), "utf8");
  const files = [...source.matchAll(/require\("([^\"]+\.(?:wav|mp3))"\)/g)].map(m => m[1]);
  const { nativeFeedbackPort } = load("../src/feedback/nativeFeedback.ts", {
    "expo-audio": { createAudioPlayer: create, setAudioModeAsync: async mode => modes.push(mode),
      preload: async () => {}, clearPreloadedSource: async () => {} },
    "expo-haptics": { selectionAsync: async () => haptics.push("selection"), impactAsync: async () => haptics.push("heavy"),
      notificationAsync: async () => haptics.push("success"), NotificationFeedbackType: { Success: "success" }, ImpactFeedbackStyle: { Heavy: "heavy" } },
    ...Object.fromEntries(files.map(file => [file, file])),
  });
  const port = nativeFeedbackPort(); await port.prepare(); await port.prepare();
  assert.deepEqual(modes, [{ playsInSilentMode: true, allowsRecording: false, shouldPlayInBackground: false, interruptionMode: "mixWithOthers" }]);
  port.music(); port.music(); assert.equal(players.length, 1); assert.equal(players[0].loop, true); assert.equal(players[0].volume, .12);
  assert.match(players[0].source, /elven-companion\.mp3$/);
  assert.equal(players[0].plays, 1, "repeated startup cannot restart a playing or interruption-paused loop");
  const fx = port.effect("complete"); const playing = players[1]; port.stop(); await fx;
  assert.equal(players[0].removed, 1); assert.equal(playing.removed, 1);
  playing.status({ didJustFinish: true }); assert.equal(playing.removed, 1, "late native completion cannot double-release");
  await port.haptic("celebration"); assert.deepEqual(haptics, ["success"]);
});

function nativePort(createAudioPlayer) {
  const source = readFileSync(new URL("../src/feedback/nativeFeedback.ts", import.meta.url), "utf8");
  const files = [...source.matchAll(/require\("([^\"]+\.(?:wav|mp3))"\)/g)].map(m => m[1]);
  return load("../src/feedback/nativeFeedback.ts", {
    "expo-audio": { createAudioPlayer, setAudioModeAsync: async () => {},
      preload: async () => {}, clearPreloadedSource: async () => {} }, "expo-haptics": {},
    ...Object.fromEntries(files.map(file => [file, file])),
  }).nativeFeedbackPort();
}

test("ambient music yields to cues, restores after cleanup and never resumes a Music OFF handle", async () => {
  const players = [];
  const port = nativePort(source => {
    const player = { source, volume: 0, plays: 0, paused: false, removed: 0,
      play() { this.plays++; this.paused = false; }, pause() { this.paused = true; },
      remove() { this.removed++; },
      addListener(_, status) { this.status = status; return { remove() {} }; } };
    players.push(player); return player;
  });
  await port.prepare(); port.music();
  const music = players[0];
  assert.equal(music.volume, .12);
  const first = port.effect("complete"), cue = players[1];
  assert.equal(music.volume, .04); assert.equal(cue.volume, .3);
  cue.status({ didJustFinish: true }); await first;
  assert.equal(music.volume, .12); assert.equal(music.plays, 1, "restoring gain cannot restart the loop");

  const second = port.effect("level"), nextCue = players[2];
  assert.equal(music.volume, .04);
  port.stopMusic(); assert.equal(music.volume, 0); assert.equal(music.paused, true);
  nextCue.status({ didJustFinish: true }); await second;
  assert.equal(music.volume, 0); assert.equal(music.plays, 1); assert.equal(music.removed, 1);
  assert.equal(players.length, 3, "late cue cleanup creates no replacement music player");

  const third = port.effect("reward"), activeCue = players[3];
  port.music(); port.music(); const restarted = players[4];
  assert.equal(restarted.volume, .04, "explicit Music ON during a cue starts at the ducked gain");
  activeCue.status({ didJustFinish: true }); await third;
  assert.equal(restarted.volume, .12); assert.equal(restarted.plays, 1);
  port.stop();
});

test("failed cue playback restores ambient gain and releases the failed cue without restarting music", async () => {
  const players = [];
  const port = nativePort(source => {
    const player = { source, plays: 0, removed: 0, pause() {}, remove() { this.removed++; },
      play() { this.plays++; if (source.endsWith("complete.wav")) throw new Error("cue unavailable"); },
      addListener() { return { remove() {} }; } };
    players.push(player); return player;
  });
  await port.prepare(); port.music();
  await assert.rejects(port.effect("complete"), /cue unavailable/);
  assert.equal(players[0].volume, .12); assert.equal(players[0].plays, 1);
  assert.equal(players[1].removed, 1); assert.equal(players[1].volume, 0);
  port.stop();
});

test("native playback/setup failures release players immediately and the next sound can recover", async () => {
  for (const failure of ["volume", "listener", "play"]) {
    let fail = true;
    const players = [];
    const port = nativePort(() => {
      const player = { removed: 0, unsubscribed: 0, remove() { this.removed++; },
        set volume(_) { if (fail && failure === "volume") throw new Error(failure); },
        addListener(_, status) {
          if (fail && failure === "listener") throw new Error(failure);
          this.status = status; return { remove: () => { this.unsubscribed++; } };
        }, play() { if (fail && failure === "play") throw new Error(failure); } };
      players.push(player); return player;
    });
    await port.prepare();
    await assert.rejects(port.effect("complete"), new RegExp(failure));
    assert.equal(players[0].removed, 1, `${failure}: no player retained until the timeout`);
    assert.equal(players[0].unsubscribed, failure === "play" ? 1 : 0);
    fail = false;
    const next = port.effect("level"); players[1].status({ didJustFinish: true }); await next;
    port.stop(); assert.equal(players[0].removed, 1); assert.equal(players[1].removed, 1);
  }
  let attempts = 0, removed = 0;
  const port = nativePort(() => ({ remove() { removed++; }, play() { if (++attempts === 1) throw new Error("music failed"); } }));
  await port.prepare(); assert.throws(() => port.music(), /music failed/); assert.equal(removed, 1);
  port.music(); port.music(); assert.equal(attempts, 2); port.stop(); assert.equal(removed, 2);
});

test("overlapping effects, invalidated handles and missing completion events cannot leave owned playback behind", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const players = [];
  const port = nativePort(() => {
    const player = { removed: 0, unsubscribed: 0, play() {},
      remove() { this.removed++; if (this.failRemove) throw new Error("native handle invalid"); },
      addListener(_, status) { this.status = status; return { remove: () => {
        this.unsubscribed++; if (this.failRemove) throw new Error("listener invalid");
      } }; } };
    players.push(player); return player;
  });
  await port.prepare(); port.music();
  const first = port.effect("complete"), second = port.effect("equip");
  await first; assert.equal(players[1].removed, 1, "a new effect disposes its predecessor before playback");
  players[0].failRemove = true; players[2].failRemove = true;
  assert.doesNotThrow(() => port.stop()); await second;
  assert.equal(players[0].removed, 1); assert.equal(players[2].removed, 1); assert.equal(players[2].unsubscribed, 1);
  players[2].status({ didJustFinish: true }); port.stop(); assert.equal(players[2].removed, 1);
  const interrupted = port.effect("reward"); t.mock.timers.tick(2500); await interrupted;
  assert.equal(players[3].removed, 1); assert.equal(players[3].unsubscribed, 1);
});

test("saved music opt-in survives restart independently; absent or malformed preferences never enable it", async () => {
  const f = fixture(); await f.engine.hydrate();
  f.engine.set("music", true); f.engine.set("sounds", true); f.engine.set("haptics", true); await tick();
  const restored = fixture(f.writes.at(-1)[1]); await restored.engine.hydrate(); await tick();
  assert.equal(restored.engine.getSnapshot().music, true);
  assert.equal(restored.calls.filter(c => c === "music").length, 1);
  restored.engine.lifecycle("account", false); const before = restored.calls.length;
  restored.engine.confirmed("inactive", ["complete"]); await tick(); assert.equal(restored.calls.length, before);
  restored.engine.lifecycle("account", true); await tick();
  for (let i = 0; i < 20; i++) restored.engine.lifecycle("account", true);
  await tick(); assert.equal(restored.calls.filter(c => c === "music").length, 2, "tab changes keep a single owner");
  const invalid = fixture("invalid JSON"); await invalid.engine.hydrate(); assert.equal(invalid.engine.getSnapshot().music, false);
});

test("root provider follows actual AppState events and removes its listener and playback owner on unmount", async () => {
  const f = fixture('{"music":true,"sounds":true}');
  const listeners = new Set(); let cleanup, state;
  const { GameFeedbackProvider } = load("../src/context/GameFeedbackContext.tsx", {
    "react/jsx-runtime": createRequire(import.meta.url)("react/jsx-runtime"),
    react: { createContext: () => ({ Provider: "Provider" }),
      useState: initial => [state ??= initial()], useEffect: run => { cleanup = run(); } },
    "react-native": { AppState: { currentState: "active", addEventListener: (event, listener) => {
      assert.equal(event, "change"); listeners.add(listener); return { remove: () => listeners.delete(listener) };
    } } },
    "@react-native-async-storage/async-storage": { __esModule: true, default: f.storage },
    "../feedback/gameFeedback": { GameFeedback }, "../feedback/nativeFeedback": { nativeFeedbackPort: () => f.port },
    "./AuthContext": { useAuth: () => ({ user: { id: "account", onboardingCompleted: true } }) },
  });
  GameFeedbackProvider({ children: null }); await tick();
  assert.equal(f.calls.filter(c => c === "music").length, 1); assert.equal(listeners.size, 1);
  for (const status of ["inactive", "background"]) {
    for (const listener of listeners) listener(status);
    assert.equal(f.calls.at(-1), "stop");
    state.confirmed(status, ["complete"]); await tick(); assert.equal(f.calls.includes("complete"), false);
  }
  for (const listener of listeners) listener("active"); await tick();
  assert.equal(f.calls.filter(c => c === "music").length, 2);
  cleanup(); assert.equal(listeners.size, 0); assert.equal(f.calls.at(-1), "stop");
  state.confirmed("unmounted", ["complete"]); await tick(); assert.equal(f.calls.includes("complete"), false);
});

test("original media has bounded bundled size, matching PCM format, distinct effects and recorded provenance", () => {
  const directory = new URL("../assets/audio/", import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith(".wav"));
  assert.equal(files.length, 7); let bytes = 0; const effects = new Set();
  for (const file of files) {
    const wav = readFileSync(new URL(file, directory)); bytes += wav.length;
    assert.equal(wav.toString("ascii", 0, 4), "RIFF"); assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 22050); assert.equal(wav.readUInt16LE(34), 16);
    if (file !== "wayfarer.wav") effects.add(wav.toString("base64"));
  }
  assert.equal(effects.size, 6); assert.ok(bytes < 1_700_000);
  assert.match(readFileSync(new URL("LICENSE.txt", directory), "utf8"), /CC0 1.0 Universal/);
});

test("only a confirmed new-account path can enable an unset preference; all legacy/explicit OFF choices win", async () => {
  for (const saved of ['{"music":false}', '{}', 'null', 'invalid', '{"sounds":true}']) {
    const f = fixture(saved); await f.engine.hydrate(); await f.engine.newAccountDefaults(); await tick();
    assert.equal(f.engine.getSnapshot().music, false); assert.equal(f.calls.includes("music"), false);
  }
  const existingUnset = fixture(); await existingUnset.engine.hydrate(); await tick();
  assert.equal(existingUnset.engine.getSnapshot().music, false, "an existing login with no saved record is ambiguous and stays OFF");
  const fresh = fixture(); await fresh.engine.newAccountDefaults(); await tick();
  assert.equal(fresh.engine.getSnapshot().music, true); assert.equal(fresh.calls.filter(c => c === "music").length, 1);
  const restored = fixture(fresh.writes.at(-1)[1]); await restored.engine.hydrate(); assert.equal(restored.engine.getSnapshot().music, true);
  const optedOut = fixture(); await optedOut.engine.hydrate(); optedOut.engine.set("music", false);
  await optedOut.engine.newAccountDefaults(); assert.equal(optedOut.engine.getSnapshot().music, false);
});

test("Music OFF cancels a pending start immediately without stopping or invalidating independent SFX", async () => {
  const pending = deferred(), f = fixture('{"music":true,"sounds":true,"haptics":true}', pending.promise);
  let musicStops = 0, effectStops = 0;
  f.port.stopMusic = () => musicStops++; f.port.stopEffects = () => effectStops++;
  await f.engine.hydrate(); f.engine.confirmed("confirmed", ["complete"]);
  f.engine.set("music", false); assert.equal(musicStops, 2); assert.equal(effectStops, 0);
  pending.resolve(); await tick(); assert.equal(f.calls.includes("music"), false); assert.equal(f.calls.includes("complete"), true);
  f.engine.lifecycle("account", false); f.engine.lifecycle("account", true); await tick();
  assert.equal(f.calls.includes("music"), false, "resume cannot resurrect music after OFF");
  f.engine.set("haptics", false); assert.equal(f.calls.filter(c => c === "complete").length, 1);
});

test("SFX OFF stops queued effects without restarting or stopping music; haptic toggles leave audio alone", async () => {
  const f = fixture('{"music":true,"sounds":true}'); let musicStops = 0, effectStops = 0;
  f.port.stopMusic = () => musicStops++; f.port.stopEffects = () => effectStops++;
  await f.engine.hydrate(); await tick(); const started = f.calls.filter(c => c === "music").length;
  f.engine.confirmed("pending", ["complete"]); f.engine.set("sounds", false); await tick();
  assert.equal(effectStops, 1); assert.equal(musicStops, 1); assert.equal(f.calls.filter(c => c === "music").length, started);
  assert.equal(f.calls.includes("complete"), false);
  f.engine.set("haptics", true); f.engine.interaction(); f.engine.interaction(); f.engine.failure(); f.engine.acknowledge();
  assert.deepEqual(f.calls.filter(c => c.startsWith("haptic:")), ["haptic:tap", "haptic:error", "haptic:success"]);
  assert.equal(musicStops, 1);
});

test("native Music OFF explicitly mutes and pauses retained AVPlayers before removing them, leaving SFX playing", async () => {
  const players = [], order = [];
  const port = nativePort(() => {
    const p = { volume: .3, removed: 0, pause() { order.push("pause"); this.paused = true; }, play() { this.paused = false; },
      remove() { order.push("remove"); this.removed++; }, addListener(_, listener) { this.status = listener; return { remove() {} }; } };
    players.push(p); return p;
  });
  await port.prepare(); port.music(); const effect = port.effect("complete");
  port.stopMusic(); assert.equal(players[0].volume, 0); assert.equal(players[0].paused, true);
  assert.deepEqual(order, ["pause", "remove"]); assert.equal(players[1].removed, 0);
  port.stopMusic(); assert.equal(players[0].removed, 1);
  players[1].status({ didJustFinish: true }); await effect; assert.equal(players[1].paused, true);
});

test("nested press listeners deduplicate the same native event and tolerate an absent feedback provider", () => {
  let owner = { interaction: kind => calls.push(kind) }; const calls = [];
  const context = load("../src/context/GameFeedbackContext.tsx", {
    "react/jsx-runtime": createRequire(import.meta.url)("react/jsx-runtime"),
    react: { createContext: () => ({}), useContext: () => owner }, "react-native": {},
    "@react-native-async-storage/async-storage": {}, "../feedback/gameFeedback": { GameFeedback },
    "../feedback/nativeFeedback": {}, "./AuthContext": {},
  });
  const inner = context.useInteractionFeedback(), outer = context.useInteractionFeedback();
  const nativeEvent = {}; inner("selection", { nativeEvent }); outer("tap", { nativeEvent });
  assert.deepEqual(calls, ["selection"]);
  const buttonEvent = {}; inner("button", { nativeEvent: buttonEvent }); outer("tap", { nativeEvent: buttonEvent });
  assert.deepEqual(calls, ["selection", "button"]);
  owner = null; assert.doesNotThrow(() => context.useInteractionFeedback()("tap", { nativeEvent: {} }));
});

test("regular buttons use Medium while taps, tabs, selections and reward haptics retain their policy", async () => {
  const calls = [], source = readFileSync(new URL("../src/feedback/nativeFeedback.ts", import.meta.url), "utf8");
  const files = [...source.matchAll(/require\("([^\"]+\.(?:wav|mp3))"\)/g)].map(m => m[1]);
  const { nativeFeedbackPort } = load("../src/feedback/nativeFeedback.ts", {
    "expo-haptics": { impactAsync: async kind => calls.push(kind), selectionAsync: async () => calls.push("selection"),
      notificationAsync: async kind => calls.push(kind), ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
      NotificationFeedbackType: { Success: "success", Error: "error" } },
    ...Object.fromEntries(files.map(file => [file, file])),
  });
  const port = nativeFeedbackPort();
  for (const kind of ["button", "tap", "selection", "success", "celebration", "error"]) await port.haptic(kind);
  assert.deepEqual(calls, ["medium", "light", "selection", "success", "success", "error"]);
  const f = fixture('{"haptics":true}'); await f.engine.hydrate(); f.calls.length = 0;
  f.engine.interaction("button"); f.engine.interaction("button"); assert.deepEqual(f.calls, ["haptic:button"]);
  f.advance(); f.engine.set("haptics", false); f.engine.interaction("button"); assert.deepEqual(f.calls, ["haptic:button"]);
  f.engine.set("haptics", true); f.engine.lifecycle("account", false); f.calls.length = 0;
  f.engine.interaction("button"); assert.deepEqual(f.calls, [], "inactive/background buttons cannot vibrate");
});

test("short bundled effects preload without playback and pending warm-up is cleaned after shutdown", async () => {
  const pending = deferred(), loaded = [], cleared = [];
  const source = readFileSync(new URL("../src/feedback/nativeFeedback.ts", import.meta.url), "utf8");
  const files = [...source.matchAll(/require\("([^\"]+\.(?:wav|mp3))"\)/g)].map(match => match[1]);
  const { nativeFeedbackPort } = load("../src/feedback/nativeFeedback.ts", {
    "expo-audio": { setAudioModeAsync: async () => {}, createAudioPlayer: () => assert.fail("preloading must never play or create a playback owner"),
      preload: async source => { loaded.push(source); await pending.promise; }, clearPreloadedSource: async source => cleared.push(source) },
    "expo-haptics": {}, ...Object.fromEntries(files.map(file => [file, file])),
  });
  const port = nativeFeedbackPort(); const first = port.warm(), second = port.warm(); await tick();
  assert.equal(loaded.length, 6); assert.ok(loaded.every(source => source.endsWith(".wav")), "only short effects preload, not the ambient MP3");
  port.stop(); pending.resolve(); await Promise.all([first, second]); await tick();
  assert.deepEqual(cleared.sort(), loaded.sort());
});

test("visible victory cues replace previous playback once, without a second confirmation haptic", async () => {
  const f = fixture('{"sounds":true,"haptics":true}'); await f.engine.hydrate();
  const stops = []; f.port.stopEffects = clear => stops.push(clear);
  f.engine.confirmed("completion:first", ["complete"], undefined, true); await tick();
  assert.equal(f.calls.includes("complete"), false, "waiting receipts do not play invisible victory cues");
  f.engine.presented("first", "complete"); f.engine.presented("first", "complete"); await tick();
  assert.equal(f.calls.filter(call => call === "complete").length, 1);
  f.engine.confirmed("completion:second", ["level"], undefined, true);
  f.engine.presented("second", "level"); await tick();
  assert.deepEqual(stops, [false, false], "replace playback without throwing away preloaded sources");
  assert.deepEqual(f.calls.filter(call => call.startsWith("haptic:")), ["haptic:success", "haptic:celebration"]);
  assert.equal(f.calls.filter(call => call === "level").length, 1);
});
