# PROGRESS — Watch Later Hub

## Načrt

- [x] **01 osnova** — repo, baza z RLS, prijava (brez 2FA), ogrodje UI, PWA, objava, varnostne kopije
- [ ] **02 uvoz in triage** — domena, uvoz s predogledom, triage (računalnik + telefon), razveljavitev, čiščenje
- [ ] **03** — nova skripta, pošiljanje v hub, brisanje in potrditev
- [ ] **04** — pravila, serije, statistika, plani, nove funkcije

## Dnevnik

### 2026-12-05 — prompt 01

- **Odločitev uporabnika: brez 2FA/TOTP.** Prijava je uporabniško ime + geslo. Politike ne preverjajo `aal2`.
  Načrt (`docs/nacrt.md`) in prompti so posodobljeni.
- Repo: npm workspaces (`apps/web`, `packages/domain`), remote `origin` = `github.com/madli007/watchlater-hub` (brez pusha).
- Supabase projekt **`watchlater-hub`** (ref `wbdblbodrsifozyosdny`, eu-central-1, 0 $/mesec) ustvarjen prek konektorja.
  Migracija `20261205172028_init.sql` nameščena. Advisors: security brez opozoril; performance samo
  »unused index« (prazna baza, pričakovano).
- Shema: `videos`, `imports`, `import_items`, `import_changes`, `saved_views`, `action_log`, `cleanup_runs`, `reconciliations`.
  Ključ `videos` = `(owner_id, video_id)`, vse tuje povezave vsebujejo `owner_id`. `version` se poveča ob vsakem update.
  Brisanje videov blokira sprožilec. Edini RPC zaenkrat: `get_overview` (povzetek za prazna stanja).
- Testi dostopa (`npm run test:db`, PGlite): anon / tujec / lastnik × 8 tabel × select/insert/update/delete + RPC,
  katalog-preverjanja (RLS povsod, anon brez pravic, `security definer` samo v `private` s praznim `search_path`).
  `sabotage.test.ts` dokaže, da odstranjena politika / dodan grant / izklopljen RLS pušča podatke.
- **Ista matrika na pravem projektu** (konektor, lažni JWT claimi, en blok, ki se na koncu razveljavi): enaki rezultati;
  po preizkusu 0 uporabnikov in 0 vrstic.
- Obnovitev: `restore.test.ts` — `pg_dump` (PGlite, isti parametri kot `backup-repo`) → prazna baza → nov ID uporabnika
  → enako število vrstic, tuji ključi držijo, RLS deluje. `scripts/prune.sh` preizkušen na 40 dnevnih/14 mesečnih mapah.
- UI: Vite 8 + React 19 + Tailwind 4, hash router, TanStack Query, cmdk (Ctrl+K), sonner, vite-plugin-pwa (prompt za
  posodobitev, brez predpomnjenja Supabasea), CSP v `<meta>` (samo v buildu). Svetla/temna tema po sistemu + ročni preklop.
- Brskalnik (mock): napačno geslo, pravilno geslo, osvežitev, Ctrl+K, potekla seja → prijava → vrnitev na isto stran,
  »Odjavi povsod«, svetla tema, 375×812 (gumbi ≥ 44 px, brez vodoravnega drsenja) in namizje, fokusna obroba.
  Popravljeno med preverjanjem: `.pt-safe` je povozil `pt-10` (odrezan naslov), na Windows je pisalo ⌘K.
- Build pod `/preizkus/`: navigacija, service worker (scope `/preizkus/`), relativen manifest, CSP; prijava proti
  pravemu Supabaseu z neobstoječim računom vrne »Napačno uporabniško ime ali geslo« (povezava skozi CSP deluje).
- `scripts/scan-build.mjs` preišče build (secret ključi, JWT z vlogo ≠ anon, povezave do baze, mock, source mape);
  preizkušeno tudi z namerno podtaknjeno skrivnostjo.

### 2026-12-05 — nastavitev projekta

- `/auth/v1/settings`: registracije izklopljene, potrditev e-pošte izklopljena, anonimna prijava in drugi ponudniki izklopljeni.
- Račun ustvarjen v dashboardu z `@watchlater.invalid` — **Supabase domeno `.invalid` sprejme**, račun je potrjen.
- **Prava prijava (uporabnik):** prijava, osvežitev in odjava delujejo; `last_sign_in_at` zapisan, po odjavi 0 aktivnih sej v `auth.sessions`, konzola brez novih napak.
- Push na GitHub; vklopljen Pages (vir: Actions), nastavljeni *Variables*. `deploy-pages.yml` uspešen (lint, typecheck,
  testi, test:db, build, preiskava, objava). https://madli007.github.io/watchlater-hub/ odpre prijavo, CSP vsebuje projekt,
  service worker pod `/watchlater-hub/`, konzola brez napak. Opozorilo Actions: `configure-pages@v5`/`deploy-pages@v4` še na Node 20.
- Supabase *Site URL* nastavljen (uporabnik). Zaseben repo `madli007/watchlater-hub-backups` iz predloge `backup-repo/`;
  Variables nastavljeni, secret `SUPABASE_DB_URL` (session pooler) dodal uporabnik. Ročni zagon uspešen v 1 min:
  keep-alive 200, pg_dump 17.12, `backups/daily/2026-12-05/` (schema z 8 tabelami, data, counts), commit v repo.

## Ni bilo preverjeno

- Minimalna dolžina gesla (16) — ni vidna v javnih nastavitvah, preveri v dashboardu.
- Obnovitev iz prave kopije v novo bazo (postopek je preizkušen le na PGlite; prava kopija je zaenkrat prazna).
- Namestitev PWA na pravem telefonu in obvestilo »Na voljo je nova različica« (potrebuje dve objavi).
- Velikost JS: 784 kB (233 kB gzip). Sprejemljivo za zasebno aplikacijo; razdelitev kode v promptu 02, če bo treba.
