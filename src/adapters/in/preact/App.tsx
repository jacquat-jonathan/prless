import { useEffect, useRef, useState } from 'preact/hooks';
import type { Query } from '../../../application/review-model';
import { missingReviewerToken, type Session } from '../../../application/session';
import { isSha } from '../../../domain/prompt';
import { buildCommands, keyLabel, useShortcuts } from './commands';
import { AnswerBanner } from './components/AnswerBanner';
import { ClosureNote } from './components/ClosureNote';
import type { CommitRange } from './components/CommitBar';
import { Dialogs, type DialogName } from './components/Dialogs';
import { InvitationPanel } from './components/InvitationPanel';
import { RoundBody } from './components/RoundBody';
import { StackBar } from './components/StackBar';
import { TopBar } from './components/TopBar';
import { WorkspaceNotices } from './components/WorkspaceNotices';
import { editorLink } from './editor';
import { useWorkspace, type Hub } from './hub';
import { jumpToFileIndex } from './navigation';
import { createNotifier, type NotificationState, type Notifier } from './notifier';
import { ReviewBody, shallowEqual } from './ReviewBody';
import type { ReviewCtx } from './review-context';
import { recordRecentBase, useSettings, type Layout } from './settings';
import { useAttention } from './useAttention';
import { reviewViewModel } from './view-model';

