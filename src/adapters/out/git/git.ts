import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ReviewerError } from '../../../application/review-errors';
import type { Branches, StackLayer } from '../../../application/review-model';
import type { Commits } from '../../../domain/agent-review';
import type { CompareTarget, Mode } from '../../../domain/types';
import { newFilePatch } from './untracked';

export { ReviewerError } from '../../../application/review-errors';

/** The empty tree in each object format; Git knows both without storing them. */
const EMPTY_TREES = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};
/** The patch format the parser reads, whatever the user's Git configuration says about diffs. */
const PATCH_FORMAT = [
  '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/',
];
const PARALLEL_READS = 32;

type RunResult = { code: number; stdout: string; stderr: string };

/** Extra environment for one command, and text for its standard input. */
export type RunOptions = { env?: Record<string, string>; input?: string };

/** Runs git in `repo` with arguments passed straight to the process, never through a shell. */
export function run(repo: string, args: string[], okCodes: number[] = [0], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd: repo, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...options.env }, maxBuffer: 512 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = err ? ((err as NodeJS.ErrnoException & { code?: number | string }).code as number | string) : 0;
        if (!err) return resolve({ code: 0, stdout, stderr });
        if (typeof code === 'number' && okCodes.includes(code)) return resolve({ code, stdout, stderr });
        reject(Object.assign(new Error(stderr || err.message), { gitCode: code }));
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

/** The top level of the checkout holding `path`, with symlinks resolved: one checkout, one path. */
export async function checkoutRoot(path: string): Promise<string> {
  let top: string;
  try {
    top = (await run(path, ['rev-parse', '--show-toplevel'])).stdout.trim();
  } catch {
    throw new ReviewerError(`${path} is not a git repository`);
  }
  return realpath(top);
}

export async function assertGitRepo(repo: string): Promise<void> {
  try {
    const r = await run(repo, ['rev-parse', '--is-inside-work-tree']);
    if (r.stdout.trim() === 'true') return;
  } catch {
    /* fall through */
  }
  throw new ReviewerError(`${repo} is not a git repository`);
}

/** The path to register for a repository: the path itself when it is a checkout's top level, as given, or else the
 *  top level that holds it, since a review always covers a whole checkout. */
export async function locateRepo(path: string): Promise<string> {
  await assertGitRepo(path);
  return existsSync(join(path, '.git')) ? path : checkoutRoot(path);
}

