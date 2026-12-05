import { CHANNEL_ID_RE, cleanText, foldText } from './text';

export type ChannelRef = {
  channel_id: string | null;
  channel_handle: string | null;
  channel_name: string | null;
};

/** Extracts the stable `UC…` id or the `@handle` from a channel URL. */
export function parseChannelUrl(url: unknown): { channelId: string | null; handle: string | null } {
  const text = cleanText(url);
  const id = text.match(/\/channel\/(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)/)?.[1] ?? null;
  let handle: string | null = null;
  const h = text.match(/\/@([^/?#\s]+)/)?.[1];
  if (h) {
    try {
      handle = '@' + decodeURIComponent(h);
    } catch {
      handle = '@' + h;
    }
  }
  return { channelId: id && CHANNEL_ID_RE.test(id) ? id : null, handle };
}

export function normalizeHandle(value: unknown): string | null {
  const text = cleanText(value);
  if (!text) return null;
  return text.startsWith('@') ? text : '@' + text;
}

/**
 * Key used for grouping and the channel filter: `UC…` if known, otherwise the handle, otherwise the name.
 */
export function channelKey(c: ChannelRef): string {
  if (c.channel_id) return c.channel_id;
  if (c.channel_handle) return c.channel_handle.toLowerCase();
  if (c.channel_name) return 'name:' + foldText(c.channel_name);
  return 'unknown';
}

/**
 * Same channel? With `UC…` on both sides only the id counts, so a renamed handle is not a channel change.
 */
export function sameChannel(a: ChannelRef, b: ChannelRef): boolean {
  if (a.channel_id && b.channel_id) return a.channel_id === b.channel_id;
  if (a.channel_handle && b.channel_handle) return a.channel_handle.toLowerCase() === b.channel_handle.toLowerCase();
  if (a.channel_name && b.channel_name) return a.channel_name.toLowerCase() === b.channel_name.toLowerCase();
  // One side knows nothing: not evidence of a change.
  return true;
}

export function channelLabel(c: ChannelRef): string {
  return c.channel_name || c.channel_handle || c.channel_id || 'Neznan kanal';
}
