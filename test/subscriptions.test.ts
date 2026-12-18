import { describe, expect, it, vi } from 'vitest';
import { createSubscriptions } from '../src/adapters/in/http/subscriptions';

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { resolve, reject, promise };
}

describe('repository subscriptions', () => {
  it('shares one watcher, releases each handle and restarts after the last leaves', async () => {
    let changed = () => {};
    const close = vi.fn(async () => undefined);
    const start = vi.fn((_path: string, notify: () => void) => {
      changed = notify;
      return { ready: Promise.resolve(), close };
    });
    const subs = createSubscriptions(start, vi.fn());
    const listener = vi.fn();
    const a = subs.subscribe('/repo', listener);
    const b = subs.subscribe('/repo', listener);
    await Promise.all([a.ready, b.ready]);
    expect(start).toHaveBeenCalledTimes(1);
    changed();
    expect(listener).toHaveBeenCalledTimes(2);
    a.release();
    a.release();
    expect(close).not.toHaveBeenCalled();
    changed();
    expect(listener).toHaveBeenCalledTimes(3);
    b.release();
    expect(close).toHaveBeenCalledTimes(1);
    await subs.subscribe('/repo', listener).ready;
    expect(start).toHaveBeenCalledTimes(2);
    await subs.closeAll();
    expect(close).toHaveBeenCalledTimes(2);
    changed();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('cleans up a failed shared start and lets a later subscription retry', async () => {
    const start = deferred();
    const close = vi.fn(async () => undefined);
    const factory = vi.fn()
      .mockReturnValueOnce({ ready: start.promise, close })
      .mockReturnValueOnce({ ready: Promise.resolve(), close });
    const subs = createSubscriptions(factory, vi.fn());
    const a = subs.subscribe('/repo', vi.fn());
    const b = subs.subscribe('/repo', vi.fn());
    start.reject(new Error('watcher initialization failed'));
    expect(await Promise.allSettled([a.ready, b.ready])).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(close).toHaveBeenCalledTimes(1);
    await subs.subscribe('/repo', vi.fn()).ready;
    a.release();
    b.release();
    expect(close).toHaveBeenCalledTimes(1);
    await subs.closeAll();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('waits for asynchronous closes already in progress and reports a failed close', async () => {
    const closing = deferred();
    const failure = new Error('close failed');
    const report = vi.fn();
    const subs = createSubscriptions(() => ({ ready: Promise.resolve(), close: () => closing.promise }), report);
    const a = subs.subscribe('/repo', vi.fn());
    a.release();
    const done = subs.closeAll();
    closing.reject(failure);
    await done;
    expect(report).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it('can release a client before the watcher is ready', async () => {
    const starting = deferred();
    const close = vi.fn(async () => starting.resolve());
    const subs = createSubscriptions(() => ({ ready: starting.promise, close }), vi.fn());
    const sub = subs.subscribe('/repo', vi.fn());
    sub.release();
    await sub.ready;
    expect(close).toHaveBeenCalledTimes(1);
  });
});
