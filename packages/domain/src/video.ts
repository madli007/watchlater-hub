import type { Decision } from './decision';

/** Metadata the export provides; the same columns as in `public.videos` (snake_case on purpose). */
export type VideoMeta = {
  video_id: string;
  position: number | null;
  title: string;
  channel_id: string | null;
  channel_name: string | null;
  channel_handle: string | null;
  duration_s: number | null;
  published_at_approx: string | null;
  published_text: string | null;
  view_count: number | null;
  views_text: string | null;
  thumbnail_url: string | null;
  is_unavailable: boolean;
  watch_progress_pct: number | null;
  badges: string[];
};

/** User-owned fields an import never touches. */
export type VideoUserState = {
  decision: Decision;
  protected: boolean;
  tags: string[];
  note: string;
};

/** A row of `public.videos` as the client sees it. */
export type VideoRow = VideoMeta &
  VideoUserState & {
    rule_tags: string[];
    /** null = never decided, 'manual' = the user, 'rule:<id>' = a rule (rules never override manual). */
    decision_source: string | null;
    present: boolean;
    archived_at: string | null;
    first_seen_import: string | null;
    last_seen_import: string | null;
    version: number;
    updated_at: string;
  };

export const DB_LIMITS = {
  title: 1000,
  channelName: 500,
  channelHandle: 200,
  publishedText: 200,
  viewsText: 200,
  thumbnailUrl: 2000,
  note: 10_000,
  badge: 100,
  badges: 20,
  tag: 50,
  tags: 50,
} as const;

export function videoUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

export function thumbnailUrl(video: Pick<VideoMeta, 'video_id' | 'thumbnail_url'>): string {
  return video.thumbnail_url ?? `https://i.ytimg.com/vi/${encodeURIComponent(video.video_id)}/mqdefault.jpg`;
}

export function embedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&rel=0`;
}
