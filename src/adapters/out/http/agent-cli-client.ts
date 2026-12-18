import { spawn } from 'node:child_process';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AgentJoin, AgentReplyInput, AgentWait } from '../../../contracts/http/agent-contract';
import { isAgentId, isAgentJoin, isAgentSubmission, isAgentToken, isAgentWait } from '../../../contracts/http/agent-value';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';
import { writePrivateFile } from '../filesystem/agent-store';

type Binding = { reviewId: string; agentToken: string };
type ServerInfo = { port: number; pid: number };

async function findServer(dataDir: string): Promise<string | undefined> {
  try {
    const info = JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')) as ServerInfo;
    if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || !Number.isInteger(info.pid)) return;
    const origin = `http://127.0.0.1:${info.port}`;
    const response = await fetch(`${origin}/api/agent/health`, { signal: AbortSignal.timeout(750) });
    if (!response.ok) return;
    const health = await response.json() as { protocol?: number; pid?: number };
    if (health.protocol === 2 && health.pid === info.pid) return origin;
  } catch {
    // A stale record or an unready server can be replaced.
  }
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
  const lockPath = join(dataDir, 'agent-start.lock');
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const lock = await open(lockPath, 'wx', 0o600).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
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
      await lock.close();
      await rm(lockPath, { force: true });
    }
  }
  throw new Error('Timed out starting the local Reviewer agent server');
}

async function request<T>(
  origin: string, path: string, body: unknown, valid: (value: unknown) => value is T, token?: string, signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(25_000);
  const response = await fetch(`${origin}/api/agent/reviews${path}`, {
    method: 'POST', headers, body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  const parsed: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = isRecord(parsed) && isNonemptyString(parsed.error) ? parsed.error : `Reviewer returned HTTP ${response.status}`;
    throw new Error(message);
  }
  if (!valid(parsed)) throw new Error('Reviewer server returned an invalid agent response');
  return parsed;
}

export function createAgentClient(configuredDataDir: string) {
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

  return {
    async join(path: string): Promise<AgentJoin> {
      const origin = await ensureServer(dataDir);
      const joined = await request(origin, '', { path: resolve(path) }, isAgentJoin);
      const reviewUrl = new URL(joined.url);
      if (reviewUrl.origin !== origin || reviewUrl.searchParams.get('review') !== joined.reviewId) {
        throw new Error('Reviewer server returned an invalid review URL');
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writePrivateFile(join(directory, `${joined.reviewId}.json`), {
        reviewId: joined.reviewId, agentToken: joined.agentToken,
      });
      return joined;
    },
    async wait(reviewId: string, signal: AbortSignal) {
      const { agentToken } = await bind(reviewId);
      let origin = await ensureServer(dataDir);
      for (;;) {
        let result: AgentWait;
        try {
          result = await request(origin, `/${reviewId}/wait`, {}, isAgentWait, agentToken, signal);
        } catch (error) {
          if (!signal.aborted && error instanceof Error && error.name === 'TimeoutError') continue;
          if (!(error instanceof TypeError) || signal.aborted) throw error;
          origin = await ensureServer(dataDir);
          result = await request(origin, `/${reviewId}/wait`, {}, isAgentWait, agentToken, signal);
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
    async submit(reviewId: string, batchId: string, replies: AgentReplyInput[]) {
      const { agentToken } = await bind(reviewId);
      const origin = await ensureServer(dataDir);
      const result = await request(origin, `/${reviewId}/submit`, { batchId, replies }, isAgentSubmission, agentToken);
      if (result.reviewId !== reviewId || result.batchId !== batchId) {
        throw new Error('Reviewer server returned a different review or batch');
      }
      return result;
    },
  };
}
