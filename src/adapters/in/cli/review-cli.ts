import { Command, CommanderError } from 'commander';
import type { ReviewOperation } from '../../../application/review-launch';

type CliProcess = {
  on(signal: 'SIGINT' | 'SIGTERM', listener: () => Promise<void>): void;
  exit(code: number): void;
};

export function createCli(review: ReviewOperation, agentCommand: () => Command, runMcp?: () => Promise<void>) {
  return async (args = process.argv.slice(2), cliProcess: CliProcess = process) => {
    const classic = new Command()
      .name('review')
      .description('Start or reuse the local Reviewer server for a Git repository.')
      .argument('[path]', 'Git repository to review', '.')
      .option('--no-open', 'Print the review URL without opening a browser')
      .showHelpAfterError('Run review --help for usage.')
      .addHelpText('after', '\nAgent reviews: review --agent --help\nMCP server:    review mcp   (to review a folder named mcp: review ./mcp)\n\nExamples:\n  review                Review the current repository\n  review ./project --no-open')
      .exitOverride()
      .action(async (path: string, { open }: { open: boolean }) => {
        const r = await review(path, { open });
        console.log(`Reviewer: ${r.url}`);
        if (r.reused) {
          console.log('(added to the Reviewer server that is already running)');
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
        // `review mcp` is the MCP server even in a project with an mcp folder: MCP clients start it from the project root.
        // Review such a folder with `review ./mcp`.
        await runMcp();
      } else {
        await classic.parseAsync(args, { from: 'user' });
      }
    } catch (e) {
      if (e instanceof CommanderError) {
        cliProcess.exit(e.exitCode);
        return;
      }
      console.error(`review: ${e instanceof Error ? e.message : String(e)}`);
      cliProcess.exit(1);
    }
  };
}