/** The page of one review. With a hub it also shows, and switches to, everything else there is to review. */
export function App({ session, notifier: given, hub }: { session: Session; notifier?: Notifier; hub?: Hub }) {
  const [, render] = useState(0);
  const [notifier] = useState(() => given ?? createNotifier());
  const [permission, setPermission] = useState<NotificationState>(() => notifier.permission());
  const askPermission = () => void notifier.request().then(setPermission);
  const [settings, updateSettings] = useSettings();
  const baseTrigger = useRef<HTMLButtonElement>(null);
  const { layout } = settings;
  const setLayout = (l: Layout) => updateSettings({ layout: l });
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const { repos: allRepos, notices } = useWorkspace(hub, settings.openInThisTab);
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
  const knownRepos = allRepos ?? repos;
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
  const isCommit = !!query.base && isSha(query.base);
  const latestRound = agent?.rounds.filter((r) => r.answeredAt !== null).at(-1);
  const answer = vm.answer;
  const answeredRound = answer ? agent?.rounds.find((r) => r.batchId === answer.batchId) : undefined;
  useEffect(() => {
    if (!repoId) return;
    try {
      // Commits are looked at in passing: the next visit starts from the whole branch again.
      if (!isCommit) localStorage.setItem('reviewer.view', JSON.stringify({ repoId, mode: query.mode, base: query.base }));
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
  }, [repoId, query.mode, query.base, agentMode, isCommit]);
  // The commits shown and the range they were picked from, to go back to.
  const [narrowed, setNarrowed] = useState<{ repoId: string | null; from: Query; range: CommitRange } | null>(null);
  const shown = narrowed?.repoId === repoId && isCommit ? narrowed : null;
  const showCommits = (range: CommitRange) => {
    setNarrowed({ repoId, from: shown?.from ?? query, range });
    void session.changeTarget({ mode: 'branch', base: range.commits[range.last].parent!, head: range.commits[range.first].sha });
  };
  const leaveCommits = () => {
    const from = shown?.from ?? { mode: 'uncommitted' as const };
    setNarrowed(null);
    void session.changeTarget(from);
  };
  const commits = {
    range: shown?.range ?? null, move: showCommits, leave: leaveCommits,
    pick: !agentMode && session.listCommits && data ? () => setDialog('commits') : null,
  };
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
  // The same reason in a few words beside the controls; a review still loading needs none.
  const lockedHint = !targetLocked ? undefined
    : agent?.closed ? 'Locked: the review is closed'
      : agent?.activeBatchId ? 'Locked while the agent works'
        : undefined;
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
    toggleRound: !agentMode && !session.markLookedAt ? undefined
      : round || latestRound?.comparable || data?.lookedAt ? () => void session.showLatestRound() : null,
    ...(agentMode ? {} : { roundTitle: 'Show what changed since you last looked / back to all changes' }),
    ...(session.listCommits && !agentMode ? { pickCommits: isCommit ? null : commits.pick } : {}),
    ...(hub ? { openHistory: () => setDialog('history') } : {}),
    toggleWhitespace: () => updateSettings({ ignoreWhitespace: !settings.ignoreWhitespace }),
    refresh: () => void session.refresh(),
  });
  const currentRepo = knownRepos.find((r) => r.id === repoId);
  const repoName = currentRepo?.name;
  const switchRepo = (id: string) => {
    // A repository added elsewhere since this session began needs a new one, and so does leaving an agent review.
    if (hub && (agentMode || !repos.some((r) => r.id === id))) hub.openRepo(id);
    else session.selectRepo(id);
  };
  const linkTo: ReviewCtx['editorLink'] = currentRepo && settings.editor !== 'none'
    ? (path, line) => editorLink(settings.editor, settings.editorTemplate, currentRepo.path, path, line)
    : undefined;
  useAttention({ session, notifier, on: settings.notifyOnAnswer, repoName, notices });
  useShortcuts(commands);
  // The page belongs to the user who owns the review, so it can get a link of its own.
  const reopen = hub && reviewId && <button onClick={() => hub.openReview(reviewId, true)}>Open it here</button>;
  if (bindingMissing) return <div class="banner">{missingReviewerToken(reviewId ?? '')} {reopen}</div>;
  // A review the page started waits for the agent that claims its invitation.
  const awaitingAgent = !!agent?.awaitingAgent && !agent.closed;
  return (
    <div class="app">
      <TopBar
        session={session}
        vm={vm}
        hub={hub}
        repos={knownRepos}
        switchRepo={switchRepo}
        settings={settings}
        updateSettings={updateSettings}
        paletteKey={keyLabel(commands.find((c) => c.id === 'palette')!)}
        permission={permission}
        askPermission={askPermission}
        baseTrigger={baseTrigger}
        target={{ locked: targetLocked, reason: lockedReason, hint: lockedHint, change: setQuery }}
        commits={commits}
        openDialog={setDialog}
        onSend={triggerSendToAgent}
      />
      {branches?.stack && branches.stack.length >= 2 && (
        <StackBar layers={branches.stack} defaultBase={branches.defaultBase} query={query} onQuery={setQuery} disabled={targetLocked} lockedReason={lockedReason} />
      )}
      {hub && <WorkspaceNotices notices={notices} onOpen={(id) => hub.openReview(id)} onDismiss={hub.workspace.dismiss} />}
      {agentError && <div class="banner" role="alert">{agentError} {agentError === missingReviewerToken(reviewId ?? '') && reopen}</div>}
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
          editorLink={linkTo}
          onOpenInFull={(path) => {
            setReveal(path);
            void session.showRound(null);
          }}
        />
      ) : (
        <ReviewBody locked={agentMode && (!agent || agent.closed)} key={`${repoId}:${query.mode}:${query.base ?? ''}:${query.head ?? ''}:${data?.branch ?? ''}`} session={session} showResolved={showResolved} onShowResolved={setShowResolved} settings={settings} onSettings={updateSettings} agent={agent ?? undefined} editorLink={linkTo} />
      )}
      <Dialogs
        dialog={dialog}
        setDialog={setDialog}
        session={session}
        vm={vm}
        hub={hub}
        repos={knownRepos}
        switchRepo={switchRepo}
        settings={settings}
        updateSettings={updateSettings}
        commands={commands}
        notifications={{ state: permission, request: askPermission }}
        onPickCommits={showCommits}
      />
    </div>
  );
}
