import { describe, expect, it, vi } from 'vitest';
import { createNotifier, type NotifierEnv } from '../../src/adapters/in/preact/notifier';

/** A stand-in for the browser's Notification: records what would be shown, shows nothing. */
function fakeNotification(permission: NotificationPermission, answer: NotificationPermission = 'granted') {
  const shown: FakeNotification[] = [];
  class FakeNotification {
    static permission = permission;
    static requestPermission = vi.fn(async () => {
      FakeNotification.permission = answer;
      return answer;
    });
    onclick: (() => void) | null = null;
    close = vi.fn();
    constructor(readonly title: string, readonly options: { body?: string; tag?: string }) {
      shown.push(this);
    }
  }
  return { Notification: FakeNotification, shown };
}

function env({ permission = 'granted', secure = true, visible = 'hidden', focused = false, api = true }: {
  permission?: NotificationPermission; secure?: boolean; visible?: DocumentVisibilityState; focused?: boolean; api?: boolean;
} = {}) {
  const fake = fakeNotification(permission);
  const focus = vi.fn();
  const value: NotifierEnv = {
    ...(api ? { Notification: fake.Notification } : {}),
    document: { visibilityState: visible, hasFocus: () => focused },
    window: { isSecureContext: secure, focus },
  };
  return { value, fake, focus };
}

const answer = { key: 'prless-review-batch', title: 'prless: the agent answered', body: 'Round 2 · 1 fixed · repo' };

describe('notifier', () => {
  it('reports the permission, or unsupported without the API or a secure context', () => {
    expect(createNotifier(env({ permission: 'default' }).value).permission()).toBe('default');
    expect(createNotifier(env({ permission: 'denied' }).value).permission()).toBe('denied');
    expect(createNotifier(env({ permission: 'granted' }).value).permission()).toBe('granted');
    expect(createNotifier(env({ api: false }).value).permission()).toBe('unsupported');
    expect(createNotifier(env({ secure: false }).value).permission()).toBe('unsupported');
  });

  it('asks for permission only when asked to, and never where it is unsupported', async () => {
    const { value, fake } = env({ permission: 'default' });
    const notifier = createNotifier(value);
    expect(fake.Notification.requestPermission).not.toHaveBeenCalled();
    expect(await notifier.request()).toBe('granted');
    expect(fake.Notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(notifier.permission()).toBe('granted');
    const insecure = env({ permission: 'default', secure: false });
    expect(await createNotifier(insecure.value).request()).toBe('unsupported');
    expect(insecure.fake.Notification.requestPermission).not.toHaveBeenCalled();
  });

  it('knows whether the reviewer is looking at the page', () => {
    expect(createNotifier(env({ visible: 'visible', focused: true }).value).isAttentive()).toBe(true);
    expect(createNotifier(env({ visible: 'visible', focused: false }).value).isAttentive()).toBe(false);
    expect(createNotifier(env({ visible: 'hidden', focused: true }).value).isAttentive()).toBe(false);
  });

  it('shows one notification with the round\'s tag when allowed and the reviewer is elsewhere', () => {
    const { value, fake } = env();
    const notifier = createNotifier(value);
    expect(notifier.announce(answer, vi.fn())).toBe(true);
    expect(fake.shown).toHaveLength(1);
    expect(fake.shown[0].title).toBe('prless: the agent answered');
    expect(fake.shown[0].options).toEqual({ body: 'Round 2 · 1 fixed · repo', tag: 'prless-review-batch' });
    expect(notifier.announce(answer, vi.fn())).toBe(false);
    expect(fake.shown).toHaveLength(1);
  });

  it('shows nothing while the reviewer is looking, or without permission', () => {
    for (const options of [{ visible: 'visible' as const, focused: true }, { permission: 'default' as const }, { permission: 'denied' as const }, { api: false }]) {
      const { value, fake } = env(options);
      expect(createNotifier(value).announce(answer, vi.fn())).toBe(false);
      expect(fake.shown).toHaveLength(0);
    }
  });

  it('brings the page forward, runs the action and closes the notification when it is clicked', () => {
    const { value, fake, focus } = env();
    const onClick = vi.fn();
    createNotifier(value).announce(answer, onClick);
    fake.shown[0].onclick!();
    expect(focus).toHaveBeenCalled();
    expect(onClick).toHaveBeenCalled();
    expect(fake.shown[0].close).toHaveBeenCalled();
  });
});
