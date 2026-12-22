import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import type { Session } from '../../../application/session';
import type { AgentReview } from '../../../domain/agent-review';
import { AgentRounds } from './components/AgentRounds';
import { CommentBox } from './components/CommentBox';
import { CommentThread } from './components/CommentThread';
import { DiffView } from './components/DiffView';
import { FileList } from './components/FileList';
import { ReviewContext, type ReviewCtx } from './review-context';
import type { Settings } from './settings';
import { reviewViewModel } from './view-model';
import { ignoreWhitespace } from './whitespace';

export const shallowEqual = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

type Props = {
  session: Session;
  locked: boolean;
  showResolved: boolean;
  onShowResolved: (show: boolean) => void;
  settings: Settings;
  onSettings: (change: Partial<Settings>) => void;
  agent?: AgentReview;
  editorLink: ReviewCtx['editorLink'];
};

/** All changes of the review on screen, with its comments and the file sidebar. */
export function ReviewBody({ session, locked, showResolved, onShowResolved, settings, onSettings, agent, editorLink }: Props) {
  const { layout, collapseViewed } = settings;
  const [, render] = useState(0);
  useLayoutEffect(
    () =>
      session.subscribeSelector(
        (state) => [state.data, state.draft, state.textDrafts, state.error, state.repoId, state.query],
        () => render((n) => n + 1),
        shallowEqual,
      ),
    [session],
  );
  const {
    repoId,
    query,
    data,
    error,
    draft,
    comments: visible,
    overall,
    gone,
    textDrafts,
  } = reviewViewModel(session, showResolved);
  const files = useMemo(
    () => (settings.ignoreWhitespace ? ignoreWhitespace(data?.files ?? [], data?.comments ?? []) : data?.files ?? []),
    [settings.ignoreWhitespace, data],
  );
  const ctx: ReviewCtx = {
    comments: visible,
    replies: agent?.replies,
    draft,
    textDrafts,
    // A draft quotes the real diff, also when whitespace changes are not shown.
    beginDraft: (file, side, line, extend) => session.beginDraft(data?.files.find((f) => f.path === file.path) ?? file, side, line, extend),
    setDraftText: session.setDraftText,
    cancelDraft: session.cancelDraft,
    submitDraft: session.submitDraft,
    openTextDraft: session.openTextDraft,
    setTextDraft: session.setTextDraft,
    cancelTextDraft: session.cancelTextDraft,
    addFileComment: (path, text, label) => session.submitTextDraft(`file:${path}`, { scope: 'file', path, text, ...(label ? { label } : {}) }),
    editComment: session.editComment,
    replyTo: session.replyTo,
    deleteComment: session.deleteComment,
    changeStatus: session.changeStatus,
    loadLines: session.loadFileLines,
    loadImage: session.loadImage,
    notes: data?.notes,
    dismissNote: locked ? undefined : session.dismissNote,
    editorLink,
  };
  return (
    <ReviewContext.Provider value={ctx}>
      <div class="layout">
        <FileList
          files={files}
          comments={visible}
          viewed={data?.viewed ?? {}}
          onViewed={session.setViewed}
          hideViewed={settings.hideViewed}
          onHideViewed={(hideViewed) => onSettings({ hideViewed })}
          showResolved={showResolved}
          onShowResolved={onShowResolved}
          mode={settings.fileListMode}
          onModeChange={(fileListMode) => onSettings({ fileListMode })}
          sidebarWidth={settings.sidebarWidth}
          onSidebarWidth={(sidebarWidth) => onSettings({ sidebarWidth })}
          locked={locked}
        />
        {/* A closed review is read-only; its filters in the sidebar keep working. */}
        <fieldset class="content-lock" disabled={locked}>
        <main class="content">
          {agent && <AgentRounds rounds={agent.rounds} replies={agent.replies} onShowChanges={(batchId) => void session.showRound(batchId)} />}
          {textDrafts.overall && (
            <CommentBox
              key={`${repoId}:${query.mode}:${query.base ?? ''}:${data?.branch ?? ''}`}
              initial={textDrafts.overall.text}
              onTextChange={(text) => session.setTextDraft('overall', text)}
              onCancel={() => session.cancelTextDraft('overall')}
              onSubmit={async (text, label) => {
                await session.submitTextDraft('overall', { scope: 'overall', text, ...(label ? { label } : {}) });
              }}
            />
          )}
          {overall.length > 0 && <CommentThread comments={overall} />}
          {data ? (
            <DiffView files={files} layout={layout} viewedState={{ viewed: data.viewed, onViewed: session.setViewed, collapseViewed }} />
          ) : (
            !error && <div class="empty">Loading…</div>
          )}
          {gone.length > 0 && (
            <section class="file">
              <header class="file-head">
                <span class="path">Unplaced comments</span>
              </header>
              <div class="row-extra pad">
                <CommentThread comments={gone} />
              </div>
            </section>
          )}
        </main>
        </fieldset>
      </div>
    </ReviewContext.Provider>
  );
}
