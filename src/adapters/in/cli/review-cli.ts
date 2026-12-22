import { Command, CommanderError } from 'commander';
import type { ReviewOperation } from '../../../application/review-launch';
import { cleanOptions, runClean, runDoctor, runLogs, runSetup, runStatus, runStop } from './commands';

type CliProcess = {
  on(signal: 'SIGINT' | 'SIGTERM', listener: () => Promise<void>): void;
  exit(code: number): void;
};

type CliExtras = {
  version: string;
  dataDir?: () => string;
};

export function createCli(review: ReviewOperation, agentCommand: () => Command, runMcp: (() => Promise<void>) | undefined, extras: CliExtras) {
  return async (args = process.argv.slice(2), cliProcess: CliProcess = process) => {
    const classic = new Command()
      .name('prless')
      .version(extras.version)
      .description('Start or reuse the local prless server for a Git repository.')
      .argument('[path]', 'Git repository to review', '.')
      .option('--no-open', 'Print the review URL without opening a browser')
      .showHelpAfterError('Run prless --help for usage.')
      .addHelpText('after', '\nCommands:\n  prless doctor [--fix] Check Node, Git, server health, skill and logs\n  prless setup [--project] Install the local-review AI skill and print MCP setup\n  prless status         Show whether the local server is running\n  prless stop           Stop the running local server\n  prless logs           Show recent local server/CLI logs\n  prless clean          List finished reviews older than 30 days (--days N); --yes deletes them\n  prless mcp            Start the MCP server (for a folder named mcp: prless ./mcp)\n  prless --agent --help Agent review protocol\n\nExamples:\n  prless                Review the current repository\n  prless ./project --no-open')
      .exitOverride()
      .action(async (path: string, { open }: { open: boolean }) => {
        const r = await review(path, { open });
        console.log(`prless: ${r.url}`);
        if (r.reused) {
          console.log('(added to the prless server that is already running)');
          return;
        }
        console.log('Press Ctrl-C to stop.');
        const stop = async () => {
          await r.close?.();
          cliProcess.exit(0);
        };
        cliProcess.on('SIGINT', stop);
        cliProcess.on('SIGTERM', stop);
      });

    try {
      const [first, ...remaining] = args;
      if (first === '--agent') {
        await agentCommand().parseAsync(remaining, { from: 'user' });
      } else if (first === 'mcp' && remaining.length === 0 && runMcp) {
        // `prless mcp` is the MCP server even in a project with an mcp folder: MCP clients start it from the project root.
        // Review such a folder with `prless ./mcp`.
        await runMcp();
      } else if (first === 'doctor' && (remaining.length === 0 || (remaining.length === 1 && remaining[0] === '--fix')) && extras.dataDir) {
        const code = await runDoctor({ dataDir: extras.dataDir(), fix: remaining[0] === '--fix' });
        if (code !== 0) cliProcess.exit(code);
      } else if (first === 'setup' && (remaining.length === 0 || (remaining.length === 1 && remaining[0] === '--project'))) {
        runSetup(remaining[0] === '--project' ? { projectDir: process.cwd() } : {});
      } else if (first === 'status' && remaining.length === 0 && extras.dataDir) {
        const code = await runStatus(extras.dataDir());
        if (code !== 0) cliProcess.exit(code);
      } else if (first === 'stop' && remaining.length === 0 && extras.dataDir) {
        const code = await runStop(extras.dataDir());
        if (code !== 0) cliProcess.exit(code);
      } else if (first === 'clean' && cleanOptions(remaining) && extras.dataDir) {
        await runClean(extras.dataDir(), cleanOptions(remaining)!);
      } else if (first === 'logs' && remaining.length === 0 && extras.dataDir) {
        runLogs(extras.dataDir());
      } else {
        await classic.parseAsync(args, { from: 'user' });
      }
    } catch (e) {
      if (e instanceof CommanderError) {
        cliProcess.exit(e.exitCode);
        return;
      }
      console.error(`prless: ${e instanceof Error ? e.message : String(e)}`);
      cliProcess.exit(1);
    }
  };
}
