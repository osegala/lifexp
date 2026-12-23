export type CompletionStage = "tap" | "pending" | "request" | "response" | "state" | "feedback" | "sound" | "presented" | "failed";
export type CompletionTrace = (stage: CompletionStage) => void;

/** Development-only monotonic durations. No receipt, title, account, URL or payload is accepted. */
export function startCompletionTrace(
  enabled = typeof __DEV__ !== "undefined" && __DEV__,
  now = () => performance.now(),
  write: (entry: { stage: CompletionStage; elapsedMs: number; networkMs?: number }) => void = entry => console.debug("[quest-timing]", entry),
): CompletionTrace | undefined {
  if (!enabled) return;
  const start = now();
  let request: number | undefined;
  const seen = new Set<CompletionStage>();
  return stage => {
    if (seen.has(stage)) return;
    seen.add(stage);
    const time = now();
    if (stage === "request") request = time;
    try {
      write({ stage, elapsedMs: Math.round((time - start) * 100) / 100,
        ...(stage === "response" && request !== undefined ? { networkMs: Math.round((time - request) * 100) / 100 } : {}) });
    } catch { /* A disconnected development logger must never interrupt completion. */ }
  };
}
