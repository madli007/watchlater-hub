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
node scripts/scan-build.mjs apps/web/dist
node apps/web/scripts/make-icons.mjs   # ikone PWA
```
Mock način (`dev:mock`): račun `test`, geslo `pravilno-geslo-123`; `window.__wlhMock.expireSession()` simulira potek seje.

## Struktura
```
apps/web/              Vite + React + TS (hash router, Tailwind v4, TanStack Query, cmdk, sonner, vite-plugin-pwa)
  src/lib/backend.ts   vmesnik do Supabasea (supabase-backend.ts / mock-backend.ts)
  src/auth/            AuthProvider (seja, prijava, odjava, potekla seja)
  src/pages/           Novo, Triage, Čiščenje, Uvoz, Nastavitve, Prijava
packages/domain/       čiste funkcije + zod (brez Reacta/Supabasea)
supabase/migrations/   SQL shema, RLS, RPC
supabase/tests/        PGlite testi (harness.ts posnema auth.uid(), vloge in privzete pravice Supabasea)
backup-repo/           predloga za ZASEBEN repo z dnevnim pg_dump
.github/workflows/     deploy-pages.yml
docs/                  nacrt.md, obnovitev.md
```
