import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import monkey from 'vite-plugin-monkey';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const webDir = fileURLToPath(new URL('../../apps/web', import.meta.url));

/**
 * Builds watchlater-hub.user.js. The root `npm run build` puts it into apps/web/dist (build:hub), so GitHub Pages serves it next
 * to the hub and Tampermonkey updates it from there (@updateURL/@downloadURL). scan-build checks it too.
 * The Supabase URL comes from the same VITE_SUPABASE_URL as the web app (only the public URL, no keys).
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, webDir, 'VITE_');
  const supabaseUrl = mode === 'mock' ? 'http://localhost:5173/__mock_supabase' : (env.VITE_SUPABASE_URL ?? '');
  const pagesUrl = (env.VITE_USERSCRIPT_BASE_URL ?? 'https://madli007.github.io/watchlater-hub/').replace(/\/?$/, '/');
  const connect = supabaseUrl ? [new URL(supabaseUrl).hostname] : [];
  return {
    define: {
      __HUB_URL__: JSON.stringify(supabaseUrl),
      __SCRIPT_VERSION__: JSON.stringify(pkg.version),
    },
    build: {
      // `npm run build:hub` passes --outDir ../../apps/web/dist; Vite never empties an outDir outside the package.
      minify: false,
      sourcemap: false,
    },
    plugins: [
      monkey({
        entry: 'src/main.ts',
        userscript: {
          name: 'Watch Later Hub — skripta',
          namespace: 'https://github.com/madli007/watchlater-hub',
          version: pkg.version,
          description: 'Izvoz seznama Poznejši ogled v Watch Later Hub, počasno brisanje po odobrenem načrtu in poročilo nazaj.',
          match: ['https://www.youtube.com/playlist?list=WL*'],
          grant: ['GM_xmlhttpRequest', 'GM_getValue', 'GM_setValue'],
          connect,
          'run-at': 'document-idle',
          noframes: true,
          updateURL: `${pagesUrl}watchlater-hub.user.js`,
          downloadURL: `${pagesUrl}watchlater-hub.user.js`,
        },
        build: { fileName: 'watchlater-hub.user.js' },
      }),
    ],
  };
});
