import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendLog, logFilePath, MAX_LOG_BYTES, readRecentLogs } from '../src/adapters/out/filesystem/logger';
import { runDoctor, runLogs, runSetup, runStatus, runStop } from '../src/adapters/in/cli/commands';
import { createCli } from '../src/adapters/in/cli/review-cli';
import { defaultDataDir } from '../src/adapters/out/local/review-runtime';

const dirs: string[] = [];
function makeTmp() {
  const dir = join(tmpdir(), `prless-cli-cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('logger', () => {
  it('writes, reads recent lines, and rotates once MAX_LOG_BYTES is reached', () => {
    const dir = makeTmp();
    expect(readRecentLogs(dir)).toEqual([]);
    appendLog(dir, 'INFO', 'started\non port 51000', () => '2026-01-01T00:00:00.000Z');
    appendLog(dir, 'ERROR', 'boom', () => '2026-01-01T00:00:01.000Z');
    expect(readRecentLogs(dir, 1)).toEqual(['2026-01-01T00:00:01.000Z [ERROR] boom']);
    writeFileSync(logFilePath(dir), 'x'.repeat(MAX_LOG_BYTES));
    appendLog(dir, 'WARN', 'after rotate', () => '2026-01-01T00:00:02.000Z');
    expect(existsSync(`${logFilePath(dir)}.1`)).toBe(true);
    expect(readRecentLogs(dir)).toEqual(['2026-01-01T00:00:02.000Z [WARN] after rotate']);
  });
});

describe('runSetup and runLogs', () => {
  it('installs the local-review skill into Claude Code and OpenCode when present', () => {
    const home = makeTmp();
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
    const lines: string[] = [];
    expect(runSetup({ homeDir: home }, (l) => lines.push(l))).toBe(0);
    expect(readFileSync(join(home, '.claude', 'skills', 'local-review', 'SKILL.md'), 'utf8')).toContain('name: local-review');
    expect(readFileSync(join(home, '.config', 'opencode', 'skills', 'local-review', 'SKILL.md'), 'utf8')).toContain('name: local-review');
    expect(lines.some((l) => l.includes('claude mcp add'))).toBe(true);
  });

  it('prints a helpful message when no logs exist, and prints log lines when present', () => {
    const dir = makeTmp();
    const empty: string[] = [];
    expect(runLogs(dir, 10, (l) => empty.push(l))).toBe(0);
    expect(empty[0]).toContain('No logs yet');
    appendLog(dir, 'INFO', 'hello', () => '2026-01-01T00:00:00.000Z');
    const out: string[] = [];
    expect(runLogs(dir, 10, (l) => out.push(l))).toBe(0);
    expect(out).toEqual(['2026-01-01T00:00:00.000Z [INFO] hello']);
  });
});

describe('runDoctor', () => {
  it('passes when Node, Git, data dir, skill, server and logs are healthy', async () => {
    const dir = makeTmp();
    const home = makeTmp();
    runSetup({ homeDir: home }, () => undefined);
    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: 51000, pid: 123 }));
    const lines: string[] = [];
    const code = await runDoctor(
      { dataDir: dir, homeDir: home, nodeVersion: '22.24.0', gitVersion: () => 'git version 2.47.0', checkServer: async () => true },
      (l) => lines.push(l),
    );
    expect(code).toBe(0);
    expect(lines.every((l) => l.startsWith('✓'))).toBe(true);
  });

  it('reports failures for old Node, missing Git, stale/corrupt server.json, missing skill and log errors', async () => {
    const dir = makeTmp();
    const home = makeTmp();
    writeFileSync(join(dir, 'server.json'), '{bad');
    appendLog(dir, 'ERROR', 'failed', () => '2026-01-01T00:00:00.000Z');
    const lines: string[] = [];
    const code = await runDoctor(
      { dataDir: dir, homeDir: home, nodeVersion: '22.21.0', gitVersion: () => { throw new Error('no git'); }, checkServer: async () => false },
      (l) => lines.push(l),
    );
    expect(code).toBe(1);
    expect(lines.some((l) => l.includes('✗ Node.js'))).toBe(true);
    expect(lines.some((l) => l.includes('✗ Git'))).toBe(true);
    expect(lines.some((l) => l.includes('✗ Server: corrupt'))).toBe(true);
    expect(lines.some((l) => l.includes('✗ Skill'))).toBe(true);
    expect(lines.some((l) => l.includes('✗ Logs'))).toBe(true);

    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: 51000, pid: 123 }));
    const lines2: string[] = [];
    await runDoctor({ dataDir: dir, homeDir: home, checkServer: async () => false }, (l) => lines2.push(l));
    expect(lines2.some((l) => l.includes('stale server.json'))).toBe(true);
  });

  it('reports server as not running when server.json is absent and dispatches doctor/logs via createCli', async () => {
    const dir = makeTmp();
    const home = makeTmp();
    const lines: string[] = [];
    await runDoctor({ dataDir: dir, homeDir: home }, (l) => lines.push(l));
    expect(lines.some((l) => l.includes('not running (starts on demand)'))).toBe(true);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const cli = createCli(async () => ({ url: 'http://127.0.0.1:51000', port: 51000, repoId: 'r1', reused: false }), () => new Command(), undefined, { version: '0.0.0-test', dataDir: () => dir });
      const proc = { on: vi.fn(), exit: vi.fn() };
      await cli(['logs'], proc);
      await cli(['doctor'], proc);
      await cli(['status'], proc);
      await cli(['stop'], proc);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No logs yet'));
    } finally {
      logSpy.mockRestore();
    }
  });

  it('fixes stale and corrupt server.json when --fix is passed, supports --project setup, status, stop, and cross-platform data dirs', async () => {
    const dir = makeTmp();
    const home = makeTmp();
    const project = makeTmp();
    runSetup({ projectDir: project }, () => undefined);
    expect(existsSync(join(project, '.claude', 'skills', 'local-review', 'SKILL.md'))).toBe(true);

    writeFileSync(join(dir, 'server.json'), '{bad');
    const fixCorrupt: string[] = [];
    await runDoctor({ dataDir: dir, homeDir: home, fix: true }, (l) => fixCorrupt.push(l));
    expect(fixCorrupt.some((l) => l.includes('removed corrupt server.json'))).toBe(true);
    expect(existsSync(join(dir, 'server.json'))).toBe(false);

    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: 51000, pid: 123 }));
    const fixStale: string[] = [];
    await runDoctor({ dataDir: dir, homeDir: home, fix: true, checkServer: async () => false }, (l) => fixStale.push(l));
    expect(fixStale.some((l) => l.includes('removed stale server.json'))).toBe(true);

    const st: string[] = [];
    expect(await runStatus(dir, async () => true, (l) => st.push(l))).toBe(0);
    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: 51000, pid: 456 }));
    expect(await runStatus(dir, async () => true, (l) => st.push(l))).toBe(0);
    expect(await runStatus(dir, async () => false, (l) => st.push(l))).toBe(1);
    const kill = vi.fn();
    const log = (l: string) => { st.push(l); };
    // Nothing answers as pid 456: the process that has that ID now is not prless and is left alone.
    expect(await runStop(dir, { killPid: kill, checkServer: async () => false, log })).toBe(0);
    expect(kill).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'server.json'))).toBe(false);
    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: 51000, pid: 456 }));
    expect(await runStop(dir, { killPid: () => { throw new Error('EPERM'); }, checkServer: async () => true, log })).toBe(1);
    expect(existsSync(join(dir, 'server.json'))).toBe(true);
    expect(await runStop(dir, { killPid: kill, checkServer: async () => true, log })).toBe(0);
    expect(kill).toHaveBeenCalledExactlyOnceWith(456, 'SIGTERM');
    writeFileSync(join(dir, 'server.json'), '{bad');
    expect(await runStatus(dir, async () => true, (l) => st.push(l))).toBe(1);
    expect(await runStop(dir, { killPid: () => { throw new Error('gone'); }, log })).toBe(0);

    expect(defaultDataDir('darwin', {}, '/h')).toBe('/h/Library/Application Support/prless');
    expect(defaultDataDir('win32', { LOCALAPPDATA: 'C:/Local' }, '/h')).toBe('C:/Local/prless');
    expect(defaultDataDir('win32', {}, '/h')).toBe('/h/AppData/Local/prless');
    expect(defaultDataDir('linux', { XDG_DATA_HOME: '/xdg' }, '/h')).toBe('/xdg/prless');
    expect(defaultDataDir('linux', {}, '/h')).toBe('/h/.local/share/prless');
  });
});