async function hasHead(repo: string): Promise<boolean> {
  try {
    await run(repo, ['rev-parse', '--verify', '-q', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

async function untrackedDiff(repo: string): Promise<string> {
  const list = await run(repo, ['ls-files', '--others', '--exclude-standard', '-z']);
  const files = list.stdout.split('\0').filter(Boolean);
  if (!files.length) return '';
  // `-diff` in .gitattributes marks a file as binary, `diff` as text: records of path, attribute name and value.
  const attributes = new Map<string, string>();
  const records = (await run(repo, ['check-attr', '-z', '--stdin', 'diff'], [0], { input: files.join('\0') + '\0' })).stdout.split('\0');
  for (let i = 0; i + 2 < records.length; i += 3) attributes.set(records[i], records[i + 2]);
  const patches: string[] = [];
  for (let i = 0; i < files.length; i += PARALLEL_READS) {
    patches.push(...await Promise.all(files.slice(i, i + PARALLEL_READS).map(file => newFilePatch(repo, file, attributes.get(file)))));
  }
  return patches.join('');
}

/** Where a diff starts and, for a commit range, where it ends; without `to` it ends at the working tree. */
type Range = { from: string; to?: string; unborn?: true };

/** A ref given by a page or an agent; one that starts with "-" could be read by Git as an option. */
function checkRef(field: string, ref: string) {
  if (ref.startsWith('-')) throw new ReviewerError(`${field} must not start with "-"`);
}

async function resolveCommit(repo: string, ref: string): Promise<string | undefined> {
  try {
    return (await run(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).stdout.trim();
  } catch {
    return undefined;
  }
}

/** `head` in branch mode is a stack layer's PR range (base..head); in uncommitted mode it is the layer whose commit the working tree is compared with. */
async function diffRange(repo: string, mode: Mode, base?: string, head?: string): Promise<Range> {
  await assertGitRepo(repo);
  if (base !== undefined) checkRef('base', base);
  if (head !== undefined) checkRef('head', head);
  if (mode === 'branch') {
    if (!base) throw new ReviewerError('A base branch is required in branch mode');
    if (!(await resolveCommit(repo, base))) throw new ReviewerError(`Base branch "${base}" does not exist in ${repo}`);
    const target = head ?? 'HEAD';
    if (head && !(await resolveCommit(repo, head))) throw new ReviewerError(`Head ref "${head}" does not exist in ${repo}`);
    let from: string;
    try {
      from = (await run(repo, ['merge-base', base, target])).stdout.trim();
    } catch {
      throw new ReviewerError(`No common ancestor between "${base}" and ${target}`);
    }
    return head ? { from, to: head } : { from };
  }
  if (head) {
    // Uncommitted changes compared with a stack layer's commit
    if (!(await resolveCommit(repo, head))) throw new ReviewerError(`Head ref "${head}" does not exist in ${repo}`);
    return { from: head };
  }
  if (await hasHead(repo)) return { from: 'HEAD' };
  const format = (await run(repo, ['rev-parse', '--show-object-format'])).stdout.trim();
  return { from: format === 'sha256' ? EMPTY_TREES.sha256 : EMPTY_TREES.sha1, unborn: true };
}

/** The commits a target compares: null where a side is not a commit (an unborn repository, or the working tree). */
export async function commitsOf(repo: string, target: CompareTarget): Promise<{ base: string | null; head: string | null }> {
  const { from, to, unborn } = await diffRange(repo, target.mode, target.base, target.head);
  return {
    base: unborn ? null : await resolveCommit(repo, from) ?? null,
    head: to === undefined ? null : await resolveCommit(repo, to) ?? null,
  };
}

async function rangePatch(repo: string, { from, to }: Range): Promise<string> {
  if (to) return (await run(repo, ['diff', ...PATCH_FORMAT, from, to])).stdout;
  const tracked = await run(repo, ['diff', ...PATCH_FORMAT, from]);
  return tracked.stdout + (await untrackedDiff(repo));
}

export async function getRawDiff(repo: string, mode: Mode, base?: string, head?: string): Promise<string> {
  return rangePatch(repo, await diffRange(repo, mode, base, head));
}

/** A target's patch and the commits it compared: where it starts (null for the empty tree of an unborn
 *  repository) and the commit it ends at, the head of a commit range or else HEAD (null when unborn). */
export async function captureDiff(repo: string, target: CompareTarget): Promise<{ patch: string; commits: Commits }> {
  const range = await diffRange(repo, target.mode, target.base, target.head);
  const [patch, base, tip] = await Promise.all([
    rangePatch(repo, range),
    range.unborn ? undefined : resolveCommit(repo, range.from),
    resolveCommit(repo, range.to ?? 'HEAD'),
  ]);
  return { patch, commits: { base: base ?? null, tip: tip ?? null } };
}

export async function currentBranch(repo: string): Promise<string> {
  try {
    return (await run(repo, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim() || 'HEAD';
  } catch {
    return 'HEAD'; // detached HEAD
  }
}

async function isAncestor(repo: string, a: string, b: string): Promise<boolean> {
  const res = await run(repo, ['merge-base', '--is-ancestor', a, b], [0, 1]);
  return res.code === 0;
}

async function revCount(repo: string, from: string, to: string): Promise<number> {
  const out = (await run(repo, ['rev-list', '--count', `${from}..${to}`])).stdout.trim();
  return Number.parseInt(out, 10) || 0;
}

/** Detect a linear stack of local branches passing through HEAD above defaultBase.
 * Layers below HEAD are branches on HEAD's first-parent line, so a branch merged in from the side is not one;
 * layers above are branches that contain HEAD, kept while they form one chain. Branches on the same commit count once. */
export async function detectStack(repo: string, defaultBase: string | null): Promise<StackLayer[]> {
  if (!defaultBase) return [];
  const headBranch = await currentBranch(repo);
  if (headBranch === 'HEAD' || headBranch === defaultBase) return [];
  let trunkBase: string;
  try {
    trunkBase = (await run(repo, ['merge-base', defaultBase, 'HEAD'])).stdout.trim();
  } catch {
    return [];
  }
  const lines = (out: string) => out.split('\n').filter(Boolean);
  // HEAD's own commits above the trunk, newest first.
  const line = lines((await run(repo, ['rev-list', '--first-parent', `${trunkBase}..HEAD`])).stdout);
  if (line.length === 0) return [];
  const headSha = line[0];
  const height = new Map(line.map((sha, i) => [sha, line.length - i]));

  const tips = lines((await run(repo, ['for-each-ref', '--format=%(objectname) %(refname:strip=2)', 'refs/heads'])).stdout)
    .map((entry) => {
      const at = entry.indexOf(' ');
      return { sha: entry.slice(0, at), name: entry.slice(at + 1) };
    })
    .filter(({ name, sha }) => name !== defaultBase && name !== headBranch && sha !== headSha && sha !== trunkBase);

  const below = new Map<number, string>();
  for (const { name, sha } of tips) {
    const h = height.get(sha);
    if (h !== undefined && !below.has(h)) below.set(h, name);
  }
  const ancestors = [...below.entries()].sort((a, b) => a[0] - b[0]).map(([, name]) => name);

  const containing = new Set(lines((await run(repo, ['for-each-ref', '--contains', 'HEAD', '--format=%(refname:strip=2)', 'refs/heads'])).stdout));
  const seen = new Set<string>();
  const descendants: { name: string; dist: number }[] = [];
  for (const { name, sha } of tips) {
    if (!containing.has(name) || seen.has(sha)) continue;
    seen.add(sha);
    descendants.push({ name, dist: await revCount(repo, 'HEAD', name) });
  }
  descendants.sort((a, b) => a.dist - b.dist);

  // Keep only a linear chain of descendants
  const linearDesc: string[] = [];
  let prev = headBranch;
  for (const d of descendants) {
    if (await isAncestor(repo, prev, d.name)) {
      linearDesc.push(d.name);
      prev = d.name;
    }
  }

  const chain = [...ancestors, headBranch, ...linearDesc];
  if (chain.length < 2) return [];

  const layers: StackLayer[] = [];
  for (let i = 0; i < chain.length; i++) {
    const name = chain[i];
    const base = i === 0 ? defaultBase : chain[i - 1];
    const commits = await revCount(repo, base, name);
    layers.push({ name, base, commits, current: name === headBranch });
  }
  return layers;
}

export async function listBranches(repo: string): Promise<Branches> {
  await assertGitRepo(repo);
  const refs = async (prefix: string) =>
    (await run(repo, ['for-each-ref', '--format=%(refname:strip=2)', prefix])).stdout
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !s.endsWith('/HEAD'));
  const local = await refs('refs/heads');
  const remote = await refs('refs/remotes');
  const pick = (n: string) =>
    remote.find((b) => b === `origin/${n}`) ??
    remote.find((b) => b.endsWith(`/${n}`)) ??
    local.find((b) => b === n);
  const defaultBase = pick('develop') ?? pick('main') ?? pick('master') ?? null;
  const stack = await detectStack(repo, defaultBase);
  return stack.length >= 2 ? { local, remote, defaultBase, stack } : { local, remote, defaultBase };
}

/** Files larger than this are not sent to the page to expand their hidden lines. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Where a file of the working tree is on disk, by its path from the repository's top folder as the diff names it.
 *  Refuses anything that resolves outside the working tree or inside .git, and anything but a file. */
export async function workingFile(repo: string, path: string): Promise<string> {
  await assertGitRepo(repo);
  const top = await realpath((await run(repo, ['rev-parse', '--show-toplevel'])).stdout.trim());
  let file: string;
  try {
    file = await realpath(resolve(top, path));
  } catch {
    throw new ReviewerError(`${path} is not in the working tree`);
  }
  const inside = relative(top, file);
  if (!inside || inside.startsWith('..') || isAbsolute(inside) || inside.split(sep)[0] === '.git')
    throw new ReviewerError(`${path} is not in the working tree`);
  if (!(await stat(file)).isFile()) throw new ReviewerError(`${path} is not a file`);
  return file;
}

/** The lines of a file in the working tree, the new side of every review. */
export async function readWorkingFile(repo: string, path: string): Promise<string[]> {
  const file = await workingFile(repo, path);
  if ((await stat(file)).size > MAX_FILE_BYTES) throw new ReviewerError(`${path} is too large to show`);
  const lines = (await readFile(file, 'utf8')).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export async function readFileAtRef(repo: string, path: string, ref: string): Promise<string[]> {
  checkRef('ref', ref);
  await assertGitRepo(repo);
  if (path.startsWith('/') || path.split('/').includes('..')) {
    throw new ReviewerError(`${path} is not in the repository`);
  }
  const spec = `${ref}:${path}`;
  let size: number;
  try {
    size = Number.parseInt((await run(repo, ['cat-file', '-s', spec])).stdout.trim(), 10);
  } catch {
    throw new ReviewerError(`${path} does not exist at ${ref}`);
  }
  if (size > MAX_FILE_BYTES) throw new ReviewerError(`${path} is too large to show`);
  const lines = (await run(repo, ['show', spec])).stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
