import { spawn } from 'node:child_process';
import { mkdir, open, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AgentReplyInput, AgentStatus, AgentWait, CompareTarget } from '../../../contracts/http/agent-contract';
import type { AgentNoteInput } from '../../../domain/notes';
import type { Check } from '../../../domain/types';
import { checkTarget, sameTarget, type ClosedResult } from '../../../domain/agent-review';
import {
  isAgentClaim, isAgentClosure, isAgentId, isAgentJoin, isAgentReviewerLink, isAgentStatus, isAgentSubmission, isAgentToken, isAgentWait, isNotesAdded, parseInvitation,
} from '../../../contracts/http/agent-value';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';
import { KEY_HEADER, serverKey } from '../filesystem/server-key';
import { PROTOCOL, readServerInfo, serverHealth } from '../local/server-info';
import { takeStartLock } from '../local/start-lock';
import { writePrivateFile } from '../filesystem/agent-store';
import type { BrowserOpen, OpenBrowser } from '../os/browser-opener';

/** What the agent keeps for a review. Bindings written before repoPath was recorded only hold the first two. */
type Binding = { reviewId: string; agentToken: string; repoId?: string; repoPath?: string; createdAt?: string };

async function findServer(dataDir: string): Promise<string | undefined> {
  const info = readServerInfo(dataDir);
  if (!info || info === 'corrupt') return;
  // A stale record, a server of another version or an unready one is replaced.
  const health = await serverHealth(info.port);
  if (health?.protocol === PROTOCOL && health.pid === info.pid) return `http://127.0.0.1:${info.port}`;
}

export function daemonSpawnArgs(moduleUrl: string, dataDir: string): { daemon: string; args: string[] } {
  if (moduleUrl.endsWith('.mjs')) {
    const daemon = fileURLToPath(new URL('./agent-daemon.mjs', moduleUrl));
    return { daemon, args: [daemon, dataDir] };
  }
  const daemon = fileURLToPath(new URL('../../../bootstrap/agent-daemon.ts', moduleUrl));
  return { daemon, args: ['--import', 'tsx', daemon, dataDir] };
}

async function ensureServer(dataDir: string): Promise<string> {
  const ready = await findServer(dataDir);
  if (ready) return ready;

  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const lock = await takeStartLock(dataDir);
    if (!lock) {
      const found = await findServer(dataDir);
      if (found) return found;
      await pause(75);
      continue;
    }
    try {
      const found = await findServer(dataDir);
      if (found) return found;
      const { daemon, args } = daemonSpawnArgs(import.meta.url, dataDir);
      const log = await open(join(dataDir, 'agent-server.log'), 'a', 0o600);
      try {
        const child = spawn(process.execPath, args, {
          cwd: resolve(dirname(daemon), '../..'), detached: true, stdio: ['ignore', log.fd, log.fd],
        });
        let failure: string | undefined;
        child.once('error', error => { failure = error.message; });
        child.once('exit', code => { failure = `Agent server exited with code ${code}`; });
        child.unref();
        while (!failure && Date.now() < deadline) {
          const started = await findServer(dataDir);
          if (started) return started;
          await pause(75);
        }
        if (failure) throw new Error(failure + '. See agent-server.log in the Reviewer data directory.');
        child.kill();
      } finally {
        await log.close();
      }
    } finally {
      await lock.release();
    }
  }
  throw new Error('Timed out starting the local Reviewer agent server');
}

class AgentHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(
  origin: string, method: 'GET' | 'POST', path: string, body: unknown, valid: (value: unknown) => value is T,
  token?: string, signal?: AbortSignal, key?: string,
): Promise<T> {
  const headers: Record<string, string> = key === undefined ? {} : { [KEY_HEADER]: key };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(25_000);
  const response = await fetch(`${origin}/api/agent/reviews${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  const parsed: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = isRecord(parsed) && isNonemptyString(parsed.error) ? parsed.error : `Reviewer returned HTTP ${response.status}`;
    throw new AgentHttpError(message, response.status);
  }
  if (!valid(parsed)) throw new Error('Reviewer server returned an invalid agent response');
  return parsed;
}

/** Where the browser stands after a join or reopen: the opener's answer, or why it was not asked. */
export type JoinBrowser = BrowserOpen | { status: 'skipped'; reason: 'reviewer-connected' | 'page-open' };
export type AgentJoinResult = {
  reviewId: string;
  /** null when the review is already open in a connected reviewer tab: no new link was minted. */
  url: string | null;
  reused: boolean;
  /** Whether the agent joined a review the reviewer started in the page, with its invitation. */
  invited: boolean;
  activeBatchId: string | null;
  browser: JoinBrowser;
  /** The range the review compares; on reuse it may differ from the one asked for. */
  target: CompareTarget;
  /** Whether a target was asked for and the reused review compares another one. */
  targetMismatch: boolean;
  /** The branch the review captured last, or HEAD when detached. */
  branch: string;
  /** Whether the user asks for notes on the changes before their review. */
  notesWanted: boolean;
};
export type AgentLink = { reviewId: string; url: string; browser: BrowserOpen };
export type AgentClientDependencies = {
  /** The canonical top level of the checkout holding a path; throws outside a Git checkout. */
  checkoutRoot: (path: string) => Promise<string>;
  openBrowser: OpenBrowser;
};

function newest(a: AgentStatus, b: AgentStatus): number {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
}

export function createAgentClient(configuredDataDir: string, { checkoutRoot, openBrowser }: AgentClientDependencies) {
  const dataDir = resolve(configuredDataDir);
  const directory = join(dataDir, 'agent-bindings');

  async function bind(reviewId: string): Promise<Binding> {
    if (!isAgentId(reviewId)) throw new Error('Invalid review ID');
    let binding: Binding;
    try {
      binding = JSON.parse(await readFile(join(directory, `${reviewId}.json`), 'utf8')) as Binding;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new Error('No local agent credentials for this review');
    }
    if (binding.reviewId !== reviewId || !isAgentToken(binding.agentToken)) {
      throw new Error('Invalid local agent credentials');
    }
    return binding;
  }

  /** Every readable binding; a corrupt or foreign file is skipped. */
  async function bindings(): Promise<Binding[]> {
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const found: Binding[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const value: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'));
        if (!isRecord(value) || !isAgentId(value.reviewId) || name !== `${value.reviewId}.json` || !isAgentToken(value.agentToken)) continue;
        found.push({
          reviewId: value.reviewId, agentToken: value.agentToken,
          ...(typeof value.repoPath === 'string' ? { repoPath: value.repoPath } : {}),
        });
      } catch {
        // Unreadable: not one of ours, or written by hand.
      }
    }
    return found;
  }

  /** The status of each binding's review, newest first; reviews the server no longer knows or no longer accepts are left out. */
  async function statuses(origin: string, candidates: Binding[]): Promise<AgentStatus[]> {
    const found: AgentStatus[] = [];
    for (const binding of candidates) {
      try {
        const status = await request(origin, 'GET', `/${binding.reviewId}/status`, undefined, isAgentStatus, binding.agentToken);
        if (status.reviewId !== binding.reviewId) throw new Error('Reviewer server returned a different review');
        found.push(status);
      } catch (error) {
        if (error instanceof AgentHttpError && (error.status === 404 || error.status === 403)) continue;
        throw error;
      }
    }
    return found.sort(newest);
  }

  async function openReviews(origin: string, root: string): Promise<AgentStatus[]> {
    const candidates = (await bindings()).filter(binding => binding.repoPath === undefined || binding.repoPath === root);
    return (await statuses(origin, candidates)).filter(status => !status.closed && status.repoPath === root);
  }

  function checkLink(origin: string, reviewId: string, url: string) {
    const reviewUrl = new URL(url);
    if (reviewUrl.origin !== origin || reviewUrl.searchParams.get('review') !== reviewId) {
      throw new Error('Reviewer server returned an invalid review URL');
    }
  }

  async function mint(origin: string, binding: Binding): Promise<{ url: string; pageOpen: boolean }> {
    const link = await request(origin, 'POST', `/${binding.reviewId}/reviewer-link`, {}, isAgentReviewerLink, binding.agentToken);
    if (link.reviewId !== binding.reviewId) throw new Error('Reviewer server returned a different review');
    checkLink(origin, binding.reviewId, link.url);
    return link;
  }

  const show = (url: string, open: boolean): Promise<BrowserOpen> =>
    open ? openBrowser(url) : Promise.resolve({ status: 'skipped', reason: 'disabled' });

  /** Opens a joined review, unless an open prless page announces it already: that page switches to it on a click. */
  const announce = ({ url, pageOpen }: { url: string; pageOpen: boolean }, open: boolean): Promise<JoinBrowser> =>
    open && pageOpen ? Promise.resolve({ status: 'skipped', reason: 'page-open' }) : show(url, open);

  async function writeBinding(binding: Required<Binding>) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writePrivateFile(join(directory, `${binding.reviewId}.json`), binding);
  }

  /** Swaps the invitation for this agent's own token, once; the token goes only into the private binding file. */
  async function claim(origin: string, path: string, reviewId: string, code: string): Promise<Binding> {
    let claimed;
    try {
      claimed = await request(origin, 'POST', `/${reviewId}/claim`, { code, path: resolve(path) }, isAgentClaim);
    } catch (error) {
      if (!(error instanceof AgentHttpError)) throw error;
      if (error.status === 404) {
        throw new Error('Unknown review on this prless server: run the command as the same user, with the same PRLESS_DATA_DIR as the review page');
      }
      if (error.status === 403) {
        throw new Error(`${error.message}. An invitation works once, on the prless server of the review page: run the command as the same user, with the same PRLESS_DATA_DIR, or ask the reviewer for a new one.`);
      }
      throw error;
    }
    if (claimed.reviewId !== reviewId) throw new Error('Reviewer server returned a different review');
    const binding = {
      reviewId, agentToken: claimed.agentToken, repoId: claimed.repoId, repoPath: claimed.repoPath, createdAt: new Date().toISOString(),
    };
    await writeBinding(binding);
    return binding;
  }

  /** Joins the review the reviewer started in the page. Run twice, it finds its binding and claims nothing. */
  async function joinInvited(
    path: string, invite: string, { forceNew, open, target }: { forceNew: boolean; open: boolean; target?: CompareTarget },
  ): Promise<AgentJoinResult> {
    const parsed = parseInvitation(invite.trim());
    if (!parsed) throw new Error('Invalid invitation: copy it again from the review page');
    if (forceNew || target) throw new Error('An invitation joins the review as it is: it takes no new review, base or head');
    const { reviewId, code } = parsed;
    const origin = await ensureServer(dataDir);
    const binding = (await bindings()).find(candidate => candidate.reviewId === reviewId) ?? await claim(origin, path, reviewId, code);
    const status = await request(origin, 'GET', `/${reviewId}/status`, undefined, isAgentStatus, binding.agentToken);
    if (status.reviewId !== reviewId) throw new Error('Reviewer server returned a different review');
    const joined = {
      reviewId, reused: true, invited: true, activeBatchId: status.activeBatchId, target: status.target, targetMismatch: false, branch: status.branch,
      notesWanted: status.notesWanted,
    };
    if (status.reviewerConnected) return { ...joined, url: null, browser: { status: 'skipped', reason: 'reviewer-connected' } };
    const link = await mint(origin, binding);
    return { ...joined, url: link.url, browser: await announce(link, open) };
  }

  return {
    /**
     * Joins the open review of the checkout holding `path`, or starts one. A reused review gets a fresh
     * link only when no reviewer tab is connected: minting for a live tab would push its token out of the cap.
     */
    async join(
      path: string,
      { forceNew = false, open = true, target, invite }: { forceNew?: boolean; open?: boolean; target?: CompareTarget; invite?: string } = {},
    ): Promise<AgentJoinResult> {
      if (invite !== undefined) return joinInvited(path, invite, { forceNew, open, ...(target ? { target } : {}) });
      const requested = target && checkTarget(target);
      const origin = await ensureServer(dataDir);
      if (!forceNew) {
        // Outside a checkout there is nothing to reuse; the server reports the error.
        const root = await checkoutRoot(resolve(path)).catch(() => undefined);
        const [current] = root ? await openReviews(origin, root) : [];
        if (current) {
          const reused = {
            reviewId: current.reviewId, reused: true, invited: false, activeBatchId: current.activeBatchId, target: current.target,
            targetMismatch: !!requested && !sameTarget(requested, current.target), branch: current.branch,
            notesWanted: current.notesWanted,
          };
          if (current.reviewerConnected) {
            return { ...reused, url: null, browser: { status: 'skipped', reason: 'reviewer-connected' } };
          }
          const link = await mint(origin, await bind(current.reviewId));
          return { ...reused, url: link.url, browser: await announce(link, open) };
        }
      }
      const joined = await request(origin, 'POST', '', { path: resolve(path), ...(requested ? { target: requested } : {}) }, isAgentJoin, undefined, undefined, serverKey(dataDir));
      checkLink(origin, joined.reviewId, joined.url);
      await writeBinding({
        reviewId: joined.reviewId, agentToken: joined.agentToken,
        repoId: joined.repoId, repoPath: joined.repoPath, createdAt: new Date().toISOString(),
      });
      return {
        reviewId: joined.reviewId, url: joined.url, reused: false, invited: false, activeBatchId: null, browser: await announce(joined, open),
        target: joined.target, targetMismatch: false, branch: joined.branch, notesWanted: joined.notesWanted,
      };
    },
    /** By default the open reviews of the checkout holding `path` (or the current directory); with `all`, every review this agent holds. */
    async list({ path = '.', all = false }: { path?: string; all?: boolean } = {}): Promise<AgentStatus[]> {
      const root = all ? undefined : await checkoutRoot(resolve(path));
      const found = await bindings();
      if (!found.length) return [];
      const origin = await ensureServer(dataDir);
      return root ? openReviews(origin, root) : statuses(origin, found);
    },
    /** A fresh reviewer link for a review, always minted, for a tab that was closed or lost. */
    async reopen(reviewId: string, { open = true }: { open?: boolean } = {}): Promise<AgentLink> {
      const binding = await bind(reviewId);
      const origin = await ensureServer(dataDir);
      const { url } = await mint(origin, binding);
      return { reviewId, url, browser: await show(url, open) };
    },
    async wait(reviewId: string, signal: AbortSignal) {
      const { agentToken } = await bind(reviewId);
      let origin = await ensureServer(dataDir);
      for (;;) {
        let result: AgentWait;
        try {
          result = await request(origin, 'POST', `/${reviewId}/wait`, {}, isAgentWait, agentToken, signal);
        } catch (error) {
          if (!signal.aborted && error instanceof Error && error.name === 'TimeoutError') continue;
          if (!(error instanceof TypeError) || signal.aborted) throw error;
          origin = await ensureServer(dataDir);
          result = await request(origin, 'POST', `/${reviewId}/wait`, {}, isAgentWait, agentToken, signal);
        }
        if (result.kind === 'pending') continue;
        if (result.reviewId !== reviewId) throw new Error('Reviewer server returned a different review');
        if (result.kind === 'closed' || result.kind === 'superseded') return result;
        const feedbackDir = join(dataDir, 'agent-feedback', reviewId);
        await mkdir(feedbackDir, { recursive: true, mode: 0o700 });
        const feedbackPath = join(feedbackDir, `${result.batch.id}.json`);
        await writePrivateFile(feedbackPath, result.batch);
        return { kind: 'batch' as const, reviewId, batchId: result.batch.id, revisionId: result.batch.revisionId, feedbackPath };
      }
    },
    /**
     * Ends the review from the agent side, with an optional note for the reviewer. It never approves; a review the
     * reviewer already closed keeps their closure, which comes back here.
     */
    async close(reviewId: string, note?: string): Promise<ClosedResult> {
      const { agentToken } = await bind(reviewId);
      const origin = await ensureServer(dataDir);
      const body = note === undefined ? {} : { note };
      const { closure } = await request(origin, 'POST', `/${reviewId}/agent-close`, body, isAgentClosure, agentToken);
      return { kind: 'closed', reviewId, closedBy: closure.by, verdict: closure.verdict, note: closure.note };
    },
    /** Puts notes on lines of the diff for the reviewer; the server refuses them unless the user turned them on. */
    async note(reviewId: string, notes: AgentNoteInput[]): Promise<{ added: number }> {
      const { agentToken } = await bind(reviewId);
      return request(await ensureServer(dataDir), 'POST', `/${reviewId}/notes`, { notes }, isNotesAdded, agentToken);
    },
    /** Publishes the replies to a batch, with an optional Markdown summary of the round and the checks that were run. */
    async submit(reviewId: string, batchId: string, replies: AgentReplyInput[], summary?: string, checks?: Check[]) {
      const { agentToken } = await bind(reviewId);
      const origin = await ensureServer(dataDir);
      const body = { batchId, replies, ...(summary === undefined ? {} : { summary }), ...(checks === undefined ? {} : { checks }) };
      const result = await request(origin, 'POST', `/${reviewId}/submit`, body, isAgentSubmission, agentToken);
      if (result.reviewId !== reviewId || result.batchId !== batchId) {
        throw new Error('Reviewer server returned a different review or batch');
      }
      return result;
    },
  };
}
