import type { AgentReply, AgentRound } from '../../../../domain/agent-review';
import type { AnswerNotice } from '../../../../application/session';
import type { Announcement } from '../notifier';
import { counts } from './AgentRounds';

const replies = (count: number) => (count === 1 ? '1 reply' : `${count} replies`);

/** The longest summary line a notification carries. */
const SUMMARY_LENGTH = 100;

/** What a desktop notification says about an answer. The summary is the agent's text: only its first line, cut
 *  short, and as plain text, since a notification renders no markup. */
export function announcement(reviewId: string, repoName: string, answer: AnswerNotice, round: AgentRound | undefined, all: AgentReply[]): Announcement {
  const line = [repoName, counts(all.filter((reply) => reply.batchId === answer.batchId))].filter(Boolean).join(' · ');
  const summary = round?.summary?.split('\n')[0].trim() ?? '';
  const cut = summary.length > SUMMARY_LENGTH ? `${summary.slice(0, SUMMARY_LENGTH - 1)}…` : summary;
  return {
    key: `prless-${reviewId}-${answer.batchId}`,
    title: `prless: the agent answered round ${answer.number}`,
    body: cut ? `${line}\n${cut}` : line,
  };
}

/** The notice in the page that the agent answered while it was open. */
export function AnswerBanner(props: { answer: AnswerNotice; comparable: boolean; onView: () => void; onDismiss: () => void }) {
  const { answer } = props;
  return (
    <div class="answer-banner" role="status" aria-label="Agent answered">
      <span>The agent answered round {answer.number} ({replies(answer.replies)}).</span>
      {props.comparable && <button onClick={props.onView}>View round changes</button>}
      <button class="quiet" onClick={props.onDismiss}>Dismiss</button>
    </div>
  );
}
