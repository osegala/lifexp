import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { apiError } from "../api/client";
import type { TaskCalendarResponse, TasksResponse } from "../types";
import { loadTaskCalendar } from "./occurrences";
import { loadCalendarPages } from "./calendarLoader";

export function useTaskCalendar(accountId: string | undefined, time: TasksResponse["time"] | undefined, from: string, to: string, enabled = true) {
  const scope = JSON.stringify([accountId, time?.date, time?.timeZone, from, to]);
  const active = useRef(scope); active.current = scope;
  const focused = useRef(enabled); focused.current = enabled;
  const generation = useRef(0);
  const cache = useRef(new Map<string, { data: TaskCalendarResponse; at: number }>());
  const unavailableAccounts = useRef(new Set<string>());
  const inflight = useRef(new Map<string, Promise<void>>());
  const [state, setState] = useState<{ scope: string; data: TaskCalendarResponse | null; loading: boolean; error: string; unavailable: boolean }>({ scope, data: null, loading: false, error: "", unavailable: false });
  const refresh = useCallback((force = false): Promise<void> => {
    if (!enabled || AppState.currentState !== "active" || !accountId || !time || !from || !to) return Promise.resolve();
    if (!force && unavailableAccounts.current.has(accountId)) {
      setState({ scope, data: null, loading: false, unavailable: true,
        error: "Calendar history needs the occurrence scheduling update. Today and tomorrow still use your saved schedule." });
      return Promise.resolve();
    }
    const existing = inflight.current.get(scope); if (existing) return existing;
    const cached = cache.current.get(scope);
    if (!force && cached && Date.now() - cached.at < 60_000) {
      setState({ scope, data: cached.data, loading: false, error: "", unavailable: false }); return Promise.resolve();
    }
    const version = generation.current;
    setState({ scope, data: cached?.data ?? null, loading: true, error: "", unavailable: false });
    const request = loadCalendarPages((account, query) => {
      if (!focused.current || AppState.currentState !== "active" || version !== generation.current || active.current !== scope) {
        throw Object.assign(new Error("Calendar loading was superseded."), { code: "CALENDAR_SUPERSEDED" });
      }
      return loadTaskCalendar(account, query);
    }, accountId, from, to).then(data => {
      if (version !== generation.current || active.current !== scope) return;
      // The legacy snapshot may have crossed midnight or changed timezone. Do
      // not authorize from mismatched clocks; the next legacy refresh rekeys us.
      if (data.time.date !== time.date || data.time.timeZone !== time.timeZone) throw new Error("Your calendar day changed. Refresh tasks to continue.");
      if (cache.current.size >= 3) cache.current.delete(cache.current.keys().next().value!);
      cache.current.set(scope, { data, at: Date.now() });
      unavailableAccounts.current.delete(accountId);
      setState({ scope, data, loading: false, error: "", unavailable: false });
    }).catch(error => {
      if (version !== generation.current || active.current !== scope) return;
      if (error?.code === "CALENDAR_SUPERSEDED") return;
      cache.current.delete(scope);
      const unavailable = error?.code === "OCCURRENCE_API_UNAVAILABLE";
      if (unavailable) unavailableAccounts.current.add(accountId);
      setState({ scope, data: null, loading: false, unavailable,
        error: unavailable ? "Calendar history needs the occurrence scheduling update. Today and tomorrow still use your saved schedule." : apiError(error, "Could not load the calendar. Please retry.").message });
    }).finally(() => { if (inflight.current.get(scope) === request) inflight.current.delete(scope); });
    inflight.current.set(scope, request);
    return request;
  }, [accountId, time, from, to, scope, enabled]);
  const invalidate = useCallback(() => { generation.current++; cache.current.clear(); inflight.current.clear(); setState(value => ({ ...value, data: null })); }, []);
  useEffect(() => { void refresh(); const timer = setInterval(() => { if (AppState.currentState === "active") void refresh(); }, 60_000);
    const subscription = AppState.addEventListener("change", value => { if (value === "active") void refresh(true); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [refresh]);
  useEffect(() => () => { active.current = ""; generation.current++; cache.current.clear(); unavailableAccounts.current.clear(); }, []);
  return { ...(state.scope === scope ? state : { data: null, loading: true, error: "", unavailable: false }), refresh, invalidate };
}
