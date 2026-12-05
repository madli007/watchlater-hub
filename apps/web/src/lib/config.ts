import type { Backend } from './backend';
import { createMockBackend } from './mock-backend';
import { createSupabaseBackend } from './supabase-backend';

export type ConfigResult = { ok: true; backend: Backend } | { ok: false; missing: string[]; invalid: string[] };

export function readConfig(env: Record<string, string | undefined>): { url?: string; key?: string; missing: string[]; invalid: string[] } {
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  const missing: string[] = [];
  const invalid: string[] = [];
  if (!url) missing.push('VITE_SUPABASE_URL');
  else if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(url)) {
    invalid.push('VITE_SUPABASE_URL');
  }
  if (!key) missing.push('VITE_SUPABASE_PUBLISHABLE_KEY');
  else if (/^sb_secret_/.test(key) || key.includes('service_role')) invalid.push('VITE_SUPABASE_PUBLISHABLE_KEY');
  return { url, key, missing, invalid };
}

export function createBackend(): ConfigResult {
  if (import.meta.env.MODE === 'mock') return { ok: true, backend: createMockBackend() };
  const { url, key, missing, invalid } = readConfig(import.meta.env);
  if (missing.length || invalid.length || !url || !key) return { ok: false, missing, invalid };
  return { ok: true, backend: createSupabaseBackend(url, key) };
}
