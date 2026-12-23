import { ADVENTURE_KEY, newAdventure, readAdventure, type AdventureDraft } from "./adventure.ts";

type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown>; removeItem(key: string): Promise<unknown> };
type Snapshot = { draft: AdventureDraft | null; loaded: boolean; error: string | null };

/** One serialized durable draft. A failed local write never authorizes a server operation. */
export class AdventureStore {
  private state: Snapshot = { draft: null, loaded: false, error: null };
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private loadRequest: Promise<void> | null = null;
  private storage: Storage;
  private id: () => string;
  constructor(storage: Storage, id: () => string) { this.storage = storage; this.id = id; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<Snapshot>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }
  load = () => this.loadRequest ??= (async () => {
    try { this.publish({ draft: readAdventure(await this.storage.getItem(ADVENTURE_KEY)), loaded: true, error: null }); }
    catch { this.publish({ loaded: true, error: "Could not restore your adventure safely. Retry before continuing, or discard the local draft." }); }
  })();
  retry = async () => { this.loadRequest = null; await this.load(); };
  update = (change: (draft: AdventureDraft) => AdventureDraft): Promise<AdventureDraft> => {
    const operation = this.queue.then(async () => {
      if (!this.state.loaded || this.state.error) throw new Error("Restore or retry your saved adventure first.");
      const next = readAdventure(JSON.stringify(change(JSON.parse(JSON.stringify(this.state.draft ?? newAdventure(this.id()))))))!;
      const previous = this.state.draft;
      if (previous?.account.subject) {
        const inputs = (draft: AdventureDraft) => JSON.stringify({ id: draft.id, goal: draft.goal, priorities: draft.priorities,
          displayName: draft.displayName, subject: draft.account.subject, email: draft.account.email,
          quests: draft.quests.map(({ serverId: _serverId, ...quest }) => quest) });
        if (inputs(previous) !== inputs(next)
          || previous.quests.some(q => q.serverId && next.quests.find(n => n.id === q.id)?.serverId !== q.serverId)
          || (previous.sync.avatarSaved && JSON.stringify(previous.appearance) !== JSON.stringify(next.appearance))
          || ["avatarSaved", "finishStarted", "completed", "entered"].some(key => previous.sync[key as keyof AdventureDraft["sync"]] === true && next.sync[key as keyof AdventureDraft["sync"]] !== true)) {
          throw new Error("Account setup has started. Saved quest inputs and confirmations cannot be replaced.");
        }
      }
      try { await this.storage.setItem(ADVENTURE_KEY, JSON.stringify(next)); }
      catch { throw new Error("Could not save this step on your device. Your last saved adventure is intact. Please retry."); }
      this.publish({ draft: next });
      return next;
    });
    this.queue = operation.catch(() => {});
    return operation;
  };
  discard = (): Promise<void> => {
    const operation = this.queue.then(async () => {
      await this.storage.removeItem(ADVENTURE_KEY);
      this.publish({ draft: null, loaded: true, error: null });
    });
    this.queue = operation.catch(() => {});
    return operation;
  };
}
