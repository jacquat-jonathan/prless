import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createReviewUseCases, type ReviewStorage } from '../application/review';
import { createHttpServer } from '../adapters/in/http/server';
import { createSubscriptions, type StartWatch } from '../adapters/in/http/subscriptions';
import { createRegistry } from '../adapters/out/filesystem/registry';
import { createStore } from '../adapters/out/filesystem/store';
import { watchRepo } from '../adapters/out/filesystem/watch';
import { appendLog } from '../adapters/out/filesystem/logger';
import { assertGitRepo, checkoutRoot, currentBranch, getRawDiff, reviewGit } from '../adapters/out/git/git';
import { createAgentReviews } from '../application/agent-review';
import { reanchor } from '../domain/anchor';
import { createAgentReviewStorage } from '../adapters/out/filesystem/agent-store';
import { parseDiff } from '../adapters/out/git/parse';
import { folderPicker, type PickFolder } from '../adapters/out/os/folder-picker';

export function createApp(opts: {
  dataDir: string;
  webDir?: string;
  storage?: ReviewStorage;
  startWatch?: StartWatch;
  agentWaitMs?: number;
  pickFolder?: PickFolder | null;
}) {
  const webDir = opts.webDir ?? resolve(import.meta.dirname, '../../dist/web');
  const reviews = createReviewUseCases(reviewGit, opts.storage ?? createStore(opts.dataDir), () => ({
    id: randomUUID(), createdAt: new Date().toISOString(),
  }));
  const registry = createRegistry(opts.dataDir, assertGitRepo);
  const subscriptions = createSubscriptions(
    opts.startWatch ?? ((path, notify) => watchRepo(path, notify, 300, (error) => {
      appendLog(opts.dataDir, 'ERROR', `watcher: ${error instanceof Error ? error.message : String(error)}`);
      console.error('reviewer: watcher:', error);
    })),
    (error) => {
      appendLog(opts.dataDir, 'WARN', `watcher close: ${error instanceof Error ? error.message : String(error)}`);
      console.error('reviewer: could not close watcher:', error);
    },
  );
  const agentReviews = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: createAgentReviewStorage(opts.dataDir),
    async capture(path, query) {
      const [patch, branch] = await Promise.all([
        getRawDiff(path, query?.mode ?? 'uncommitted', query?.base, query?.head),
        currentBranch(path),
      ]);
      return { patch, branch, files: parseDiff(patch) };
    },
    reanchor,
    newId: randomUUID,
    now: () => new Date().toISOString(),
    issueToken: () => randomBytes(32).toString('base64url'),
    digest: token => createHash('sha256').update(token).digest('hex'),
    waitMs: opts.agentWaitMs,
  });
  return createHttpServer({
    webDir, reviews, registry, subscriptions, agentReviews, checkoutRoot,
    pickFolder: opts.pickFolder === undefined ? folderPicker() : opts.pickFolder,
  });
}
