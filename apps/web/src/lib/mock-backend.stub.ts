import type { Backend } from './backend';

/** Replaces mock-backend.ts outside `--mode mock` (vite.config.ts alias), so PGlite never ships. */
export function createMockBackend(): Backend {
  throw new Error('Mock backend is only available with --mode mock');
}
