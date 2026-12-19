import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Query } from '../../../application/review-model';
import { CommentBox } from './components/CommentBox';
import { CompareBar, RepoPicker } from './components/Toolbar';
import { StackBar } from './components/StackBar';
import { CommentThread } from './components/CommentThread';
import { AgentRounds } from './components/AgentRounds';
import { RoundPicker } from './components/RoundPicker';
import { RoundBody } from './components/RoundBody';
import { DiffView } from './components/DiffView';
import { PromptDialog } from './components/PromptDialog';
import { SendBatchDialog } from './components/SendBatchDialog';
import { InviteAgentDialog } from './components/InviteAgentDialog';
import { InvitationPanel } from './components/InvitationPanel';
import { CloseReviewDialog } from './components/CloseReviewDialog';
import { ClosureNote } from './components/ClosureNote';
import { SettingsDialog } from './components/SettingsDialog';
import { AnswerBanner, announcement } from './components/AnswerBanner';
import { createNotifier, type Notifier, type NotificationState } from './notifier';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { buildCommands, keyLabel, paletteItems, useShortcuts } from './commands';
import { CommandPalette } from './components/CommandPalette';
import { FileList } from './components/FileList';
import { Icon } from './components/Icon';
import { promptOptions, recordRecentBase, useSettings, type Layout, type Settings } from './settings';
import { ReviewContext, type ReviewCtx } from './review-context';
import { missingReviewerToken, type Session } from '../../../application/session';
import { reviewViewModel } from './view-model';
import { jumpToFileIndex } from './navigation';
import { describeTarget, type AgentReview, type Closure } from '../../../domain/agent-review';

/** The status dot's label for a closed agent review. */
function closedLabel(closure: Closure | null): string {
  if (closure?.by === 'agent') return 'Agent review · closed by the agent';
  if (closure?.verdict === 'approved') return 'Agent review · approved';
  if (closure?.verdict === 'approved-commit') return 'Agent review · approved, commit requested';
  if (closure?.verdict === 'dismissed') return 'Agent review · closed without approval';
  return 'Agent review · closed';
}

const shallowEqual = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

