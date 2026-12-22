import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../../../contracts/review-value';

/** The protocol this version of the server speaks; a server with another one is left alone and replaced. */
export const PROTOCOL = 3;

export type ServerInfo = { port: number; pid: number };
export type ServerHealth = { protocol: number; pid: number };

export const serverInfoFile = (dataDir: string) => join(dataDir, 'server.json');

function isServerInfo(value: unknown): value is ServerInfo {
  return isRecord(value) && Number.isInteger(value.pid) && Number.isInteger(value.port)
    && (value.port as number) > 0 && (value.port as number) <= 65535;
}

/** Where the last started server said it runs: null when none did, 'corrupt' when the file cannot be read. */
export function readServerInfo(dataDir: string): ServerInfo | 'corrupt' | null {
  let raw: string;
  try {
    raw = readFileSync(serverInfoFile(dataDir), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'corrupt';
  }
  try {
    const value: unknown = JSON.parse(raw);
    return isServerInfo(value) ? value : 'corrupt';
  } catch {
    return 'corrupt';
  }
}

/** What the prless server on a port says about itself; null when nothing, or something else, answers there. */
export async function serverHealth(port: number): Promise<ServerHealth | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/agent/health`, { signal: AbortSignal.timeout(1000) });
    const value: unknown = response.ok ? await response.json() : null;
    return isRecord(value) && Number.isInteger(value.protocol) && Number.isInteger(value.pid) ? value as ServerHealth : null;
  } catch {
    return null;
  }
}

/** Whether the process that wrote server.json still serves there. A process or port reused by something else does not count. */
export async function isRunning(info: ServerInfo): Promise<boolean> {
  return (await serverHealth(info.port))?.pid === info.pid;
}
