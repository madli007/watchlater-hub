import { describe, expect, it } from 'vitest';
import { describeAuthError, emailToUsername, usernameToEmail } from './auth';
import { isCleanupCandidate, isDecisionProtected } from './decision';

describe('usernameToEmail', () => {
  it('maps a username to the reserved .invalid domain', () => {
    expect(usernameToEmail('matej')).toEqual({ ok: true, email: 'matej@watchlater.invalid' });
  });

  it('trims and lowercases', () => {
    expect(usernameToEmail('  Matej ')).toEqual({ ok: true, email: 'matej@watchlater.invalid' });
  });

  it('accepts the full fictitious address', () => {
    expect(usernameToEmail('matej@watchlater.invalid')).toEqual({ ok: true, email: 'matej@watchlater.invalid' });
  });

  it.each(['', 'a', 'ma tej', 'matej@gmail.com', '-matej', 'x'.repeat(33)])('rejects %j', (value) => {
    expect(usernameToEmail(value).ok).toBe(false);
  });
});

describe('emailToUsername', () => {
  it('strips the domain', () => {
    expect(emailToUsername('matej@watchlater.invalid')).toBe('matej');
    expect(emailToUsername(null)).toBe('');
  });
});

describe('describeAuthError', () => {
  it('translates wrong credentials and rate limits', () => {
    expect(describeAuthError({ code: 'invalid_credentials', message: 'Invalid login credentials' })).toMatch(/Napačno/);
    expect(describeAuthError({ status: 429 })).toMatch(/Preveč/);
    expect(describeAuthError({ message: 'Failed to fetch' })).toMatch(/povezave/);
    expect(describeAuthError(null)).toBe('');
  });
});

describe('decisions', () => {
  it('protects keep and maybe', () => {
    expect(isDecisionProtected('keep')).toBe(true);
    expect(isDecisionProtected('maybe')).toBe(true);
    expect(isDecisionProtected('delete')).toBe(false);
    expect(isDecisionProtected('undecided')).toBe(false);
  });

  it('only allows present, unprotected delete videos into cleanup', () => {
    expect(isCleanupCandidate({ decision: 'delete', protected: false, present: true })).toBe(true);
    expect(isCleanupCandidate({ decision: 'delete', protected: true, present: true })).toBe(false);
    expect(isCleanupCandidate({ decision: 'delete', protected: false, present: false })).toBe(false);
    expect(isCleanupCandidate({ decision: 'keep', protected: false, present: true })).toBe(false);
  });
});