function ReviewBody({ session, locked, showResolved, onShowResolved, settings, onSettings, agent }: { session: Session; locked: boolean; showResolved: boolean; onShowResolved: (show: boolean) => void; settings: Settings; onSettings: (change: Partial<Settings>) => void; agent?: AgentReview }) {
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
  const ctx: ReviewCtx = {
    comments: visible,
    replies: agent?.replies,
    draft,
    textDrafts,
    beginDraft: session.beginDraft,
    setDraftText: session.setDraftText,
    cancelDraft: session.cancelDraft,
    submitDraft: session.submitDraft,
    openTextDraft: session.openTextDraft,
    setTextDraft: session.setTextDraft,
    cancelTextDraft: session.cancelTextDraft,
    addFileComment: (path, text) => session.submitTextDraft(`file:${path}`, { scope: 'file', path, text }),
    editComment: session.editComment,
    replyTo: session.replyTo,
    deleteComment: session.deleteComment,
    changeStatus: session.changeStatus,
    loadLines: session.loadFileLines,
  };
  return (
    <ReviewContext.Provider value={ctx}>
      <div class="layout">
        <FileList
          files={data?.files ?? []}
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
              onSubmit={async (text) => {
                await session.submitTextDraft('overall', { scope: 'overall', text });
              }}
            />
          )}
          {overall.length > 0 && <CommentThread comments={overall} />}
          {data ? (
            <DiffView files={data.files} layout={layout} viewedState={{ viewed: data.viewed, onViewed: session.setViewed, collapseViewed }} />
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

export function App({ session, notifier: given }: { session: Session; notifier?: Notifier }) {
  const [, render] = useState(0);
  const [notifier] = useState(() => given ?? createNotifier());
  const [permission, setPermission] = useState<NotificationState>(() => notifier.permission());
  const askPermission = () => void notifier.request().then(setPermission);
  // Set while an answer arrived that the reviewer has not looked at yet, for the tab title.
  const [unseen, setUnseen] = useState(false);
  const [settings, updateSettings] = useSettings();
  const baseTrigger = useRef<HTMLButtonElement>(null);
  const { layout } = settings;
  const setLayout = (l: Layout) => updateSettings({ layout: l });
  const [dialog, setDialog] = useState<'prompt' | 'send-batch' | 'close-review' | 'invite' | 'settings' | 'shortcuts' | 'palette' | null>(null);
  const [showResolved, setShowResolved] = useState(true);
  useEffect(() => {
    const off = session.subscribeSelector(
      (state) => [state.repoId, state.query, state.repos, state.branches, state.data, state.error, state.copyPending, state.agent, state.agentError, state.agentBusy, state.round, state.answer],
      () => render((n) => n + 1),
      shallowEqual,
    );
    void session.initialize();
    return () => {
      off();
      session.dispose();
    };
  }, [session]);
  const vm = reviewViewModel(session, showResolved);
  const { repoId, query, repos, branches, data, error, open, agent, agentMode, agentError, agentBusy, bindingMissing, reviewId, round } = vm;
  // A file to bring into view once all changes are back, after "Open in all changes" in a round.
  const [reveal, setReveal] = useState<string | null>(null);
  useEffect(() => {
    if (round || !reveal || !data) return;
    const index = data.files.findIndex((f) => f.path === reveal);
    setReveal(null);
    if (index >= 0) requestAnimationFrame(() => jumpToFileIndex(index));
  }, [round, reveal, data]);
  useEffect(() => {
    if (!round) return;
    // Esc leaves a round, unless a dialog or a menu takes it first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.modal-backdrop')) void session.showRound(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [round, session]);
  const latestRound = agent?.rounds.filter((r) => r.answeredAt !== null).at(-1);
  const answer = vm.answer;
  const answeredRound = answer ? agent?.rounds.find((r) => r.batchId === answer.batchId) : undefined;
  useEffect(() => {
    if (!repoId) return;
    try {
      localStorage.setItem('reviewer.view', JSON.stringify({ repoId, mode: query.mode, base: query.base }));
    } catch {
      /* unavailable */
    }
    if (!agentMode) {
      try {
        const params = new URLSearchParams(location.search);
        if (params.get('repo') !== repoId) {
          history.replaceState(null, '', `${location.pathname}?repo=${encodeURIComponent(repoId)}`);
        }
      } catch {
        /* unavailable */
      }
    }
  }, [repoId, query.mode, query.base, agentMode]);
  const copyPrompt = () => session.copyPrompt((text) => navigator.clipboard.writeText(text), promptOptions(settings));
  const preview = dialog === 'prompt' ? session.promptPreview(promptOptions(settings)) : null;
  const setQuery = (next: Query) => {
    if (next.mode === 'branch' && next.base) {
      updateSettings({ recentBases: recordRecentBase(settings.recentBases, next.base) });
    }
    void session.changeTarget(next);
  };
  // In an agent review the range is the review's: it holds while the agent works on a batch and once the review is closed.
  const targetLocked = agentMode && (!agent || agent.closed || !!agent.activeBatchId || agentBusy);
  const lockedReason = !targetLocked ? undefined
    : agent?.closed ? 'This review is closed.'
      : agent?.activeBatchId ? 'The agent is working on a batch; the compared range can change once it answers.'
        : 'The review is not ready.';
  const triggerSendToAgent = () => {
    if (settings.confirmSendToAgent) setDialog('send-batch');
    else void session.sendToAgent(open.map((c) => c.id));
  };
  const commands = buildCommands({
    // A round is read-only: its files can be jumped to but not marked as viewed or commented on.
    files: round ? round.files : data?.files ?? [],
    viewed: round ? {} : data?.viewed ?? {},
    setViewed: round ? () => {} : session.setViewed,
    canComment: !!data && !agent?.closed && !round,
    openGeneralComment: () => session.openTextDraft('overall'),
    openPrompt: agentMode ? null : () => setDialog('prompt'),
    sendToAgent: agentMode && agent && !agent.closed && !agent.activeBatchId && !agentBusy ? triggerSendToAgent : null,
    openCount: open.length,
    openSettings: () => setDialog('settings'),
    openShortcuts: () => setDialog('shortcuts'),
    openPalette: () => setDialog('palette'),
    toggleLayout: () => setLayout(layout === 'split' ? 'unified' : 'split'),
    toggleSidebar: () => updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed }),
    pickBase: !targetLocked && query.mode === 'branch' ? () => baseTrigger.current?.click() : null,
    toggleRound: !agentMode ? undefined : round || latestRound?.comparable ? () => void session.showLatestRound() : null,
    refresh: () => void session.refresh(),
  });
  const currentRepo = repos.find((r) => r.id === repoId);
  const repoName = currentRepo?.name;
  // A new answer: marked in the tab title and announced on the desktop, only while the reviewer is elsewhere.
  const markedRef = useRef<string | null>(null);
  useEffect(() => {
    // Each answer once: later polls of the same review must not mark or announce it again.
    if (!answer || markedRef.current === answer.batchId) return;
    markedRef.current = answer.batchId;
    if (!settings.notifyOnAnswer || notifier.isAttentive()) return;
    setUnseen(true);
    const round = agent?.rounds.find((r) => r.batchId === answer.batchId);
    notifier.announce(announcement(agent?.id ?? '', repoName ?? '', answer, round, agent?.replies ?? []), () => {
      if (round?.comparable) void session.showRound(answer.batchId);
    });
  }, [answer, agent, repoName, settings.notifyOnAnswer, notifier, session]);
  useEffect(() => {
    if (!unseen) return;
    const seen = () => {
      if (notifier.isAttentive()) setUnseen(false);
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
    document.title = unseen ? `● Agent answered — ${title}` : title;
  }, [repoName, unseen]);
  useShortcuts(commands);
  if (bindingMissing) return <div class="banner">{missingReviewerToken(reviewId ?? '')}</div>;
  // A review the page started waits for the agent that claims its invitation.
  const awaitingAgent = !!agent?.awaitingAgent && !agent.closed;
  const agentStatusLabel = agent?.closed ? closedLabel(agent.closure)
    : awaitingAgent ? 'Waiting for an agent to join' : agent?.agentConnected ? 'Agent connected' : 'No agent connected';
  const agentStatusKind = agent?.closed ? 'closed' : agent?.agentConnected && !awaitingAgent ? 'connected' : 'disconnected';
  return (
    <div class="app">
      <header class="topbar">
        <div class="topbar-row">
          <button
            class="icon-button"
            aria-label="File sidebar"
            aria-pressed={!settings.sidebarCollapsed}
            title={`${settings.sidebarCollapsed ? 'Show' : 'Hide'} the file sidebar ([)`}
            onClick={() => updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed })}
          >
            <Icon name="sidebar" />
          </button>
          {agentMode && <span class={`status-dot ${agentStatusKind}`} role="status" aria-label={agentStatusLabel} title={agentStatusLabel} />}
          <RepoPicker
            hideRepo={agentMode}
            repos={repos}
            repoId={repoId}
            branch={data?.branch}
            onRepo={session.selectRepo}
            onAddRepo={session.addRepo}
            onPickRepo={session.pickRepo}
          />
          <span class="spacer" />
          <button class="search-field" aria-label="Search files and commands" title="Command palette" onClick={() => setDialog('palette')}>
            <Icon name="search" />
            <span class="search-label">Search…</span>
            <kbd>{keyLabel(commands.find((c) => c.id === 'palette')!)}</kbd>
          </button>
          <button class="quiet with-label" aria-label="General comment" title="Comment on the whole change (c)" disabled={!data || !!agent?.closed || !!round} onClick={() => session.openTextDraft('overall')}>
            <Icon name="comment" /><span class="label">General comment</span>
          </button>
          <button class="icon-button" aria-label="Help and keyboard shortcuts" title="Help and keyboard shortcuts (?)" onClick={() => setDialog('shortcuts')}>
            <Icon name="help" />
          </button>
          <button class="icon-button" aria-label="Settings" title="Theme, font size, diff display… (,)" onClick={() => setDialog('settings')}>
            <Icon name="settings" />
          </button>
          {agentMode ? (
            <>
              <button disabled={!agent || agent.closed || agentBusy} onClick={() => setDialog('close-review')}>Close review</button>
              <button class={`primary with-count${agent?.activeBatchId ? ' agent-waiting' : ''}`} title="Send to agent (s)" aria-label={`Send to agent (${open.length})`} disabled={!agent || agent.closed || !!agent.activeBatchId || agentBusy || open.length === 0} onClick={triggerSendToAgent}>
                {agent?.activeBatchId ? (
                  <><span class="spinner" aria-hidden="true" /> Waiting for agent…</>
                ) : (
                  <>Send to agent <span class="count">{open.length}</span></>
                )}
              </button>
              {agent?.activeBatchId && settings.notifyOnAnswer && permission === 'default' && (
                <button class="quiet" title="Get a desktop notification when the agent answers" onClick={askPermission}>Notify me</button>
              )}
            </>
          ) : (
            <>
              <button class="quiet with-label" title="Start an agent review with these comments" disabled={!data || !session.canInvite} onClick={() => setDialog('invite')}>
                Invite agent
              </button>
              <button class="primary with-count" aria-label={`Copy as prompt (${open.length})`} onClick={() => setDialog('prompt')}>
                <Icon name="copy" /> Copy as prompt <span class="count">{open.length}</span>
              </button>
            </>
          )}
        </div>
        <div class="topbar-row subbar">
          <CompareBar
            branch={data?.branch}
            query={query}
            branches={branches}
            recentBases={settings.recentBases}
            baseTriggerRef={baseTrigger}
            onQuery={setQuery}
            onRefresh={() => void session.refresh()}
            disabled={targetLocked}
            lockedReason={lockedReason}
          />
          <span class="spacer" />
          {agent && <RoundPicker rounds={agent.rounds} current={round?.batchId ?? null} onPick={(batchId) => void session.showRound(batchId)} />}
          <div class="seg" role="group" aria-label="Layout">
            <button class={layout === 'unified' ? 'on' : ''} onClick={() => setLayout('unified')}>
              Unified
            </button>
            <button class={layout === 'split' ? 'on' : ''} onClick={() => setLayout('split')}>
              Split
            </button>
          </div>
        </div>
      </header>
      {branches?.stack && branches.stack.length >= 2 && (
        <StackBar layers={branches.stack} defaultBase={branches.defaultBase} query={query} onQuery={setQuery} disabled={targetLocked} lockedReason={lockedReason} />
      )}
      {agentError && <div class="banner" role="alert">{agentError}</div>}
      {awaitingAgent && (
        <InvitationPanel
          invitation={session.getState().invitation}
          busy={agentBusy}
          onCopy={(text) => navigator.clipboard.writeText(text).then(() => true, () => false)}
          onCancel={() => void session.cancelInvitation()}
        />
      )}
      {agent?.closed && agent.closure && <ClosureNote closure={agent.closure} />}
      {answer && (
        <AnswerBanner
          answer={answer}
          comparable={!!answeredRound?.comparable}
          onView={() => void session.showRound(answer.batchId)}
          onDismiss={session.acknowledgeAnswer}
        />
      )}
      {(error || vm.copyPending) && (
        <div class="banner">
          {error ?? 'Prompt copied. Confirmation is pending.'}{' '}
          {vm.copyPending && (
            <button onClick={() => void session.confirmCopy(vm.copyPending!)}>Retry confirmation</button>
          )}
        </div>
      )}
      {round ? (
        <RoundBody
          round={round}
          info={agent?.rounds.find((r) => r.batchId === round.batchId)}
          settings={settings}
          onSettings={updateSettings}
          onBack={() => void session.showRound(null)}
          onRetry={() => void session.showRound(round.batchId)}
          onOpenInFull={(path) => {
            setReveal(path);
            void session.showRound(null);
          }}
        />
      ) : (
        <ReviewBody locked={agentMode && (!agent || agent.closed)} key={`${repoId}:${query.mode}:${query.base ?? ''}:${query.head ?? ''}:${data?.branch ?? ''}`} session={session} showResolved={showResolved} onShowResolved={setShowResolved} settings={settings} onSettings={updateSettings} agent={agent ?? undefined} />
      )}
      {preview !== null && (
        <PromptDialog text={preview} count={open.length} onCopy={copyPrompt} onClose={() => setDialog(null)} onEditTemplate={() => setDialog('settings')} />
      )}
      {dialog === 'send-batch' && (
        // A send that settles late closes its own dialog only, never one opened since.
        <SendBatchDialog comments={open} busy={agentBusy} onSend={(ids) => session.sendToAgent(ids)} onClose={() => setDialog((d) => (d === 'send-batch' ? null : d))} />
      )}
      {dialog === 'invite' && data && (
        <InviteAgentDialog
          target={describeTarget(query, data.branch)}
          count={data.comments.filter((comment) => comment.status !== 'resolved').length}
          onInvite={session.inviteAgent}
          onClose={() => setDialog((d) => (d === 'invite' ? null : d))}
        />
      )}
      {dialog === 'close-review' && (
        <CloseReviewDialog
          activeBatch={!!agent?.activeBatchId}
          openComments={open.length}
          busy={agentBusy}
          onCloseReview={(verdict, note) => session.closeAgentReview(verdict, note)}
          onClose={() => setDialog((d) => (d === 'close-review' ? null : d))}
        />
      )}
      {dialog === 'palette' && (
        <CommandPalette
          items={paletteItems(commands, data?.files ?? [], agentMode ? null : { list: repos, current: repoId, switchTo: (id) => session.activate(id, query) })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'shortcuts' && <ShortcutsDialog commands={commands} onClose={() => setDialog(null)} />}
      {dialog === 'settings' && (
        <SettingsDialog
          settings={settings}
          onChange={updateSettings}
          onClose={() => setDialog(null)}
          {...(agentMode ? { notifications: { state: permission, request: askPermission } } : {})}
        />
      )}
    </div>
  );
}
