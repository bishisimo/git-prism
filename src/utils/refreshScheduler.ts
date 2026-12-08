/** Bounded per-key queue. Invalidations during a query supersede its result. */
export function createRefreshScheduler<T>(read: (key: string) => Promise<T>, concurrency = 3) {
  type Entry = { version: number; running: boolean; apply: (value: T) => void; fail: (error: unknown) => void; waiters: (() => void)[] };
  const entries = new Map<string, Entry>();
  let active = 0;
  function pump() {
    for (const [key, entry] of entries) {
      if (active >= concurrency) break;
      if (entry.running) continue;
      entry.running = true;
      active++;
      const version = entry.version;
      void (async () => {
        try {
          const value = await read(key);
          if (version === entry.version) entry.apply(value);
        } catch (error) {
          if (version === entry.version) entry.fail(error);
        } finally {
          active--;
          entry.running = false;
          if (version === entry.version) {
            entries.delete(key);
            entry.waiters.forEach(resolve => resolve());
          }
          pump();
        }
      })();
    }
  }
  return (key: string, apply: (value: T) => void, fail: (error: unknown) => void) => new Promise<void>(resolve => {
    const entry = entries.get(key);
    if (entry) {
      entry.version++;
      entry.apply = apply;
      entry.fail = fail;
      entry.waiters.push(resolve);
    } else entries.set(key, { version: 0, running: false, apply, fail, waiters: [resolve] });
    queueMicrotask(pump);
  });
}
