type Watch = { ready: Promise<void>; close: () => Promise<void> };
export type StartWatch = (path: string, onChange: () => void) => Watch;

export function createSubscriptions(startWatch: StartWatch, reportError: (error: unknown) => void) {
  type Listener = () => void;
  type Entry = { watch: Watch; listeners: Set<Listener>; ready: Promise<void> };
  const entries = new Map<string, Entry>();
  const closing = new Set<Promise<void>>();

  function close(path: string, entry: Entry): Promise<void> {
    if (entries.get(path) !== entry) return Promise.resolve();
    entries.delete(path);
    const done = entry.watch.close().finally(() => closing.delete(done));
    closing.add(done);
    return done;
  }

  return {
    subscribe(path: string, listener: Listener) {
      let entry = entries.get(path);
      if (!entry) {
        const listeners = new Set<Listener>();
        const watch = startWatch(path, () => {
          for (const notify of listeners) notify();
        });
        const created: Entry = {
          watch, listeners,
          ready: watch.ready.catch(async (error: unknown) => {
            await close(path, created).catch(reportError);
            throw error;
          }),
        };
        entries.set(path, created);
        entry = created;
      }
      const subscribed = entry;
      // One handle owns one subscription, even if the exact callback was subscribed twice.
      const notify = () => listener();
      subscribed.listeners.add(notify);
      return {
        ready: subscribed.ready,
        release() {
          if (subscribed.listeners.delete(notify) && subscribed.listeners.size === 0) {
            void close(path, subscribed).catch(reportError);
          }
        },
      };
    },
    async closeAll() {
      for (const [path, entry] of entries) {
        entry.listeners.clear();
        void close(path, entry).catch(reportError);
      }
      await Promise.allSettled(closing);
    },
  };
}
