import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ReviewerError } from '../../../application/review-errors';
import type { ReviewOperation, ReviewResult } from '../../../application/review-launch';
import { createBrowserOpener, type OpenBrowser } from '../os/browser-opener';

type LocalReviewServer = {
  start(port: number): Promise<number>;
  registerRepo(path: string): Promise<string>;
  close(): Promise<void>;
};

export const PREFERRED_PORT = 51000;

export function defaultDataDir(platform = process.platform, env = process.env, home = homedir()): string {
  if (env.PRLESS_DATA_DIR) return env.PRLESS_DATA_DIR;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'prless');
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'prless');
  return join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'prless');
}

function readInfo(file: string): { port: number; pid: number } | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function alive(port: number): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/repos`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

export function createLocalReview({ createApp, assertGitRepo, openBrowser = createBrowserOpener({ background: true }) }: {
  createApp: (options: { dataDir: string }) => LocalReviewServer;
  assertGitRepo: (path: string) => Promise<void>;
  /** Skips headless sessions (SSH, CI, no display) and PRLESS_NO_OPEN; the URL is printed either way. */
  openBrowser?: OpenBrowser;
}): ReviewOperation {
  /** Start (or reuse) the Reviewer server and register the repo with it. */
  return async (repoPath, opts = {}) => {
    const dataDir = opts.dataDir ?? defaultDataDir();
    const path = resolve(repoPath);
    await assertGitRepo(path); // fail fast with a readable message
    mkdirSync(dataDir, { recursive: true });
    const infoFile = join(dataDir, 'server.json');
    const finish = (r: ReviewResult) => {
      if (opts.open ?? true) void openBrowser(r.url);
      return r;
    };
    const urlFor = (port: number, id: string) => `http://127.0.0.1:${port}/?repo=${id}`;

    const info = readInfo(infoFile);
    if (info && (await alive(info.port))) {
      const res = await fetch(`http://127.0.0.1:${info.port}/api/repos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !body.id) throw new ReviewerError(body.error ?? 'Could not register the repository');
      return finish({ url: urlFor(info.port, body.id), port: info.port, repoId: body.id, reused: true });
    }

    const app = createApp({ dataDir });
    let port: number;
    try {
      port = await app.start(opts.preferredPort ?? PREFERRED_PORT);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      port = await app.start(0);
    }
    writeFileSync(infoFile, JSON.stringify({ port, pid: process.pid }));
    const repoId = await app.registerRepo(path);
    return finish({
      url: urlFor(port, repoId),
      port,
      repoId,
      reused: false,
      close: async () => {
        await app.close();
        if (readInfo(infoFile)?.pid === process.pid) rmSync(infoFile, { force: true });
      },
    });
  };
}
