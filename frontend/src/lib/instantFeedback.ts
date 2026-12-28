export type NotificationChange = {
  kind: "read" | "delete";
  ids: ReadonlySet<string>;
};

export function applyNotificationChanges<T extends { id: string; is_read: boolean }>(
  rows: T[],
  changes: readonly NotificationChange[],
): T[] {
  return changes.reduce((visible, change) => change.kind === "delete"
    ? visible.filter((row) => !change.ids.has(row.id))
    : visible.map((row) => change.ids.has(row.id) && !row.is_read ? { ...row, is_read: true } : row), rows);
}

// The server returns one shared slot count. Serialize the writes even when
// different riders are involved, and let each rider retain its own pending state.
export class TrainingPlanWrites {
  private tail: Promise<void> = Promise.resolve();
  private counts = new Map<string, number>();
  private generation = 0;
  private lastWrite = new Map<string, number>();
  private waiting: (readonly string[])[] = [];
  private shown: ReadonlySet<string> = new Set();
  private listeners = new Set<() => void>();

  get revision() { return this.generation; }
  /** Riders whose choice is being saved, on every page. The same set until it changes. */
  get savingIds() { return this.shown; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish() {
    this.shown = new Set([...this.counts.keys(), ...this.waiting.flat()]);
    for (const listener of this.listeners) listener();
  }

  /** Pressed, but not sent yet: shown as saving, while a read may still replace the plan. */
  hold(ids: readonly string[]): () => void {
    const held = [...ids];
    this.waiting.push(held);
    this.publish();
    return () => { this.waiting = this.waiting.filter((entry) => entry !== held); this.publish(); };
  }

  /** Ryttere, hvis plan er ved at blive gemt eller er gemt efter `revision`. */
  savedSince(revision: number): Set<string> {
    const ids = new Set(this.counts.keys());
    for (const [id, at] of this.lastWrite) if (at > revision) ids.add(id);
    return ids;
  }

  enqueue<T>(ids: readonly string[], write: () => Promise<T>): Promise<T> {
    const unique = new Set(ids);
    this.generation++;
    for (const id of unique) this.lastWrite.set(id, this.generation);
    for (const id of unique) this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
    this.publish();
    const result = this.tail.then(write).finally(() => {
      for (const id of unique) {
        const remaining = (this.counts.get(id) ?? 1) - 1;
        if (remaining > 0) this.counts.set(id, remaining);
        else this.counts.delete(id);
      }
      this.generation++;
      for (const id of unique) this.lastWrite.set(id, this.generation);
      this.publish();
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
