import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // MockClient creates duplicates on conditional updates unless the FHIR definitions are loaded first.
    setupFiles: ['./test/setup.ts'],
  },
});
