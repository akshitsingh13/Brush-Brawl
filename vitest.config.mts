import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'client/tests/**/*.test.ts',
      'shared/tests/**/*.test.ts',
      'server/tests/**/*.test.ts',
    ],
  },
});
