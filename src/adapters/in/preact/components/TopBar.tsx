import { useState } from 'preact/hooks';
import type { Verdict } from '../../../../domain/types';
import type { Query, RepoInfo } from '../../../../application/review-model';
import { SINCE_VIEW, type Session } from '../../../../application/session';
import type { Hub } from '../hub';
import type { NotificationState } from '../notifier';
import type { Settings } from '../settings';
import type { reviewViewModel } from '../view-model';
import { AgentStatus } from './AgentStatus';
import { CLOSE_CHOICES } from './CloseReviewDialog';
import { CommitBar, type CommitRange } from './CommitBar';
import type { DialogName } from './Dialogs';
import { Dropdown } from './Dropdown';
import { Icon } from './Icon';
import { lookedAtLabel } from './RoundBody';
import { RoundPicker } from './RoundPicker';
import { CompareBar, RepoPicker } from './Toolbar';

const CLOSE_MENU = [{ options: CLOSE_CHOICES.map(({ verdict, label, hint }) => ({ value: verdict, label, hint })) }];

/** Marks the changes as looked at, and shows what came after the last mark. */
function LookedAt({ at, onMark, onShow }: { at: string | null; onMark: () => Promise<boolean>; onShow: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      {at && <button class="quiet" title="Show only what changed since then (d)" onClick={onShow}>New since {lookedAtLabel(at)}</button>}
      <button class="quiet" disabled={busy} title="Remember what the changes are now, to see later what is new" onClick={() => {
        setBusy(true);
        void onMark().finally(() => setBusy(false));
      }}>Mark as looked at</button>
    </>
  );
}

/** What is on screen and what to do with it: the review and its actions above, what it compares below. */
export function TopBar(props: {
  session: Session;
  vm: ReturnType<typeof reviewViewModel>;
  hub?: Hub;
  repos: RepoInfo[];
  switchRepo: (id: string) => void;
  settings: Settings;
  updateSettings: (change: Partial<Settings>) => void;
  paletteKey: string;
  permission: NotificationState;
  askPermission: () => void;
  baseTrigger: { current: HTMLButtonElement | null };
  target: { locked: boolean; reason?: string; hint?: string; change: (query: Query) => void };
  /** The commits shown instead of the whole range; `pick` is null where the review cannot be narrowed. */
  commits: { range: CommitRange | null; move: (range: CommitRange) => void; leave: () => void; pick: (() => void) | null };
  openDialog: (dialog: DialogName) => void;
  onSend: () => void;
}) {
  const { session, vm, hub, settings, updateSettings, permission, askPermission, baseTrigger, target, commits, openDialog, onSend } = props;
  const { repoId, query, branches, data, open, agent, agentMode, agentError, agentBusy, reviewId, round } = vm;
  const { layout } = settings;
  return (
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
        {agentMode && <AgentStatus agent={agent ?? null} failed={!!agentError} />}
        <RepoPicker
          hideRepo={agentMode}
          repos={props.repos}
          repoId={repoId}
          branch={data?.branch}
          onRepo={props.switchRepo}
          {...(hub ? {
            reviews: { list: hub.workspace.getState().reviews, current: reviewId, onOpen: (id: string) => hub.openReview(id) },
            onRemoveRepo: hub.removeRepo,
          } : {})}
          onAddRepo={session.addRepo}
          onPickRepo={session.pickRepo}
        />
        <span class="spacer" />
        <button class="search-field" aria-label="Search files and commands" title="Command palette" onClick={() => openDialog('palette')}>
          <Icon name="search" />
          <span class="search-label">Search…</span>
          <kbd>{props.paletteKey}</kbd>
        </button>
        <button class="quiet with-label" aria-label="General comment" title="Comment on the whole change (c)" disabled={!data || !!agent?.closed || !!round} onClick={() => session.openTextDraft('overall')}>
          <Icon name="comment" /><span class="label">General comment</span>
        </button>
        {hub && (
          <button class="icon-button" aria-label="Review history" title="Review history (h)" onClick={() => openDialog('history')}>
            <Icon name="history" />
          </button>
        )}
        <button class="icon-button" aria-label="Help and keyboard shortcuts" title="Help and keyboard shortcuts (?)" onClick={() => openDialog('shortcuts')}>
          <Icon name="help" />
        </button>
        <button class="icon-button" aria-label="Settings" title="Theme, font size, diff display… (,)" onClick={() => openDialog('settings')}>
          <Icon name="settings" />
        </button>
        {agentMode ? (
          <>
            {agent?.activeBatchId && settings.notifyOnAnswer && permission === 'default' && (
              <button class="quiet notify-me" title="Get a desktop notification when the agent answers" onClick={askPermission}>Notify me</button>
            )}
            <button class={`primary with-count${agent?.activeBatchId ? ' agent-waiting' : ''}`} title="Send to agent (s)" aria-label={`Send to agent (${open.length})`} disabled={!agent || agent.closed || !!agent.activeBatchId || agentBusy || open.length === 0} onClick={onSend}>
              {agent?.activeBatchId ? (
                <><span class="spinner" aria-hidden="true" /> Waiting for agent…</>
              ) : (
                <><Icon name="send" /><span class="count">{open.length}</span></>
              )}
            </button>
            <Dropdown
              label="Close review"
              title="Close review"
              icon="close-review"
              value=""
              groups={CLOSE_MENU}
              disabled={!agent || agent.closed || agentBusy}
              onChange={(verdict) => openDialog(`close-${verdict as Verdict}`)}
            />
          </>
        ) : (
          <>
            <button class="with-label" aria-label="Invite agent" title="Start an agent review with these comments" disabled={!data || !session.canInvite} onClick={() => openDialog('invite')}>
              <Icon name="invite" /><span class="label">Invite agent</span>
            </button>
            <button class="primary with-count" aria-label={`Copy as prompt (${open.length})`} onClick={() => openDialog('prompt')}>
              <Icon name="copy" /> Copy as prompt <span class="count">{open.length}</span>
            </button>
          </>
        )}
      </div>
      <div class="topbar-row subbar">
        {commits.range ? <CommitBar range={commits.range} onMove={commits.move} onBack={commits.leave} /> : (
          <>
            <CompareBar
              branch={data?.branch}
              query={query}
              branches={branches}
              recentBases={settings.recentBases}
              baseTriggerRef={baseTrigger}
              onQuery={target.change}
              onRefresh={() => void session.refresh()}
              disabled={target.locked}
              lockedReason={target.reason}
              lockedHint={target.hint}
            />
            {commits.pick && (
              <button class="icon-button" aria-label="Review by commit" title="Review one commit or a range (m)" onClick={commits.pick}>
                <Icon name="commit" />
              </button>
            )}
          </>
        )}
        <span class="spacer" />
        {!agentMode && session.markLookedAt && data && !round && !commits.range && <LookedAt at={data.lookedAt ?? null} onMark={session.markLookedAt} onShow={() => void session.showRound(SINCE_VIEW)} />}
        {agent && <RoundPicker rounds={agent.rounds} current={round?.batchId ?? null} onPick={(batchId) => void session.showRound(batchId)} />}
        <div class="seg" role="group" aria-label="Layout">
          <button class={layout === 'unified' ? 'on' : ''} onClick={() => updateSettings({ layout: 'unified' })}>
            Unified
          </button>
          <button class={layout === 'split' ? 'on' : ''} onClick={() => updateSettings({ layout: 'split' })}>
            Split
          </button>
        </div>
      </div>
    </header>
  );
}
