import type { AgentRound } from '../../../../domain/agent-review';
import type { RoundView } from '../../../../application/session';
import { ReviewContext, type ReviewCtx } from '../review-context';
import type { Settings } from '../settings';
import { DiffView } from './DiffView';
import { FileList } from './FileList';
import { Markdown } from './Markdown';
import { clockTime, UNAVAILABLE_ROUND } from './RoundPicker';

const nothing = async () => false;

/** A context in which nothing can be commented on or changed. */
function readOnlyContext(openInFull: (path: string) => void): ReviewCtx {
  return {
    comments: [], draft: null, textDrafts: {}, readOnly: true, openInFull, loadLines: null,
    beginDraft: () => {}, setDraftText: () => {}, cancelDraft: () => {}, submitDraft: nothing,
    openTextDraft: () => {}, setTextDraft: () => {}, cancelTextDraft: () => {},
    addFileComment: nothing, editComment: nothing, replyTo: nothing, deleteComment: nothing, changeStatus: nothing,
  };
}

/** What the agent changed during one round, read-only, in place of all changes. */
export function RoundBody(props: {
  round: RoundView;
  /** The round as the review lists it, for its times and summary. */
  info?: AgentRound;
  settings: Settings;
  onSettings: (change: Partial<Settings>) => void;
  onBack: () => void;
  onRetry: () => void;
  onOpenInFull: (path: string) => void;
}) {
  const { round, info, settings, onSettings, onBack } = props;
  const { number } = round;
  const back = <button onClick={onBack}>Back to all changes</button>;
  const span = info?.answeredAt
    ? `what changed between sending your comments (${clockTime(info.sentAt)}) and the agent's answer (${clockTime(info.answeredAt)})`
    : 'what changed while the agent worked on your comments';
  let content;
  if (round.status === 'loading') content = <div class="empty">Loading round {number}…</div>;
  else if (round.status === 'unavailable') content = <div class="empty">{UNAVAILABLE_ROUND}</div>;
  else if (round.status === 'error') {
    content = <div class="banner" role="alert">Could not show round {number}: {round.error} <button onClick={props.onRetry}>Retry</button></div>;
  } else if (!round.files.length) {
    content = <div class="empty">The agent changed no files in round {number}. Its answers are in the comment threads. {back}</div>;
  } else {
    content = (
      <ReviewContext.Provider value={readOnlyContext(props.onOpenInFull)}>
        <div class="layout">
          <FileList
            files={round.files}
            comments={[]}
            viewed={{}}
            mode={settings.fileListMode}
            onModeChange={(fileListMode) => onSettings({ fileListMode })}
            sidebarWidth={settings.sidebarWidth}
            onSidebarWidth={(sidebarWidth) => onSettings({ sidebarWidth })}
          />
          <main class="content">
            <DiffView files={round.files} layout={settings.layout} />
          </main>
        </div>
      </ReviewContext.Provider>
    );
  }
  return (
    <>
      <section class="round-strip" role="region" aria-label="Round changes">
        <div class="round-strip-text">
          <strong>Round {number}</strong> — {span}. Read-only.
          {/* The summary is the agent's text: it goes through the same element-only Markdown as comments. */}
          {info?.summary && <Markdown class="round-summary md" text={info.summary} />}
        </div>
        {back}
      </section>
      {content}
    </>
  );
}
