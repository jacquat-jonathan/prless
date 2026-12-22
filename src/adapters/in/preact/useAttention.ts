import { useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../../../application/session';
import type { WorkspaceNotice } from '../../../application/workspace';
import { announcement } from './components/AnswerBanner';
import { noticeText } from './components/WorkspaceNotices';
import type { Notifier } from './notifier';
import { folderName } from './view-model';

type Unseen = 'Agent answered' | 'New review';

/** Tells a reviewer who is elsewhere that something waits for them, in the tab title and on the desktop: an answer in
 *  the review on screen, or news of another review. Each only once, and nothing while the page is in front. */
export function useAttention({ session, notifier, on, repoName, notices }: {
  session: Session; notifier: Notifier; on: boolean; repoName?: string; notices: WorkspaceNotice[];
}) {
  // Set while something arrived that the reviewer has not looked at yet, for the tab title.
  const [unseen, setUnseen] = useState<Unseen | null>(null);
  const { answer, agent } = session.getState();
  const markedRef = useRef<string | null>(null);
  useEffect(() => {
    // Each answer once: later polls of the same review must not mark or announce it again.
    if (!answer || markedRef.current === answer.batchId) return;
    markedRef.current = answer.batchId;
    if (!on || notifier.isAttentive()) return;
    setUnseen('Agent answered');
    const round = agent?.rounds.find((r) => r.batchId === answer.batchId);
    notifier.announce(announcement(agent?.id ?? '', repoName ?? '', answer, round, agent?.replies ?? []), () => {
      if (round?.comparable) void session.showRound(answer.batchId);
    });
  }, [answer, agent, repoName, on, notifier, session]);
  // What was told already, by review; a notice that is gone may come back for the next round.
  const toldRef = useRef(new Set<string>());
  useEffect(() => {
    const key = ({ kind, review }: WorkspaceNotice) => `${kind}-${review.reviewId}-${review.rounds}`;
    const fresh = notices.filter((notice) => !toldRef.current.has(key(notice)));
    toldRef.current = new Set(notices.map(key));
    if (!on || !fresh.length || notifier.isAttentive()) return;
    const notice = fresh.at(-1)!;
    setUnseen(notice.kind === 'answered' ? 'Agent answered' : 'New review');
    notifier.announce({ key: `prless-${key(notice)}`, title: `prless: ${folderName(notice.review.repoPath)}`, body: noticeText(notice) }, () => {});
  }, [notices, on, notifier]);
  useEffect(() => {
    if (!unseen) return;
    const seen = () => {
      if (notifier.isAttentive()) setUnseen(null);
    };
    window.addEventListener('focus', seen);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener('focus', seen);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [unseen, notifier]);
  useEffect(() => {
    const title = repoName ? `${repoName} — prless` : 'prless';
    document.title = unseen ? `● ${unseen} — ${title}` : title;
  }, [repoName, unseen]);
}
