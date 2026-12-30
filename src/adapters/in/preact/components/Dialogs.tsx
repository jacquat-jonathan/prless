import { useEffect, useState } from 'preact/hooks';
import type { Verdict } from '../../../../domain/types';
import type { RepoInfo } from '../../../../application/review-model';
import type { Session } from '../../../../application/session';
import { reviewState } from '../../../../application/workspace';
import { describeTarget } from '../../../../domain/agent-review';
import { paletteItems, type Command } from '../commands';
import type { Hub } from '../hub';
import { promptOptions, type Settings } from '../settings';
import { folderName, type reviewViewModel } from '../view-model';
import { CLOSE_CHOICES, CloseReviewDialog } from './CloseReviewDialog';
import { CommandPalette } from './CommandPalette';
import { CommitDialog, type CommitRange } from './CommitBar';
import { HistoryDialog } from './HistoryDialog';
import { InviteAgentDialog } from './InviteAgentDialog';
import { PromptDialog } from './PromptDialog';
import { SendBatchDialog } from './SendBatchDialog';
import { SettingsDialog, type AgentNotesSetting, type NotificationsSetting } from './SettingsDialog';
import { ShortcutsDialog } from './ShortcutsDialog';

export type DialogName = 'prompt' | 'send-batch' | `close-${Verdict}` | 'invite' | 'settings' | 'shortcuts' | 'palette' | 'commits' | 'history';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The server's own setting, read when the settings open. */
function useAgentNotes(hub: Hub | undefined, open: boolean, onError: (error: string) => void): AgentNotesSetting {
  const [on, setOn] = useState<boolean>();
  const workspace = hub?.workspace;
  useEffect(() => {
    if (open && workspace) workspace.preferences().then((saved) => setOn(saved.agentNotes), (error: unknown) => onError(message(error)));
  }, [open, workspace, onError]);
  return { on, change: (agentNotes) => void workspace?.savePreferences({ agentNotes }).then((saved) => setOn(saved.agentNotes), (error: unknown) => onError(message(error))) };
}

/** The dialog that is open, if any. */
export function Dialogs(props: {
  dialog: DialogName | null;
  setDialog: (change: DialogName | null | ((current: DialogName | null) => DialogName | null)) => void;
  session: Session;
  vm: ReturnType<typeof reviewViewModel>;
  hub?: Hub;
  repos: RepoInfo[];
  switchRepo: (id: string) => void;
  settings: Settings;
  updateSettings: (change: Partial<Settings>) => void;
  commands: Command[];
  notifications: NotificationsSetting;
  onPickCommits: (range: CommitRange) => void;
}) {
  const { dialog, setDialog, session, vm, hub, settings, commands } = props;
  const { repoId, query, data, open, agent, agentMode, agentBusy, reviewId } = vm;
  const closing = CLOSE_CHOICES.find((choice) => dialog === `close-${choice.verdict}`)?.verdict;
  const agentNotes = useAgentNotes(hub, dialog === 'settings', session.reportError);
  const copyPrompt = () => session.copyPrompt((text) => navigator.clipboard.writeText(text), promptOptions(settings));
  const preview = dialog === 'prompt' ? session.promptPreview(promptOptions(settings)) : null;
  const reviews = (hub?.workspace.getState().reviews ?? [])
    .filter((review) => !review.closed && review.reviewId !== reviewId)
    .map((review) => ({
      id: `review:${review.reviewId}`, label: `Review ${folderName(review.repoPath)}: ${describeTarget(review.target, review.branch)}`,
      hint: reviewState(review), run: () => hub!.openReview(review.reviewId),
    }));
  return (
    <>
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
      {closing && (
        <CloseReviewDialog
          verdict={closing}
          activeBatch={!!agent?.activeBatchId}
          openComments={open.length}
          busy={agentBusy}
          onCloseReview={(verdict, note) => session.closeAgentReview(verdict, note)}
          onClose={() => setDialog((d) => (d === `close-${closing}` ? null : d))}
        />
      )}
      {dialog === 'palette' && (
        <CommandPalette
          items={paletteItems(
            commands, data?.files ?? [],
            agentMode && !hub ? null : { list: props.repos, current: agentMode ? null : repoId, switchTo: props.switchRepo },
            reviews,
          )}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'shortcuts' && <ShortcutsDialog commands={commands} onClose={() => setDialog(null)} />}
      {dialog === 'settings' && (
        <SettingsDialog
          settings={settings}
          onChange={props.updateSettings}
          onClose={() => setDialog(null)}
          {...(agentMode || hub ? { notifications: props.notifications } : {})}
          {...(hub ? { agentNotes, workspace: true } : {})}
        />
      )}
      {dialog === 'commits' && session.listCommits && (
        <CommitDialog
          load={session.listCommits}
          onPick={(range) => {
            setDialog(null);
            props.onPickCommits(range);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'history' && hub && (
        <HistoryDialog workspace={hub.workspace} onOpen={(entry) => void hub.openEntry(entry)} onClose={() => setDialog(null)} />
      )}
    </>
  );
}
