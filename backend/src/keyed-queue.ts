/**
 * Per-key promise chain: tasks sharing a key run one at a time, in submission
 * order; tasks under different keys run independently. A failed task never
 * blocks the ones queued behind it (its rejection is still returned to its own
 * caller). Idle keys are dropped, so the map holds only keys with work queued.
 *
 * Used to serialize a player's seat changes with the meeting transitions and
 * media evictions they imply, so a quick re-sit can never be overtaken by the
 * tail of the stand before it.
 */
export interface KeyedQueue {
  run: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  /** Keys with queued or running work (test/introspection only). */
  size: () => number;
}

export function createKeyedQueue(): KeyedQueue {
  const tails = new Map<string, Promise<unknown>>();

  const run = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return result;
  };

  return { run, size: () => tails.size };
}
