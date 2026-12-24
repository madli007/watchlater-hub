# CLAUDE.md — Watch Later Hub

Zasebno orodje za pospravljanje YouTube Watch Later seznama. GitHub Pages (statični SPA) + Supabase.
Načrt: `docs/nacrt.md`. Napredek in nepreverjeno: `PROGRESS.md`. Prompti po fazah: `prompts/` (kjer se prompt in načrt razlikujeta, velja prompt).

## Pravila
- UI in dokumentacija v **slovenščini**, koda (imena, komentarji) v **angleščini**.
- Commiti v slovenščini na `main`. Remote `origin` = `https://github.com/madli007/watchlater-hub.git`. **Push samo, če uporabnik izrecno reče.**
- Natančno pripete verzije paketov (`npm install --save-exact`), `package-lock.json` v repu.
- **Nikoli v repo:** osebni exporti, gesla, `service_role`/`sb_secret_` ključ, povezava do baze, varnostne kopije.
- **Brez 2FA:** prijava je samo uporabniško ime + geslo (`<ime>@watchlater.invalid`). Ne preverjaj `aal2`.
- Supabase projekt `watchlater-hub` (ref `wbdblbodrsifozyosdny`, eu-central-1). Projekta `mini-games` se ne dotikaj. Brez Dockerja.
- Stara repoja `D:\Git\youtube-watchlater-hub` in `D:\Git\youtube-watchlater-toolbox` sta samo za branje.
- Testnih podatkov ne vpisuj v pravi projekt (preizkusi na projektu: v transakciji, ki se razveljavi).

## Baza — pravila za nove migracije
- Nova datoteka v `supabase/migrations/` (ime = različica, ki jo vrne `list_migrations`, če jo nameščaš prek konektorja).
- Vsaka tabela: `owner_id uuid not null default auth.uid() references auth.users on delete cascade`, ključi in tuje povezave vsebujejo `owner_id`.
- RLS vklopljen; `authenticated` dobi samo `SELECT` s politiko `owner_id = (select auth.uid())`; `anon` nič.
- Pisanje samo prek RPC: `security definer` funkcija v shemi `private` (`set search_path = ''`, najprej `private.require_user()`),
  v `public` le `security invoker` ovojnica. `revoke execute ... from public, anon`, `grant ... to authenticated`.
- Videov se fizično ne briše (sprožilec `videos_prevent_delete`).
- `supabase/tests/access.test.ts` ima katalog-preverjanja, ki padejo, če kaj od tega pozabiš; nove tabele/RPC dodaj v matriko.

## Ukazi
```
npm run dev | dev:mock | build | preview
npm test            # domena + web (Vitest)
npm run test:db     # PGlite: dostop, RPC, obnovitev
npm run lint | typecheck | check
npm run build:functions                # Edge Functions v en index.ts (pred namestitvijo)
npm run build:mock -w @wlh/userscript   # skripta za lab (http://localhost:5173/lab/youtube.html)
node scripts/scan-build.mjs apps/web/dist
node apps/web/scripts/make-icons.mjs   # ikone PWA
```
Mock način (`dev:mock`): račun `test`, geslo `pravilno-geslo-123`. Teče na PGlite v workerju (IndexedDB, isti migracije in RPC,
deljeno med zavihki). `window.__wlhMock`: `expireSession()`, `setOffline(bool)`, `setLatency(ms)`, `fakeExport(n, {seed, startIndex, exportedAt})`,
`resetData()`, `sql(q)`. Izven `--mode mock` je `mock-backend` zamenjan s `mock-backend.stub.ts` (PGlite ne sme v build).
`packages/domain/src/userscript-compat.test.ts` bere staro skripto 0.9.0 (`WLH_USERSCRIPT` za drugo pot; brez nje se preskoči).

## Struktura
```
apps/web/              Vite + React + TS (hash router, Tailwind v4, TanStack Query, cmdk, sonner, vite-plugin-pwa)
  src/lib/backend.ts   vmesnik do Supabasea (supabase-backend.ts / mock-backend.ts)
  src/auth/            AuthProvider (seja, prijava, odjava, potekla seja)
  src/lib/data.tsx     DataProvider: videi + čakalna vrsta odločitev (decision-queue.ts: optimistično, spori, brez povezave, razveljavitev)
  src/lib/api.ts       tipi in klici RPC
  src/pages/           Novo, Triage, Skupine, Tematike, Plani, Čiščenje, Uvoz, Pravila, Statistika, Kakovost, Zgodovina, Nastavitve, Prijava
  lab/youtube.html     samo dev:mock: lažni Poznejši ogled + zgrajena skripta (GM_* → mockEdge)
packages/domain/       čiste funkcije + zod (brez Reacta/Supabasea); topics.ts: pripadnost tematikam se računa tu, v bazi so le definicije
packages/userscript/   skripta za Tampermonkey (vite-plugin-monkey); selektorji v src/selectors.ts, lažni YouTube v src/testing/
supabase/functions/    Edge Functions ingest, cleanup-plan (_shared/handlers.ts; npm run build:functions → */index.ts, ni v repu)
supabase/migrations/   SQL shema, RLS, RPC
supabase/tests/        PGlite testi (harness.ts posnema auth.uid(), vloge in privzete pravice Supabasea)
backup-repo/           predloga za ZASEBEN repo z dnevnim pg_dump
.github/workflows/     deploy-pages.yml
docs/                  nacrt.md, obnovitev.md
```
