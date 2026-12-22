import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';

const external = [
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  'chokidar',
  'commander',
  'highlight.js',
  'preact',
];

export default defineConfig({
  build: {
    ssr: true,
    outDir: 'dist/cli',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: {
      input: {
        cli: 'src/bootstrap/cli.ts',
        'agent-daemon': 'src/bootstrap/agent-daemon.ts',
      },
      external: (id) => external.some((pkg) => id === pkg || id.startsWith(`${pkg}/`)),
      output: { entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs', format: 'es' },
    },
  },
});
