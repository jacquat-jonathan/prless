import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  root: 'src/adapters/in/preact',
  plugins: [preact()],
  // No dev proxy on purpose: the API only accepts requests that come from its own address
  // (protection against DNS rebinding), so the page is always served by the Reviewer server itself.
  build: { outDir: '../../../../dist/web', emptyOutDir: true },
});
