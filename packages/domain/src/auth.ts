import { z } from 'zod';

/**
 * Supabase Auth works with e-mail addresses. The hub only asks for a username,
 * which is mapped to a fictitious address on the reserved `.invalid` TLD (RFC 2606),
 * so no real mailbox can ever receive anything.
 */
export const LOGIN_EMAIL_DOMAIN = 'watchlater.invalid';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Uporabniško ime mora imeti vsaj 2 znaka.')
  .max(32, 'Uporabniško ime ima lahko največ 32 znakov.')
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Dovoljene so male črke, številke, pika, podčrtaj in vezaj.');

export type UsernameResult = { ok: true; email: string } | { ok: false; error: string };

export function usernameToEmail(input: string): UsernameResult {
  const raw = input.trim();
  // Allow pasting the full fictitious address as well.
  const suffix = `@${LOGIN_EMAIL_DOMAIN}`;
  const candidate = raw.toLowerCase().endsWith(suffix) ? raw.slice(0, -suffix.length) : raw;
  const parsed = usernameSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Neveljavno uporabniško ime.' };
  }
  return { ok: true, email: `${parsed.data}${suffix}` };
}

export function emailToUsername(email: string | null | undefined): string {
  if (!email) return '';
  const suffix = `@${LOGIN_EMAIL_DOMAIN}`;
  return email.toLowerCase().endsWith(suffix) ? email.slice(0, -suffix.length) : email;
}

/** Maps Supabase Auth error messages/codes to Slovenian UI text. */
export function describeAuthError(error: { message?: string; code?: string; status?: number } | null): string {
  if (!error) return '';
  const code = error.code ?? '';
  const message = (error.message ?? '').toLowerCase();
  if (code === 'invalid_credentials' || message.includes('invalid login credentials')) {
    return 'Napačno uporabniško ime ali geslo.';
  }
  if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || error.status === 429) {
    return 'Preveč poskusov. Počakaj nekaj minut in poskusi znova.';
  }
  if (code === 'user_banned') return 'Račun je zaklenjen.';
  if (message.includes('failed to fetch') || message.includes('network')) {
    return 'Ni povezave s strežnikom. Preveri internet in poskusi znova.';
  }
  return 'Prijava ni uspela. Poskusi znova.';
}
