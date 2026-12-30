import { useMemo, useState } from 'preact/hooks';
import type { Branches, Query, RepoInfo } from '../../../../application/review-model';
import { reviewState, type ReviewListing } from '../../../../application/workspace';
import { describeTarget } from '../../../../domain/agent-review';
import { folderName } from '../view-model';
import { Dropdown, type DropdownGroup } from './Dropdown';
import { Icon } from './Icon';
import { Modal } from './Modal';

type RepoList = { repos: RepoInfo[]; onRemove: (id: string) => Promise<string | null> };

/** The registered repositories, each removable: the only way to drop one whose folder is gone. */
function RegisteredRepos({ repos, onRemove }: RepoList) {
  const [error, setError] = useState<string | null>(null);
  if (!repos.length) return null;
  return (
    <>
      <h3 class="setting-group">Repositories</h3>
      {error && <div class="banner" role="alert">{error}</div>}
      <ul class="repo-list">
        {repos.map((repo) => (
          <li key={repo.id}>
            <span class="repo-list-name">{repo.name}</span>
            {repo.missing && <span class="badge warn">missing</span>}
            <span class="repo-list-path" title={repo.path}>{repo.path}</span>
            <button class="quiet" aria-label={`Remove ${repo.name}`} title="Take it off the list; the folder and its reviews stay" onClick={() => void onRemove(repo.id).then(setError)}>Remove</button>
          </li>
        ))}
      </ul>
    </>
  );
}

function AddRepoDialog(props: {
  registered?: RepoList;
  onAdd: (path: string) => Promise<boolean>;
  onPick?: () => Promise<string | null>;
  onClose: () => void;
}) {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const add = async () => {
    setBusy(true);
    if (await props.onAdd(path.trim())) return props.onClose();
    setBusy(false); // the error is shown on the page; keep the path so it can be fixed
  };
  const pick = async () => {
    if (!props.onPick) return;
    setPicking(true);
    try {
      const picked = await props.onPick();
      if (picked) setPath(picked);
    } finally {
      setPicking(false);
    }
  };
  return (
    <Modal
      title="Add repository"
      onClose={props.onClose}
      footer={
        <>
          <span class="spacer" />
          <button onClick={props.onClose}>Cancel</button>
          <button class="primary" type="submit" form="add-repo" disabled={busy || picking || !path.trim()}>Add</button>
        </>
      }
    >
      <form id="add-repo" class="add-repo" onSubmit={(e) => { e.preventDefault(); if (path.trim()) void add(); }}>
        <input
          aria-label="Repository path"
          placeholder="Add repo by path…"
          value={path}
          data-autofocus
          onInput={(e) => setPath((e.target as HTMLInputElement).value)}
        />
        {props.onPick && (
          <button type="button" onClick={() => void pick()} disabled={busy || picking}>
            {picking ? 'Choosing…' : 'Browse…'}
          </button>
        )}
      </form>
      {props.registered && <RegisteredRepos {...props.registered} />}
    </Modal>
  );
}

/** Marks the menu entries that are agent reviews; a repository's ID never holds a colon. */
const REVIEW = 'review:';

/** The repository, branch and comparison controls of the top bar. */
export function RepoPicker(props: {
  repos: RepoInfo[];
  repoId: string | null;
  branch?: string;
  hideRepo?: boolean;
  onRepo: (id: string) => void;
  onAddRepo: (path: string) => Promise<boolean>;
  onPickRepo?: () => Promise<string | null>;
  /** The agent reviews to switch to, and the one on screen. Without them the menu lists repositories only. */
  reviews?: { list: ReviewListing[]; current: string | null; onOpen: (id: string) => void };
  onRemoveRepo?: (id: string) => Promise<string | null>;
}) {
  const { repos, repoId, reviews } = props;
  const listed = reviews?.list;
  const currentReview = reviews?.current ?? null;
  const [adding, setAdding] = useState(false);
  const repoGroups: DropdownGroup[] = useMemo(
    () => {
      const open = listed?.filter((review) => !review.closed || review.reviewId === currentReview) ?? [];
      return [
        ...(open.length ? [{
          label: 'Agent reviews',
          options: open.map((review) => ({
            value: `${REVIEW}${review.reviewId}`,
            label: folderName(review.repoPath),
            hint: `${describeTarget(review.target, review.branch)}${review.openComments ? ` · ${review.openComments} to send` : ''}`,
            badge: reviewState(review),
          })),
        }] : []),
        {
          ...(open.length ? { label: 'Repositories' } : {}),
          options: repos.map((r) => ({ value: r.id, label: r.name, hint: r.path, ...(r.missing ? { badge: 'missing' } : {}) })),
        },
      ];
    },
    [repos, listed, currentReview],
  );
  const pick = (value: string) => {
    if (value.startsWith(REVIEW)) reviews!.onOpen(value.slice(REVIEW.length));
    else props.onRepo(value);
  };
  const currentRepo = repos.find((r) => r.id === repoId);
  return (
    <>
      <span class="repo-picker">
        {props.hideRepo && !reviews ? (
          currentRepo && <span class="repo-name" title={currentRepo.path}>{currentRepo.name}</span>
        ) : (
          <Dropdown
            label="Repo"
            value={currentReview ? `${REVIEW}${currentReview}` : repoId ?? ''}
            placeholder="Add repository…"
            groups={repoGroups}
            searchable={repos.length + (listed?.length ?? 0) > 5}
            searchPlaceholder="Filter repositories…"
            onChange={pick}
            footerAction={{ label: props.onRemoveRepo ? '+ Add or remove repositories…' : '+ Add repository…', onClick: () => setAdding(true) }}
          />
        )}
        {props.branch && <span class="branch" title="Current branch"><Icon name="branch" size={14} /><span class="branch-name">{props.branch}</span></span>}
      </span>
      {adding && <AddRepoDialog onAdd={props.onAddRepo} onPick={props.onPickRepo} onClose={() => setAdding(false)}
        {...(props.onRemoveRepo ? { registered: { repos, onRemove: props.onRemoveRepo } } : {})} />}
    </>
  );
}

