import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from './server';
import { serverKey } from '../adapters/out/filesystem/server-key';
import { writePrivateFile } from '../adapters/out/filesystem/agent-store';

type ServerInfo = { port: number; pid: number };

async function readInfo(path: string): Promise<Partial<ServerInfo>> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Partial<ServerInfo>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

export async function startAgentDaemon(dataDir: string) {
  const metadata = join(dataDir, 'server.json');
  const previous = join(dataDir, 'agent-server-port.json');
  const app = createApp({ dataDir, key: serverKey(dataDir) });
  let port: number;
  try {
    port = await app.start((await readInfo(previous)).port ?? 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    port = await app.start();
  }
  try {
    await writePrivateFile(previous, { port });
    await writePrivateFile(metadata, { port, pid: process.pid });
  } catch (error) {
    await app.close();
    throw error;
  }
  return {
    port,
    async close() {
      await app.close();
      if ((await readInfo(metadata)).pid === process.pid) await rm(metadata, { force: true });
    },
  };
}

async function run() {
  const dataDir = process.argv[2];
  if (!dataDir) throw new Error('Agent server needs a data directory');
  const server = await startAgentDaemon(dataDir);
  const shutdown = () => { void server.close().catch(() => { process.exitCode = 1; }); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) await run();
