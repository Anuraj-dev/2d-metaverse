/**
 * Per-key promise chain: tasks sharing a key run one at a time, in submission
 * order; tasks under different keys run independently. A failed task never
 * blocks the ones queued behind it (its rejection is still returned to its own
 * caller). Idle keys are dropped, so the map holds only keys with work queued.
 *
 * Used to serialize a player's seat changes with the meeting transitions and
 * media evictions they imply, so a quick re-sit can never be overtaken by the
 * tail of the stand before it. Client-driven work goes through `runBounded`,
 * which refuses a task once `limit` of them are already queued or running for
 * the key, so a stalled task cannot accumulate an unbounded backlog behind it;
 * internal work (cleanup, evictions) uses `run` and is never refused.
 */
export interface KeyedQueue {
  run: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  /**
   * Like `run`, but returns null (the task is dropped) while `limit` bounded
   * tasks are already queued or running for the key. Unbounded `run` tasks do
   * not count toward the limit.
   */
  runBounded: <T>(key: string, limit: number, task: () => Promise<T>) => Promise<T> | null;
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

  const bounded = new Map<string, number>();
  const runBounded = <T>(key: string, limit: number, task: () => Promise<T>): Promise<T> | null => {
    const count = bounded.get(key) ?? 0;
    if (count >= limit) return null;
    bounded.set(key, count + 1);
    const result = run(key, task);
    const release = (): void => {
      const left = (bounded.get(key) ?? 1) - 1;
      if (left <= 0) bounded.delete(key);
      else bounded.set(key, left);
    };
    void result.then(release, release);
    return result;
  };

  return { run, runBounded, size: () => tails.size };
}