export function CompareBar(props: {
  branch?: string;
  query: Query;
  branches: Branches | null;
  recentBases?: string[];
  baseTriggerRef?: { current: HTMLButtonElement | null };
  onQuery: (q: Query) => void;
  onRefresh: () => void;
  /** Locks the comparison, for example while an agent works on a batch; Refresh stays available. */
  disabled?: boolean;
  lockedReason?: string;
  /** A few words beside the locked controls saying why they are locked. */
  lockedHint?: string;
}) {
  const { query, branches, recentBases = [], disabled = false } = props;
  const locked = disabled ? props.lockedReason : undefined;
  const compared = query.head ?? props.branch;
  const layerOfWorkingTree = query.mode === 'uncommitted' ? query.head : undefined;

  const baseGroups: DropdownGroup[] = useMemo(() => {
    if (!branches) return [];
    const all = new Set([...branches.local, ...branches.remote]);
    const recent = recentBases.filter((b) => all.has(b));
    const badge = (b: string) => (b === branches.defaultBase ? 'default' : undefined);
    const groups: DropdownGroup[] = [];
    if (recent.length > 0) {
      groups.push({ label: 'Recent', options: recent.map((b) => ({ value: b, label: b, badge: badge(b) })) });
    }
    // A recent base is listed once, under Recent, so the menu never marks two rows as the selected one.
    const rest = (list: string[]) => list.filter((b) => !recent.includes(b));
    const local = rest(branches.local);
    const remote = rest(branches.remote);
    if (local.length > 0) groups.push({ label: 'Local', options: local.map((b) => ({ value: b, label: b, badge: badge(b) })) });
    if (remote.length > 0) groups.push({ label: 'Remote', options: remote.map((b) => ({ value: b, label: b, badge: badge(b) })) });
    return groups;
  }, [branches, recentBases]);

  return (
    <>
      <div class="seg" role="group" aria-label="Compare">
        {/* A stack layer picked in the stack bar compares the working tree with it; this button goes back to HEAD. */}
        <button
          class={query.mode === 'uncommitted' ? 'on' : ''}
          disabled={disabled}
          title={locked ?? (layerOfWorkingTree ? `The working tree against ${layerOfWorkingTree}, with every commit since it. Click to compare with HEAD.` : 'Uncommitted changes against HEAD')}
          onClick={() => !disabled && props.onQuery({ mode: 'uncommitted' })}
        >
          {layerOfWorkingTree ? `Working tree vs ${layerOfWorkingTree}` : 'Uncommitted vs HEAD'}
        </button>
        <button
          class={query.mode === 'branch' ? 'on' : ''}
          disabled={disabled}
          title={locked}
          onClick={() => {
            if (disabled) return;
            const layer = query.head ? branches?.stack?.find((l) => l.name === query.head) : undefined;
            const base = query.base ?? layer?.base ?? branches?.defaultBase ?? undefined;
            props.onQuery(query.head ? { mode: 'branch', base, head: query.head } : { mode: 'branch', base });
          }}
        >
          Branch vs base
        </button>
      </div>
      {query.mode === 'branch' && (
        <span
          class="base-picker"
          title={compared && query.base ? `Comparing ${compared} against ${query.base}` : 'Base branch to compare against'}
        >
          {compared && (
            <>
              <span class="compare-label">Comparing</span>
              <span class="compare-head">{compared}</span>
            </>
          )}
          <span class="compare-label">{compared ? 'against' : 'Against'}</span>
          <Dropdown
            label="Base"
            value={query.base ?? ''}
            placeholder="Pick base…"
            groups={baseGroups}
            searchable
            searchPlaceholder="Filter branches…"
            triggerRef={props.baseTriggerRef}
            disabled={disabled}
            title={locked}
            onChange={(base) => props.onQuery({ mode: 'branch', base })}
          />
        </span>
      )}
      <button class="icon-button" aria-label="Refresh" title="Refresh the diff (r)" onClick={props.onRefresh}>
        <Icon name="refresh" />
      </button>
      {disabled && props.lockedHint && <span class="locked-hint" title={locked}>{props.lockedHint}</span>}
    </>
  );
}

export function Toolbar(props: {
  repos: RepoInfo[];
  repoId: string | null;
  branch?: string;
  query: Query;
  branches: Branches | null;
  recentBases?: string[];
  baseTriggerRef?: { current: HTMLButtonElement | null };
  onRepo: (id: string) => void;
  onQuery: (q: Query) => void;
  onAddRepo: (path: string) => Promise<boolean>;
  onPickRepo?: () => Promise<string | null>;
  onRefresh: () => void;
  /** Agent reviews stay on the repo they started in; the picker is hidden there. */
  hideRepo?: boolean;
}) {
  return (
    <>
      <RepoPicker
        repos={props.repos}
        repoId={props.repoId}
        branch={props.branch}
        hideRepo={props.hideRepo}
        onRepo={props.onRepo}
        onAddRepo={props.onAddRepo}
        onPickRepo={props.onPickRepo}
      />
      <CompareBar
        branch={props.branch}
        query={props.query}
        branches={props.branches}
        recentBases={props.recentBases}
        baseTriggerRef={props.baseTriggerRef}
        onQuery={props.onQuery}
        onRefresh={props.onRefresh}
      />
    </>
  );
}
