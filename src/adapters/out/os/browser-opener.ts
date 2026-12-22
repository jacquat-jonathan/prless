import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from 'node:child_process';

export type BrowserOpen =
  | { status: 'opened' }
  | { status: 'skipped'; reason: 'disabled' | 'ssh' | 'no-display' | 'ci' }
  | { status: 'failed'; reason: string };

export type OpenBrowser = (url: string) => Promise<BrowserOpen>;

type Spawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;
type SkipReason = Extract<BrowserOpen, { status: 'skipped' }>['reason'];

/** The command that opens a URL, by platform; `start` on Windows is a shell command, and a shell would split the URL at `&`. */
const OPENERS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['open'],
  win32: ['rundll32', 'url.dll,FileProtocolHandler'],
};

/** How long the opener may run before it counts as opened: `xdg-open` can stay with the browser it started. */
const OPENER_GRACE_MS = 3_000;

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

function skipReason(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): SkipReason | undefined {
  if (isSet(env.PRLESS_NO_OPEN)) return 'disabled';
  if (isSet(env.CI)) return 'ci';
  if (env.SSH_CONNECTION || env.SSH_TTY) return 'ssh';
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return 'no-display';
}

/**
 * Opens a URL in the user's browser, or says why it did not. The opener never shares this process's
 * stdio: the MCP server speaks JSON-RPC on stdout.
 *
 * An awaited call keeps the process alive until it settles; otherwise Node would exit before the caller
 * reports the result. With `background`, nobody awaits the result and the process may exit at once.
 */
export function createBrowserOpener(deps: {
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; spawn?: Spawn; background?: boolean;
} = {}): OpenBrowser {
  const background = deps.background ?? false;
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const spawn = deps.spawn ?? spawnProcess;
  return async url => {
    const reason = skipReason(platform, env);
    if (reason) return { status: 'skipped', reason };
    const [command, ...leading] = OPENERS[platform] ?? ['xdg-open'];
    return new Promise<BrowserOpen>(resolve => {
      let child: ChildProcess;
      try {
        child = spawn(command, [...leading, url], { stdio: 'ignore', detached: true, env });
      } catch (error) {
        resolve({ status: 'failed', reason: (error as Error).message });
        return;
      }
      const finish = (result: BrowserOpen) => {
        clearTimeout(timer);
        // An opener still running (xdg-open can stay with the browser) must not hold the process.
        child.unref();
        resolve(result);
      };
      const timer = setTimeout(finish, OPENER_GRACE_MS, { status: 'opened' });
      if (background) {
        timer.unref();
        child.unref();
      }
      child.once('error', (error: NodeJS.ErrnoException) => finish({
        status: 'failed', reason: error.code === 'ENOENT' ? `${command} was not found` : error.message,
      }));
      child.once('exit', (code, signal) => finish(code === 0 ? { status: 'opened' } : {
        status: 'failed', reason: code === null ? `${command} was stopped by ${signal}` : `${command} exited with code ${code}`,
      }));
    });
  };
}
