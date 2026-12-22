import { useEffect, useState } from 'preact/hooks';
import type { Session } from '../../../application/session';
import { App } from './App';
import type { Hub } from './hub';
import { createNotifier, type Notifier } from './notifier';

/** What the tab shows now and how to change it; the address bar follows. */
export type Navigator = {
  hub: Hub;
  current: () => { id: number; session: Session };
  subscribe: (listener: () => void) => () => void;
  start: () => () => void;
};

/** One tab for every repository and agent review: each has a session of its own, one at a time on screen. */
export function Workspace({ navigator, notifier: given }: { navigator: Navigator; notifier?: Notifier }) {
  const [notifier] = useState(() => given ?? createNotifier());
  const [shown, setShown] = useState(navigator.current);
  useEffect(() => {
    const off = navigator.subscribe(() => setShown(navigator.current()));
    const stop = navigator.start();
    return () => {
      off();
      stop();
    };
  }, [navigator]);
  // The key starts a page afresh for each review; the page that leaves ends its session.
  return <App key={shown.id} session={shown.session} hub={navigator.hub} notifier={notifier} />;
}
