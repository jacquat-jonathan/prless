import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createReviewUseCases, type ReviewStorage } from '../application/review';
import { createHttpServer } from '../adapters/in/http/server';
import { createSubscriptions, type StartWatch } from '../adapters/in/http/subscriptions';
import { createRegistry } from '../adapters/out/filesystem/registry';
import { createStore } from '../adapters/out/filesystem/store';
import { watchRepo } from '../adapters/out/filesystem/watch';
import { appendLog } from '../adapters/out/filesystem/logger';
import { captureDiff, checkoutRoot, currentBranch, locateRepo } from '../adapters/out/git/git';
import { createCheckpoints } from '../adapters/out/git/checkpoints';
import { reviewGit } from '../adapters/out/git/review-git';
import { createPreferences } from '../adapters/out/filesystem/preferences';
import { createHistory } from '../application/history';
import { createAgentReviews } from '../application/agent-review';
import { reanchor } from '../domain/anchor';
import { createAgentReviewStorage } from '../adapters/out/filesystem/agent-store';
import { parseDiff } from '../adapters/out/git/parse';
import { diffSnapshots, snapshotTarget } from '../adapters/out/git/snapshot';
import { folderPicker, type PickFolder } from '../adapters/out/os/folder-picker';

export function createApp(opts: {
  dataDir: string;
  /** The server's key (`serverKey(dataDir)`); null, for tests, answers any local request. */
  key: string | null;
  webDir?: string;
  storage?: ReviewStorage;
  startWatch?: StartWatch;
  agentWaitMs?: number;
  pickFolder?: PickFolder | null;
}) {
  const webDir = opts.webDir ?? resolve(import.meta.dirname, '../../dist/web');
  const store = createStore(opts.dataDir);
  const agentStorage = createAgentReviewStorage(opts.dataDir);
  const preferences = createPreferences(opts.dataDir);
  const reviews = createReviewUseCases(reviewGit, opts.storage ?? store, () => ({
    id: randomUUID(), createdAt: new Date().toISOString(),
  }), createCheckpoints(opts.dataDir));
  const registry = createRegistry(opts.dataDir, locateRepo, (kept) => {
    appendLog(opts.dataDir, 'WARN', `the repository list could not be read; it was kept as ${kept} and a new one started`);
  });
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
  /** Snapshot objects of one review, kept for as long as the review. */
  const snapshotStore = (reviewId: string) => join(opts.dataDir, 'agent-snapshots', reviewId);
  const agentReviews = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: agentStorage,
    notesEnabled: () => preferences.read().agentNotes,
    async capture(path, target) {
      const [{ patch, commits }, branch] = await Promise.all([captureDiff(path, target), currentBranch(path)]);
      return { patch, branch, commits, files: parseDiff(patch) };
    },
    // A failed snapshot is logged and leaves the round without its changes; it never fails a send or an answer.
    snapshotTree: (path, reviewId, target) => snapshotTarget(path, snapshotStore(reviewId), target).catch((error: unknown) => {
      appendLog(opts.dataDir, 'WARN', `agent snapshot of review ${reviewId} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }),
    compareTrees: async (path, reviewId, from, to) => parseDiff(await diffSnapshots(path, snapshotStore(reviewId), from, to)),
    reanchor,
    newId: randomUUID,
    now: () => new Date().toISOString(),
    issueToken: () => randomBytes(32).toString('base64url'),
    digest: token => createHash('sha256').update(token).digest('hex'),
    waitMs: opts.agentWaitMs,
  });
  return createHttpServer({
    webDir, reviews, registry, subscriptions, agentReviews, checkoutRoot, key: opts.key, preferences,
    history: createHistory({ classic: store.list, agent: agentStorage.list }),
    pickFolder: opts.pickFolder === undefined ? folderPicker() : opts.pickFolder,
  });
}
