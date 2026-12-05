# Prompt 01: Watch Later Hub — osnova

> **Stanje:** ✅ izvedeno 5. 12. 2026 (glej PROGRESS.md)

Delovna mapa: `D:\Git\Brainstorm\watchlater-hub`. Najprej preberi `D:\Git\Brainstorm\youtube-watchlater-hub-rewrite.md`
(poglavja 2–5) in ga prekopiraj v `docs/nacrt.md`. Kjer se razlikujeta, velja ta prompt.

**Cilj:** zaklenjena aplikacija s prijavo, varno bazo, navigacijo in objavo. Uvoza in triagea še ni (prompt 02).

## Pravila
- Delaj do konca. Če manjka dostop (Supabase, GitHub), naredi vse, kar gre brez njega, in na koncu naštej natančne korake za uporabnika.
- **Ločen Supabase projekt.** Projekta `mini-games` se ne dotikaj. **Brez Dockerja.** Na začetku prek Supabase konektorja preveri ceno in **enkrat vprašaj** za ustvaritev projekta `watchlater-hub` (regija EU); ob potrditvi ga ustvari, poženi migracije in preveri advisors. Brez potrditve, konektorja ali prostega mesta nadaljuj z migracijami in testi na PGlite (Postgres v npm). Registracije izklopi, račun in geslo ustvari **uporabnik sam**.
- Stara repoja `D:\Git\youtube-watchlater-hub` in `D:\Git\youtube-watchlater-toolbox` sta **samo za branje**.
- Osebnih podatkov, exportov, gesel, `service_role` ključa in povezave do baze nikoli v repo. `.gitignore` povzemi po toolboxu.
- UI in dokumentacija v slovenščini, koda v angleščini. Natančno pripete verzije paketov, `package-lock.json` v repu.
- Commiti v slovenščini na `main`. Remote `origin`: `https://github.com/madli007/watchlater-hub.git`. **Push samo, če uporabnik izrecno reče.**
- **Brez 2FA/TOTP** (odločitev uporabnika 5. 12. 2026): prijava je samo uporabniško ime + geslo. Nikjer ne preverjaj `aal2`.

## 1. Repo
- `git init -b main` (nadrejena mapa ni git repo), npm workspaces:
  `apps/web` (Vite + React + TypeScript strict), `packages/domain` (čiste funkcije + zod), `supabase/`, `.github/workflows/`.
  `packages/userscript` pride v promptu 03.
- `CLAUDE.md` (pravila zgoraj, ukazi, struktura), `README.md`, `PROGRESS.md` (načrt s kljukicami, dnevnik, »Ni bilo preverjeno«).
- Repo je `watchlater-hub`, a vseeno brez vezave na ime: Vite `base: './'`, hash router, nikjer zapisane absolutne poti. Enako za manifest PWA.
- Skripte: `dev`, `build`, `test` (Vitest), `test:db`, `lint`, `typecheck`.
- `.env.example` z `VITE_SUPABASE_URL` in `VITE_SUPABASE_PUBLISHABLE_KEY`. Brez njiju aplikacija pokaže razumljivo napako.

## 2. Baza (`supabase/migrations`)
Tabele po poglavju 4 načrta, a samo tiste za prompta 01 in 02: `videos`, `imports`, `import_items`, `import_changes`,
`saved_views`, `action_log`, `cleanup_runs`, `reconciliations`. Ostale dodata kasnejša prompta z novimi migracijami.

Popravki načrta:
- Ključ `videos` je `(owner_id, video_id)`. Vse tuje povezave vsebujejo `owner_id`.
- `videos` dobi še `position`, `published_text`, `views_text`, `badges`, `archived_at`, `version int` (zaščita pred prepisom z druge naprave).
- `decision`: `undecided | keep | maybe | delete`. `keep` in `maybe` sta zaščitena pred uvozom in brisanjem; `protected` je dodatna ročna zaščita.

Dostop:
- RLS na **vseh** tabelah, za `anon` nobene pravice.
- `authenticated` dobi samo `SELECT`, politika zahteva `owner_id = auth.uid()`. Izjema: `saved_views` (neposredno pisanje, ista politika).
- Vse ostalo pisanje samo prek RPC. Funkcije z `security definer` so v shemi `private`, s `set search_path = ''`, in **vsaka sama preveri `auth.uid()`**; v `public` so le `security invoker` ovojnice. `EXECUTE` odvzemi `public` in `anon`.
- Fizičnega brisanja videov ni.
- Zaženi Supabase advisors (security, performance), če je projekt na voljo.

