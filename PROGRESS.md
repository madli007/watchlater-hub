# PROGRESS — Watch Later Hub

## Načrt

- [x] **01 osnova** — repo, baza z RLS, prijava (brez 2FA), ogrodje UI, PWA, objava, varnostne kopije
- [x] **02 uvoz in triage** — domena, uvoz s predogledom, triage (računalnik + telefon), razveljavitev, čiščenje
- [ ] **03** — nova skripta, pošiljanje v hub, brisanje in potrditev
- [ ] **04** — pravila, serije, statistika, plani, nove funkcije

## Dnevnik

### 2026-12-05 — prompt 02

- **Domena** (`packages/domain`): export v1 (skripta 0.9.0) in v2 → ena oblika; ocena datuma objave = `exportedAt` − starost
  (SL/EN, sredina enote, nikoli `Date.now()`), neprepoznano ostane `null` z izvirnim besedilom; ključ kanala `UC…`, sicer handle;
  prstni odtis, neveljavni in podvojeni, novi/odstranjeni/vrnjeni/spremenjeni, opozorila (≥ 35 % odstranjenih, manjka glede na
  `reportedTotal`, isti uvoz, starejši od zadnjega); filtri v URL-ju, razvrščanje, načrt čiščenja, poročilo skripte, kopija (JSON).
- **Baza:** migracija `20261205185000_import_triage.sql` (nameščena na pravi projekt, glej spodaj). RPC: `begin_import`,
  `stage_import_items` (kosi po 2.000, največ 5.000), `commit_import` (ena transakcija, preverjanje izhodišča, advisory lock,
  ponovljiv), `discard_import`, `apply_decisions` (`version`, spori, ID ukaza), `undo_action` (tudi skupna dejanja, preskoči
  medtem spremenjene), `create/update/approve/mark_exported/cancel` za načrt čiščenja, `commit_reconciliation`, `restore_backup`,
  `get_videos`, `get_backup_tables`. `version` se poveča samo ob spremembi uporabnikovega stanja (uvoz ne povzroči lažnih sporov).
  Odobren načrt zamrzne sprožilec. Vse v matriki `access.test.ts`.
- **UI:** Uvoz (spust/izbira → pregled → potrditev s potrditvijo opozoril), Triage (virtualiziran seznam, dve gostoti, podrobnosti
  s predvajalnikom youtube-nocookie na klik, bližnjice `j k 1 2 3 0 p z ? /`, filtri v URL-ju, shranjeni pogledi s privzetim,
  Shift-razpon, »vse najdeno«, potrditev nad 50 za brisanje), Novo (en video naenkrat: novi / najstarejši / kanal / pogled,
  povzetek seje, položaj v `sessionStorage`), telefon (poteg desno/levo/gor, rob 24 px pusti sistemsko »nazaj«, `touch-pan-y`,
  dolg pritisk izbere, filtri v spodnjem listu), Zgodovina (razveljavitev), Čiščenje, kopija v Nastavitvah, stanje shranjevanja
  (»Vse shranjeno« / »Brez povezave — N neshranjenih« / potekla seja), okno za spore (»Obdrži s strežnika« / »Uporabi moje«).
- **Mock** teče na PGlite v Web Workerju (IndexedDB, deljeno med zavihki) z istimi migracijami → isti RPC kot pravi projekt.
  V produkcijski build ne pride (alias na `mock-backend.stub.ts`; `scan-build` zdaj zavrne tudi datoteke PGlite).
- **Skripta 0.9.0:** `userscript-compat.test.ts` naloži pravo skripto (samo branje) in preveri: naša datoteka → način
  `scoped`/`delete-explicit`, brišejo se samo videi iz načrta, obdrži/mogoče/zaščiteni so zaščiteni; poročilo skripte
  (`delete-reconciliation-report`) se pravilno prebere. Test se preskoči, če skripte ni (CI).
- Razdelitev kode: Triage, Uvoz, Čiščenje, Zgodovina se naložijo ob prvem obisku. Glavni JS 893 kB (265 kB gzip).

**Popravljeno staro obnašanje** (stari hub, `D:\Git\youtube-watchlater-hub`):
- enote so se ujemale po predponi (»1.2M« je bilo prebrano kot minute); zdaj samo cele besede;
- »12.345 ogledov« je bilo 12; brez pripone so ločila tisočice;
- starost se je računala od `Date.now()` namesto od `exportedAt` (stari uvozi so dobili napačne datume);
- videi brez naslova / nedostopni so bili zavrženi kot neveljavni in so zato izgledali »odstranjeni«; zdaj ostanejo kot nedostopni;
- sprejet je bil katerikoli `videoId`; zdaj samo 11 znakov (baza drugače zavrne cel uvoz);
- seznam brez `exportedAt` (gol array) se ne uvozi več — brez datuma ni ocene objave ne vrstnega reda uvozov.

**Meritve** (izmišljeni podatki, ta računalnik):

