/**
 * Every YouTube selector the script uses, in one place. When YouTube changes its markup, this is the
 * only file to update (and the fixtures in test/fixtures). The start-up health check
 * (extract.ts → healthCheck) reports a broken selector instead of exporting empty fields.
 * Taken over from the verified userscript 0.9.0 and extended for the newer "view model" markup.
 */
export const SELECTORS_VERSION = '2026-12-05';

export const SELECTORS = {
  row: 'ytd-playlist-video-renderer',
  title: 'a#video-title',
  thumbnailLink: 'a#thumbnail',
  channel: 'ytd-channel-name a, #channel-name a',
  metadataParts: '#metadata-line span, #video-info span',
  durationOverlay: 'ytd-thumbnail-overlay-time-status-renderer, yt-thumbnail-overlay-badge-view-model',
  durationText: '#text, .badge-shape-wiz__text, .yt-badge-shape__text, badge-shape',
  progress: 'ytd-thumbnail-overlay-resume-playback-renderer #progress, .ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment',
  thumbnailImg: 'ytd-thumbnail img, yt-image img',
  badge: 'ytd-badge-supported-renderer .badge, ytd-badge-supported-renderer badge-shape',
  continuation: 'ytd-continuation-item-renderer',
  header: 'ytd-playlist-header-renderer, yt-page-header-renderer, ytd-playlist-sidebar-primary-info-renderer',
  alerts: 'ytd-alert-with-button-renderer, ytd-playlist-sidebar-renderer ytd-message-renderer, yt-alert-renderer',
  menuButton: [
    '#menu ytd-menu-renderer yt-icon-button button',
    '#menu yt-icon-button button',
    'ytd-menu-renderer yt-icon-button button',
    '#menu button[aria-label]',
    "button[aria-label='Action menu']",
    "button[aria-label='Meni z dejanji']",
  ],
  menuItems: [
    'ytd-menu-popup-renderer ytd-menu-service-item-renderer',
    'tp-yt-iron-dropdown ytd-menu-service-item-renderer',
    'ytd-menu-popup-renderer yt-list-item-view-model',
  ].join(', '),
  menuPopup: 'ytd-menu-popup-renderer, tp-yt-iron-dropdown',
  menuLabel: 'yt-formatted-string, .yt-core-attributed-string, #label',
  captcha: 'form#captcha-form, iframe[src*="recaptcha"], #recaptcha, .g-recaptcha',
  notices: 'tp-yt-paper-toast#toast, yt-notification-action-renderer, ytd-popup-container tp-yt-paper-dialog',
} as const;
