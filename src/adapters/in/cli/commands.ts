import { execFileSync } from 'node:child_process';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { logFilePath, readRecentLogs } from '../../out/filesystem/logger';
import { deleteLeftovers, findLeftovers } from '../../out/filesystem/clean';
import { isRunning, readServerInfo, serverInfoFile, type ServerInfo } from '../../out/local/server-info';
import { isStaleLock, startLockFile } from '../../out/local/start-lock';

export type DoctorCheck = { label: string; ok: boolean; detail: string };

export type DoctorDeps = {
  nodeVersion?: string;
  gitVersion?: () => string;
  dataDir: string;
  homeDir?: string;
  fix?: boolean;
  checkServer?: CheckServer;
};

const defaultGitVersion = () => execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

type CheckServer = (info: ServerInfo) => Promise<boolean>;

/** chokidar 6 needs it; keep in step with "engines" in package.json and bin/prless. */
const MIN_NODE = [22, 22];

function supportedNode(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

export async function runDoctor(deps: DoctorDeps, log: (line: string) => void = console.log): Promise<number> {
  const checks: DoctorCheck[] = [];
  const nodeVer = deps.nodeVersion ?? process.versions.node;
  const nodeOk = supportedNode(nodeVer);
  checks.push({ label: 'Node.js', ok: nodeOk, detail: `v${nodeVer}${nodeOk ? '' : ` (requires >=${MIN_NODE.join('.')})`}` });

  try {
    const gitVer = (deps.gitVersion ?? defaultGitVersion)();
    checks.push({ label: 'Git', ok: true, detail: gitVer });
  } catch {
    checks.push({ label: 'Git', ok: false, detail: 'git not found on PATH' });
  }

  try {
    mkdirSync(deps.dataDir, { recursive: true });
    accessSync(deps.dataDir, constants.R_OK | constants.W_OK);
    checks.push({ label: 'Data dir', ok: true, detail: deps.dataDir });
  } catch {
    checks.push({ label: 'Data dir', ok: false, detail: `${deps.dataDir} is not writable` });
  }

  const info = readServerInfo(deps.dataDir);
  if (!info) {
    checks.push({ label: 'Server', ok: true, detail: 'not running (starts on demand)' });
  } else if (info !== 'corrupt' && await (deps.checkServer ?? isRunning)(info)) {
    checks.push({ label: 'Server', ok: true, detail: `running on 127.0.0.1:${info.port} (pid ${info.pid})` });
  } else {
    const what = info === 'corrupt' ? 'corrupt server.json' : `stale server.json (port ${info.port}${deps.fix ? '' : ' unreachable'})`;
    if (deps.fix) rmSync(serverInfoFile(deps.dataDir), { force: true });
    checks.push({ label: 'Server', ok: !!deps.fix, detail: deps.fix ? `removed ${what}` : `${what} — run: prless doctor --fix` });
  }

  // Agents clear a lock left behind on their next start; doctor only says so, or does it now.
  const lock = startLockFile(deps.dataDir);
  if (await isStaleLock(lock)) {
    if (deps.fix) rmSync(lock, { force: true });
    checks.push({ label: 'Start lock', ok: !!deps.fix, detail: deps.fix ? 'removed a lock left by an interrupted start' : 'left by an interrupted start — run: prless doctor --fix' });
  }

  const home = deps.homeDir ?? homedir();
  const skillPath = join(home, '.claude', 'skills', 'local-review', 'SKILL.md');
  checks.push({
    label: 'Skill',
    ok: existsSync(skillPath),
    detail: existsSync(skillPath) ? skillPath : 'not installed (run: prless setup)',
  });

  const recentErrors = readRecentLogs(deps.dataDir, 200).filter((l) => l.includes('[ERROR]'));
  checks.push({
    label: 'Logs',
    ok: recentErrors.length === 0,
    detail: recentErrors.length === 0 ? logFilePath(deps.dataDir) : `${recentErrors.length} recent error(s) — run: prless logs`,
  });

  for (const c of checks) log(`${c.ok ? '✓' : '✗'} ${c.label}: ${c.detail}`);
  return checks.every((c) => c.ok) ? 0 : 1;
}

export function runSetup(
  opts: { homeDir?: string; projectDir?: string; skillSource?: string },
  log: (line: string) => void = console.log,
): number {
  const home = opts.homeDir ?? homedir();
  const bundledSkill = resolve(import.meta.dirname, '../../skills/local-review/SKILL.md');
  const source = opts.skillSource ?? (existsSync(bundledSkill) ? bundledSkill : resolve(import.meta.dirname, '../../../../skills/local-review/SKILL.md'));
  const targets = opts.projectDir
    ? [join(opts.projectDir, '.claude', 'skills', 'local-review', 'SKILL.md')]
    : [join(home, '.claude', 'skills', 'local-review', 'SKILL.md')];
  if (!opts.projectDir && existsSync(join(home, '.config', 'opencode'))) {
    targets.push(join(home, '.config', 'opencode', 'skills', 'local-review', 'SKILL.md'));
  }
  for (const dest of targets) {
    mkdirSync(resolve(dest, '..'), { recursive: true });
    copyFileSync(source, dest);
    log(`Installed local-review skill: ${dest}`);
  }
  log('\nTo enable the MCP server:');
  log('  Claude Code: claude mcp add --scope user prless -- npx -y prless mcp');
  log('  OpenCode:    add "prless": { "type": "local", "command": ["npx", "-y", "prless", "mcp"] } to ~/.config/opencode/opencode.json');
  return 0;
}

export async function runStatus(
  dataDir: string,
  checkServer: CheckServer = isRunning,
  log: (line: string) => void = console.log,
): Promise<number> {
  const info = readServerInfo(dataDir);
  if (!info) {
    log('prless server is not running.');
    return 0;
  }
  if (info === 'corrupt') {
    log('prless server status unknown (corrupt server.json).');
    return 1;
  }
  const up = await checkServer(info);
  log(up ? `prless server running on http://127.0.0.1:${info.port} (pid ${info.pid})` : `prless server is not reachable (stale server.json on port ${info.port}).`);
  return up ? 0 : 1;
}

/** Stops the server that says it is the recorded process. A recorded process ID alone proves nothing: after a crash
 *  the system may have given it to another program, which must not be killed. */
export async function runStop(
  dataDir: string,
  { killPid = (pid, signal) => { process.kill(pid, signal); }, checkServer = isRunning, log = console.log }: {
    killPid?: (pid: number, signal: NodeJS.Signals) => void; checkServer?: CheckServer; log?: (line: string) => void;
  } = {},
): Promise<number> {
  const info = readServerInfo(dataDir);
  if (!info) {
    log('prless server is not running.');
    return 0;
  }
  if (info !== 'corrupt' && await checkServer(info)) {
    try {
      killPid(info.pid, 'SIGTERM');
    } catch (error) {
      log(`Could not stop the prless server (pid ${info.pid}): ${(error as Error).message}`);
      return 1;
    }
    rmSync(serverInfoFile(dataDir), { force: true });
    log(`Stopped prless server (pid ${info.pid}).`);
    return 0;
  }
  rmSync(serverInfoFile(dataDir), { force: true });
  log('No prless server is running there. Cleaned up stale server.json.');
  return 0;
}

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Lists what is stored and no longer needed, and deletes it only when asked to. */
export async function runClean(
  dataDir: string, { days = 30, yes = false }: { days?: number; yes?: boolean } = {}, log: (line: string) => void = console.log,
): Promise<number> {
  const leftovers = await findLeftovers(dataDir, days);
  if (!leftovers.length) {
    log(`Nothing to clean: no finished review is older than ${days} days.`);
    return 0;
  }
  for (const { label, bytes } of leftovers) log(`${megabytes(bytes).padStart(10)}  ${label}`);
  const total = `${leftovers.length} finished ${leftovers.length === 1 ? 'review' : 'reviews'}, ${megabytes(leftovers.reduce((sum, { bytes }) => sum + bytes, 0))}`;
  if (yes) await deleteLeftovers(leftovers);
  log(yes ? `Deleted ${total}.` : `${total}. Delete them with: prless clean --yes${days === 30 ? '' : ` --days ${days}`}`);
  return 0;
}

/** The options of `prless clean`, or null when they are not understood. */
export function cleanOptions(args: string[]): { days?: number; yes?: boolean } | null {
  const options: { days?: number; yes?: boolean } = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--yes') options.yes = true;
    else if (args[i] === '--days' && /^\d+$/.test(args[i + 1] ?? '')) options.days = Number(args[++i]);
    else return null;
  }
  return options;
}

export function runLogs(dataDir: string, count = 50, log: (line: string) => void = console.log): number {
  const lines = readRecentLogs(dataDir, count);
  if (lines.length === 0) {
    log(`No logs yet (${logFilePath(dataDir)}).`);
    return 0;
  }
  for (const line of lines) log(line);
  return 0;
}
