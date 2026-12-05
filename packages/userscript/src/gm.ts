// Tampermonkey APIs (@grant in vite.config.ts). The token lives in GM storage, never in the page's localStorage.
import type { DailyCounter, DeleteRun } from './execute';
import type { Transport } from './hub';

type GmResponse = { status: number; responseText: string };
declare function GM_getValue<T>(key: string, defaultValue: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_xmlhttpRequest(details: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  responseType?: 'text';
  anonymous?: boolean;
  onload(res: GmResponse): void;
  onerror(res: unknown): void;
  ontimeout(): void;
}): void;

export type Settings = { hubUrl: string; token: string; dailyLimit: number };

export type Store = {
  settings(): Settings;
  saveSettings(s: Settings): void;
  run(): DeleteRun | null;
  saveRun(run: DeleteRun | null): void;
  daily(): DailyCounter;
  saveDaily(c: DailyCounter): void;
};

export function gmStore(defaultHubUrl: string): Store {
  return {
    settings: () => ({ hubUrl: defaultHubUrl, token: '', dailyLimit: 300, ...GM_getValue<Partial<Settings>>('settings', {}) }),
    saveSettings: (s) => GM_setValue('settings', s),
    run: () => GM_getValue<DeleteRun | null>('run', null),
    saveRun: (run) => GM_setValue('run', run),
    daily: () => GM_getValue<DailyCounter>('daily', { date: '', count: 0 }),
    saveDaily: (c) => GM_setValue('daily', c),
  };
}

/** GM_xmlhttpRequest: no cookies (anonymous), 60 s timeout; network errors become status 0. */
export const gmTransport: Transport = (req) =>
  new Promise((resolve) => {
    GM_xmlhttpRequest({
      method: req.method,
      url: req.url,
      headers: req.headers,
      ...(req.body === undefined ? {} : { data: req.body }),
      timeout: 60_000,
      anonymous: true,
      responseType: 'text',
      onload: (res) => resolve({ status: res.status, text: res.responseText }),
      onerror: () => resolve({ status: 0, text: '' }),
      ontimeout: () => resolve({ status: 0, text: '' }),
    });
  });