## 3. Prijava
- Brez registracije v UI in v nastavitvah projekta (`enable_signup = false`). Račun ustvari uporabnik v dashboardu.
- Uporabniško ime se v UI preslika v fiktiven e-naslov `<ime>@watchlater.invalid`. Preveri, da ga Supabase sprejme; če ga ne, izberi drugo rezervirano domeno in to zapiši.
- Potek: uporabniško ime + geslo → aplikacija. Brez seje se ne naloži noben podatek. **Brez 2FA.**
- Ker drugega faktorja ni: v README priporoči dolgo naključno geslo (upravljalnik gesel) in višjo minimalno dolžino gesla v nastavitvah Auth. Ponastavitev gesla opiši prek dashboarda.
- Odjava in »Odjavi povsod«. Potekla seja vrne na prijavo in ohrani naslov strani.

## 4. Ogrodje UI
- Tailwind, shadcn/ui, lucide, TanStack Query; svetla in temna tema po sistemu, en akcent, dosledne barve keep/maybe/delete.
- Namizje: stranska vrstica (Novo, Triage, Čiščenje, Uvoz, Nastavitve). Telefon (375 px): spodnja navigacija, gumbi vsaj 44 px, upoštevan `safe-area`.
- Samo pogledi, ki delujejo ali imajo smiselno prazno stanje. Ctrl+K za premik med pogledi.
- PWA: manifest, ikone, service worker **samo za statične datoteke**; odgovorov Supabasea ne predpomni. Obvestilo »Na voljo je nova različica«.
- CSP prek `<meta>`: povezave le na svoj izvor in Supabase, slike še na `i.ytimg.com`, okvirji na `www.youtube-nocookie.com`.
- Dostopnost: tipkovnica, vidna fokusna obroba, `prefers-reduced-motion`.

## 5. Objava in varnostne kopije
- `deploy-pages.yml`: lint, typecheck, testi, build, objava na GitHub Pages; vrednosti iz GitHub *Variables*.
- **Varnostna kopija ne sme biti artefakt javnega repa** (drugi ga lahko prenesejo). Pripravi `backup-repo/` kot predlogo za **ločen zaseben repo**: dnevni workflow z `pg_dump`, povezava v *Secrets*, čiščenje starih kopij (30 dnevnih, 12 mesečnih). Isti zagon je keep-alive.
- Napiši in **preizkusi** `docs/obnovitev.md` na izmišljenih podatkih (PGlite ali začasna shema): kopija → prazna baza → enako število vrstic.

## 6. Preverjanje
- **Testi dostopa** (`test:db`: PGlite z nadomestkom `auth.uid()`/`auth.jwt()`; na pravem projektu še prek konektorja z lažnimi JWT claimi, vsak preizkus v transakciji z `rollback`): anon, tuj uporabnik, lastnik × vse tabele × select/insert/update/delete ter vse RPC. Podatke vidi le lastnik; testi morajo pasti, če politiko odstraniš (preveri).
- Enotni testi, lint, typecheck, build. Česar ni bilo mogoče pognati, napiši kot nepreverjeno.
- Brskalnik: prijava z nadomestnim (mock) Supabase odjemalcem: pravilno geslo, napačno geslo, osvežitev, odjava; 375×812 in namizje; konzola brez napak. Pravo prijavo preizkusi uporabnik; daj mu kratek seznam korakov.
- Build odpri pod poljubno podmapo (npr. `/preizkus/`) in preveri navigacijo ter PWA.
- Preišči build: v njem ni `service_role` ali drugih skrivnosti.

## Zaključek
Posodobi `PROGRESS.md`, `README.md`, stanje tu in v `prompts/README.md`; commit. Ustavi strežnike, zapri zavihke.
V odgovoru: kaj dela, kaj ni preverjeno, in **oštevilčen seznam za uporabnika** (Supabase projekt, izklop registracij, račun, GitHub Pages, Variables, zaseben repo za kopije).
