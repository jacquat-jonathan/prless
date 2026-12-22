import { describeTarget } from '../../../../domain/agent-review';
import type { WorkspaceNotice } from '../../../../application/workspace';
import { folderName } from '../view-model';


/** What a notice says, for the page and for a desktop notification. */
export function noticeText({ kind, review }: WorkspaceNotice): string {
  const about = `${folderName(review.repoPath)} (${describeTarget(review.target, review.branch)})`;
  return kind === 'joined' ? `An agent asks for your review of ${about}.` : `The agent answered your review of ${about}.`;
}

/** News of the reviews that are not on screen, each a click away. */
export function WorkspaceNotices(props: { notices: WorkspaceNotice[]; onOpen: (reviewId: string) => void; onDismiss: (reviewId: string) => void }) {
  return (
    <>
      {props.notices.map((notice) => {
        const { reviewId } = notice.review;
        return (
          <div key={reviewId} class="answer-banner" role="status" aria-label={notice.kind === 'joined' ? 'New review' : 'Answer in another review'}>
            <span>{noticeText(notice)}</span>
            <button onClick={() => props.onOpen(reviewId)}>Open</button>
            <button class="quiet" onClick={() => props.onDismiss(reviewId)}>Dismiss</button>
          </div>
        );
      })}
    </>
  );
}
