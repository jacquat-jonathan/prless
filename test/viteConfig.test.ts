import { describe, it, expect } from 'vitest';
import config from '../vite.config';

describe('vite config', () => {
  it('has no dev proxy to the API, because the API refuses any host or origin that is not its own', () => {
    expect(config.server?.proxy).toBeUndefined();
  });

  it('builds into dist/web, where the server looks for the page', () => {
    expect(config.build?.outDir).toBe('../../../../dist/web');
  });
});
