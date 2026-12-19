/** Desktop notifications for the reviewer page. Every use of the browser's Notification API is here, and the
 *  browser objects are passed in, so tests use fakes and nothing real is ever shown from a test. Permission is
 *  asked for only through `request`, which the page calls from a click. */

export type NotificationState = 'default' | 'granted' | 'denied' | 'unsupported';

type ShownNotification = { onclick: (() => void) | null; close(): void };
type NotificationApi = {
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  new (title: string, options: { body: string; tag: string }): ShownNotification;
};

export type NotifierEnv = {
  Notification?: NotificationApi;
  document: { readonly visibilityState: DocumentVisibilityState; hasFocus(): boolean };
  window: { readonly isSecureContext: boolean; focus(): void };
};

/** What to show for an answer; `key` names the answer, once per round, and is the notification's tag. */
export type Announcement = { key: string; title: string; body: string };

/** The page's own browser objects, read when used. */
const browserEnv = (): NotifierEnv => ({
  get Notification() {
    return (globalThis as { Notification?: NotificationApi }).Notification;
  },
  document,
  window,
});

export function createNotifier(env: NotifierEnv = browserEnv()) {
  let announced: string | null = null;
  const api = () => (env.Notification && env.window.isSecureContext ? env.Notification : null);
  const permission = (): NotificationState => api()?.permission ?? 'unsupported';
  return {
    permission,
    /** Asks the browser for permission; call it only from a click. */
    async request(): Promise<NotificationState> {
      const notifications = api();
      if (!notifications) return 'unsupported';
      await notifications.requestPermission();
      return permission();
    },
    /** Whether the page is in front: visible and focused. */
    isAttentive: () => env.document.visibilityState === 'visible' && env.document.hasFocus(),
    /** Shows a desktop notification for an answer, once, and only when allowed and the reviewer is elsewhere.
     *  Clicking it brings the page forward and runs `onClick`. Returns whether one was shown. */
    announce(answer: Announcement, onClick: () => void): boolean {
      const notifications = api();
      if (answer.key === announced || permission() !== 'granted' || !notifications || this.isAttentive()) return false;
      announced = answer.key;
      const shown = new notifications(answer.title, { body: answer.body, tag: answer.key });
      shown.onclick = () => {
        env.window.focus();
        onClick();
        shown.close();
      };
      return true;
    },
  };
}
export type Notifier = ReturnType<typeof createNotifier>;
