import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createCli } from '../adapters/in/cli/review-cli';
import { assertGitRepo, checkoutRoot } from '../adapters/out/git/git';
import { createBrowserOpener } from '../adapters/out/os/browser-opener';
import { createLocalReview, defaultDataDir } from '../adapters/out/local/review-runtime';
import { createAgentCommand } from '../adapters/in/cli/agent-cli';
import { runMcpServer } from '../adapters/in/mcp/agent-mcp';
import { createAgentClient } from '../adapters/out/http/agent-cli-client';
import { createApp } from './server';
import packageJson from '../../package.json' with { type: 'json' };

export { defaultDataDir, PREFERRED_PORT } from '../adapters/out/local/review-runtime';
export type { ReviewOptions, ReviewResult } from '../application/review-launch';

export const review = createLocalReview({ createApp, assertGitRepo });
/** The agent awaits the opener to report whether the browser opened; the opener never writes to stdout. */
const agentClient = () => createAgentClient(defaultDataDir(), { checkoutRoot, openBrowser: createBrowserOpener() });
export const runCli = createCli(
  review,
  () => createAgentCommand(agentClient()),
  () => runMcpServer(agentClient(), packageJson.version),
  { version: packageJson.version, dataDir: defaultDataDir },
);

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) void runCli();
} catch {
  /* not run as a script */
}
