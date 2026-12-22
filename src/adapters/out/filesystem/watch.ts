import { watch } from 'chokidar';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// Directories that are never source and can be huge in mobile repos.
const HEAVY = new Set(['node_modules', 'build', '.gradle', 'Pods', 'DerivedData', '.idea', '.build', '.kotlin']);

/** rel = path relative to the repo root. Inside .git only HEAD, index and refs matter. */
export function shouldIgnore(rel: string): boolean {
  const parts = rel.split(sep).filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[0] === '.git') {
    if (parts.length === 1) return false;
    return !(parts[1] === 'HEAD' || parts[1] === 'index' || parts[1] === 'refs');
  }
  return parts.some((p) => HEAVY.has(p));
}

/** What to watch inside a Git folder that lives outside the checkout, by the names that matter in it. */
type GitFolder = { dir: string; names: string[] };

/** The Git folders of a linked worktree or a submodule, whose `.git` is a file that points at them: its own, with HEAD
 *  and the index, and the one shared by all worktrees, with the branches. None for a checkout with a `.git` folder. */
export function linkedGitFolders(repo: string): GitFolder[] {
  const dotGit = join(repo, '.git');
  try {
    if (!statSync(dotGit).isFile()) return [];
    const target = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
    if (!target) return [];
    const own = resolve(repo, target.trim());
    let shared = own;
    try {
      shared = resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim());
    } catch { /* a submodule has one folder for everything */ }
    return shared === own ? [{ dir: own, names: ['HEAD', 'index', 'refs'] }]
      : [{ dir: own, names: ['HEAD', 'index'] }, { dir: shared, names: ['refs'] }];
  } catch {
    return [];
  }
}

const isInside = (rel: string) => rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);

export function watchRepo(repo: string, onChange: () => void, debounceMs = 300, onError?: (e: unknown) => void) {
  let timer: NodeJS.Timeout | undefined;
  const gitFolders = linkedGitFolders(repo);
  const ignored = (path: string) => {
    const inFolders = gitFolders.map(({ dir, names }) => ({ rel: relative(dir, path), names })).filter(({ rel }) => isInside(rel));
    // A worktree's own folder lies inside the shared one, so a path counts when either wants it.
    if (inFolders.length) return !inFolders.some(({ rel, names }) => rel === '' || names.includes(rel.split(sep)[0]));
    return shouldIgnore(relative(repo, path));
  };
  const watcher = watch([repo, ...gitFolders.map(({ dir }) => dir)], { ignoreInitial: true, ignored });
  watcher.on('all', () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  });
  let finish: () => void;
  const ready = new Promise<void>((resolve, reject) => {
    finish = resolve;
    watcher.once('ready', resolve);
    // After readiness, report errors without taking down active subscriptions.
    watcher.on('error', (error) => {
      reject(error);
      onError?.(error);
    });
  });
  return {
    watcher,
    ready,
    close: async () => {
      clearTimeout(timer);
      finish();
      await watcher.close();
    },
  };
}
