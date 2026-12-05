/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Content-Security-Policy as a <meta> tag (GitHub Pages cannot set headers).
 * Only applied to builds: the dev server needs inline scripts for React Fast Refresh.
 */
function csp(supabaseUrl: string | undefined): Plugin {
  let connect = "'self'";
  if (supabaseUrl) {
    const url = new URL(supabaseUrl);
    connect += ` ${url.origin} wss://${url.host}`;
  }
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://i.ytimg.com",
    "font-src 'self'",
    `connect-src ${connect}`,
    'frame-src https://www.youtube-nocookie.com',
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return {
    name: 'wlh-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    base: './',
    resolve: {
      alias: [
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
        // The mock (PGlite in a worker, ~16 MB) exists only in `--mode mock` and tests.
        ...(mode === 'mock' || mode === 'test'
          ? []
          : [{ find: /^\.\/mock-backend$/, replacement: fileURLToPath(new URL('./src/lib/mock-backend.stub.ts', import.meta.url)) }]),
      ],
    },
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    plugins: [
      react(),
      tailwindcss(),
      csp(mode === 'mock' ? undefined : env.VITE_SUPABASE_URL),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
        manifest: {
          name: 'Watch Later Hub',
          short_name: 'WL Hub',
          description: 'Zasebno pospravljanje YouTube Watch Later seznama',
          lang: 'sl',
          start_url: './',
          scope: './',
          id: './',
          display: 'standalone',
          background_color: '#0b0d12',
          theme_color: '#0b0d12',
          icons: [
            { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // Static files only. Supabase responses are never cached (no runtimeCaching).
          globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
          navigateFallback: 'index.html',
          // Opening the userscript must reach the network (Tampermonkey's install page), never the app shell.
          navigateFallbackDenylist: [/\.user\.js$/],
          cleanupOutdatedCaches: true,
          runtimeCaching: [],
        },
      }),
    ],
    // PGlite (mock mode only) ships its own wasm/data files; pre-bundling breaks their URLs.
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    worker: { format: 'es' },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
    build: { sourcemap: false, chunkSizeWarningLimit: 900 },
    test: {
      name: 'web',
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
    },
  };
});
