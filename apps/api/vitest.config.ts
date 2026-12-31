import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { TEST_WORKERS } from './test/env';

export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 30000,
    hookTimeout: 60000,
    // Integration tests: files run side by side, each worker on its own database (see test/env.ts).
    pool: 'forks',
    maxWorkers: TEST_WORKERS,
  },
});