| | 5.000 | 20.000 |
|---|---|---|
| PGlite (Node), `commit_import` prvi / drugi (razlike) | — | 1,17 s / 1,75 s |
| Brskalnik (mock, PGlite v workerju): pregled | 0,5 s | 1,0 s (9,7 MB) |
| Brskalnik: potrditev uvoza | 1,8–1,9 s | 4,3–4,5 s |
| Filtriranje (iskanje, brez predpomnilnika v testu / v brskalniku) | < 100 ms (test) / 0,1–0,5 ms | 0,7–2,7 ms |
| Obnovitev kopije v prazen račun | 0,5 s (5.300) | — |

Prvi prikaz Triage po kliku ~0,85–1 s in drsenje (p50 32 ms, p95 46 ms, 2 sličici > 50 ms pri 48.000 px) sta bila izmerjena,
ko je bil panel brskalnika skrit (`requestAnimationFrame` dušen) — samo okvirno.

**Preverjeno v brskalniku (mock):** celoten krog uvoz 5k → triage s tipkovnico → razveljavitev → skupno »izbriši« 996 s potrditvijo
→ zaščita → drugi uvoz (300 novih / 300 odstranjenih / 4.700 nespremenjenih, odločitve ohranjene) → Novo (seja, razveljavitev vrne
na isti video) → osnutek (2 izločena) → odobritev → datoteka za skripto (1.012 delete + 773 keep) → opozorilo o spremembi po odobritvi
→ poročilo skripte (1.000 potrjenih, 12 še prisotnih, 1 manjkajoč zaščiten) → potrditev. Dva zavihka s sporom (okno, »Uporabi moje«
zmaga z novo `version`). Brez povezave: »Brez povezave — 2 neshranjenih«, opozorilo ob zapiranju, po povezavi shranjeno.
Potekla seja med neshranjenimi spremembami → prijava pokaže »Neshranjene spremembe (1) se shranijo po prijavi« → po prijavi shranjeno.
Kopija: prenos, zamenjava (zaklenjena do prenosa + potrditve) in prazen račun → enak `md5` stanja. 375×812 in 1280×800,
svetla in temna tema, tipkovnica (fokusna obroba), sintetičen poteg (desno = obdrži, z roba se ne sproži). Konzola: samo 404
sličic za izmišljene ID-je (pri pravih videih jih ni, pri izbrisanih se slika skrije).

**Namestitev na pravi projekt** (konektor): migracija nameščena kot `20261205185000_import_triage` (datoteka preimenovana).
Pred namestitvijo je bila baza prazna (0 videov). Preverjeno: anon nima `execute` na nobeni funkciji v `public` ali `private`,
vse `security definer` imajo prazen `search_path`. Dimni preizkus v transakciji, ki se razveljavi (izmišljen uporabnik):
uvoz (nevidno pred potrditvijo, ponovljena potrditev = `replayed`), odločitev, spor zaradi `version`, razveljavitev, drugi uvoz
(zastarelo izhodišče zavrnjeno; odstranjen video ohrani odločitev in opombo), oznaka z NBSP se normalizira, anon zavrnjen.
Po preizkusu: 1 uporabnik, 0 vrstic. Advisors: performance samo »unused index« (prazna baza); security »Leaked password protection
disabled« (nastavitev Auth, ni povezana z migracijo). Regex za oznake zdaj uporablja `\u00a0\u202f` namesto dobesednega NBSP.

**Popravljeno med preverjanjem:** potekla seja je ob preusmeritvi na prijavo izgubila neshranjene odločitve (čakalna vrsta zdaj
preživi prijavo); generator izmišljenih podatkov je pri zamiku dal vsem videom nove podatke (lažno »spremenjeni«); na telefonu so
bili naslovi odrezani na ~10 znakov; stranska plošča pri 1.280 px je vzela pol širine (zdaj šele od 1.100 px, sicer list);
razveljavitev v Novo ni vrnila na video; »1 sporov«/»1 videov« (slovenska dvojina/množina); PGlite je prišel v produkcijski build.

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
- Velikost JS: glavni del 893 kB (265 kB gzip), strani Triage/Uvoz/Čiščenje/Zgodovina ločeno. Sprejemljivo za zasebno aplikacijo.
- Uvoz 20k proti pravemu Supabaseu (velikost zahteve: kos 2.000 ≈ 1 MB; `statement_timeout` 8 s za `commit_import` in
  `restore_backup`) ni izmerjen — preizkusi s prvim pravim uvozom.
- Dotik na pravem telefonu (poteg, dolg pritisk, sistemska kretnja »nazaj«, vrnitev iz aplikacije YouTube) — preverjeno samo s
  sintetičnimi dogodki in emulacijo 375×812.
- Pravi export in pravo poročilo skripte (testi in brskalnik uporabljajo izmišljene podatke; skladnost s skripto 0.9.0 preverja test s pravo kodo skripte).
- Dve pravi napravi hkrati (spor je preverjen z dvema zavihkoma nad istim PGlite).
