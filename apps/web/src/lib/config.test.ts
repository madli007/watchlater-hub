import { describe, expect, it } from 'vitest';
import { readConfig } from './config';
import { safeNext } from './utils';

describe('readConfig', () => {
  it('reports missing values', () => {
    expect(readConfig({})).toMatchObject({ missing: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'], invalid: [] });
  });

  it('accepts a project URL and publishable key', () => {
    const r = readConfig({ VITE_SUPABASE_URL: 'https://abcdefgh.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x' });
    expect(r.missing).toEqual([]);
    expect(r.invalid).toEqual([]);
  });

  it('refuses secret keys and odd URLs', () => {
    const r = readConfig({ VITE_SUPABASE_URL: 'https://evil.example.com', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' });
    expect(r.invalid).toEqual(['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']);
  });
});

describe('safeNext', () => {
  it.each([
    [null, '/novo'],
    ['/triage?x=1', '/triage?x=1'],
    ['//evil.com', '/novo'],
    ['https://evil.com', '/novo'],
    ['/prijava', '/novo'],
  ])('%j → %j', (input, out) => {
    expect(safeNext(input)).toBe(out);
  });
});
