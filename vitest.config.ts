import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 20000,
    // No test may open a real browser window; a test that exercises the opener clears this and stubs the command.
    env: { PRLESS_NO_OPEN: '1' },
    reporters: ['default', 'junit'],
    outputFile: { junit: 'vitest-report/junit.xml' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts'],
      reporter: ['json-summary', 'html'],
    },
  },
});
