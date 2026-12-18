import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createCli } from '../adapters/in/cli/review-cli';
import { assertGitRepo } from '../adapters/out/git/git';
import { createLocalReview, defaultDataDir } from '../adapters/out/local/review-runtime';
import { createAgentCommand } from '../adapters/in/cli/agent-cli';
import { runMcpServer } from '../adapters/in/mcp/agent-mcp';
import { createAgentClient } from '../adapters/out/http/agent-cli-client';
import { createApp } from './server';

export { defaultDataDir, PREFERRED_PORT } from '../adapters/out/local/review-runtime';
export type { ReviewOptions, ReviewResult } from '../application/review-launch';

export const review = createLocalReview({ createApp, assertGitRepo });
export const runCli = createCli(
  review,
  () => createAgentCommand(createAgentClient(defaultDataDir())),
  () => runMcpServer(createAgentClient(defaultDataDir())),
  { version: '0.1.0', dataDir: defaultDataDir },
);

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) void runCli();
} catch {
  /* not run as a script */
}
