import { execFileSync } from 'node:child_process';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { logFilePath, readRecentLogs } from '../../out/filesystem/logger';

export type DoctorCheck = { label: string; ok: boolean; detail: string };

export type DoctorDeps = {
  nodeVersion?: string;
  gitVersion?: () => string;
  dataDir: string;
  homeDir?: string;
  fix?: boolean;
  checkServer?: (port: number) => Promise<boolean>;
};

const defaultGitVersion = () => execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function defaultCheckServer(port: number): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/repos`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

export async function runDoctor(deps: DoctorDeps, log: (line: string) => void = console.log): Promise<number> {
  const checks: DoctorCheck[] = [];
  const nodeVer = deps.nodeVersion ?? process.versions.node;
  const major = Number(nodeVer.split('.')[0]);
  checks.push({ label: 'Node.js', ok: major >= 20, detail: `v${nodeVer}${major >= 20 ? '' : ' (requires >=20)'}` });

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

  const infoFile = join(deps.dataDir, 'server.json');
  if (existsSync(infoFile)) {
    try {
      const info = JSON.parse(readFileSync(infoFile, 'utf8')) as { port: number; pid: number };
      const up = await (deps.checkServer ?? defaultCheckServer)(info.port);
      if (!up && deps.fix) {
        rmSync(infoFile, { force: true });
        checks.push({ label: 'Server', ok: true, detail: `removed stale server.json (port ${info.port})` });
      } else {
        checks.push({ label: 'Server', ok: up, detail: up ? `running on 127.0.0.1:${info.port} (pid ${info.pid})` : `stale server.json (port ${info.port} unreachable) — run: prless doctor --fix` });
      }
    } catch {
      if (deps.fix) {
        rmSync(infoFile, { force: true });
        checks.push({ label: 'Server', ok: true, detail: 'removed corrupt server.json' });
      } else {
        checks.push({ label: 'Server', ok: false, detail: 'corrupt server.json — run: prless doctor --fix' });
      }
    }
  } else {
    checks.push({ label: 'Server', ok: true, detail: 'not running (starts on demand)' });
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
  checkServer: (port: number) => Promise<boolean> = defaultCheckServer,
  log: (line: string) => void = console.log,
): Promise<number> {
  const infoFile = join(dataDir, 'server.json');
  if (!existsSync(infoFile)) {
    log('prless server is not running.');
    return 0;
  }
  try {
    const info = JSON.parse(readFileSync(infoFile, 'utf8')) as { port: number; pid: number };
    const up = await checkServer(info.port);
    log(up ? `prless server running on http://127.0.0.1:${info.port} (pid ${info.pid})` : `prless server is not reachable (stale server.json on port ${info.port}).`);
    return up ? 0 : 1;
  } catch {
    log('prless server status unknown (corrupt server.json).');
    return 1;
  }
}

export function runStop(
  dataDir: string,
  killPid: (pid: number, signal: NodeJS.Signals) => void = (pid, sig) => process.kill(pid, sig),
  log: (line: string) => void = console.log,
): number {
  const infoFile = join(dataDir, 'server.json');
  if (!existsSync(infoFile)) {
    log('prless server is not running.');
    return 0;
  }
  try {
    const info = JSON.parse(readFileSync(infoFile, 'utf8')) as { pid: number };
    killPid(info.pid, 'SIGTERM');
    rmSync(infoFile, { force: true });
    log(`Stopped prless server (pid ${info.pid}).`);
    return 0;
  } catch {
    rmSync(infoFile, { force: true });
    log('Cleaned up stale server.json.');
    return 0;
  }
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
