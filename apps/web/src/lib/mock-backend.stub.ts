import type { Backend } from './backend';

/** Replaces mock-backend.ts outside `--mode mock` (vite.config.ts alias), so PGlite never ships. */
export function createMockBackend(): Backend {
  throw new Error('Mock backend is only available with --mode mock');
}

export function mockEdge(): Promise<{ status: number; text: string }> {
  throw new Error('Mock edge functions are only available with --mode mock');
}
