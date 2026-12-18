import { describe, it, expect } from 'vitest';
import { makeTmpRepo } from './helpers/tmpRepo';
import { watchRepo } from '../src/adapters/out/filesystem/watch';

describe('watchRepo', () => {
  it('survives a watcher error instead of crashing the process', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const errors: unknown[] = [];
    const w = watchRepo(repo.dir, () => undefined, 300, (e) => errors.push(e));
    await w.ready;
    expect(() => w.watcher.emit('error', new Error('EMFILE: too many open files'))).not.toThrow();
    expect(errors).toHaveLength(1);
    await w.close();
  });
});
