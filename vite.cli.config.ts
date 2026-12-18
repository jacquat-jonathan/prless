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
    ssr: 'src/bootstrap/cli.ts',
    outDir: 'dist/cli',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: {
      external: (id) => external.some((pkg) => id === pkg || id.startsWith(`${pkg}/`)),
      output: { entryFileNames: 'cli.mjs', format: 'es' },
    },
  },
});
