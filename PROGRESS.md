# PROGRESS — Watch Later Hub

## Načrt

- [x] **01 osnova** — repo, baza z RLS, prijava (brez 2FA), ogrodje UI, PWA, objava, varnostne kopije
- [x] **02 uvoz in triage** — domena, uvoz s predogledom, triage (računalnik + telefon), razveljavitev, čiščenje
- [x] **03 skripta in sinhronizacija** — nova skripta, žetoni, pošiljanje v hub, brisanje in poročilo
- [x] **04 pravila, serije, statistika, plani** — pravila, skupine, plani, statistika, kakovost; migracija nameščena
- [x] **05 tematike** — tematike po izrazih, kanalih, serijah in ročno; filter, pravila, statistika; migracija nameščena

## Dnevnik

### 2026-12-24 — prompt 05: tematike

- **Baza:** `20261224210738_topics.sql` (`topics`, `topic_overrides`; RPC `get_topics`, `save_topic`, `delete_topic`,
  `set_topic_overrides`). V bazi so samo definicije in ročni popravki, pripadnost računa odjemalec. Tematike, ki jo uporablja pravilo,
  ni mogoče izbrisati. Revizija pravil vključuje tematike samo, če jih katero pravilo uporablja: sprememba med pregledom in potrditvijo
  uvoza potrditev zavrne. Kopija vsebuje tematike, starejše kopije se še obnovijo. Nameščena na pravi projekt 2026-12-24; v razveljavljeni
  transakciji preverjeni RPC, revizija, zavrnjeno brisanje uporabljene tematike in zavrnjen neposreden zapis. Funkcije se ujemajo z
  repom, videi so nespremenjeni, varnostni svetovalec brez opozoril o novih objektih.
- **Domena:** `topics` (cele besede in fraze, `*`, izločitve; razlogi; ročno ima prednost; vgrajeni predlogi in predlogi iz podatkov),
  `config.topics` v pravilih, tematike ob uvozu na stanju po uvozu, filter `topic`, kategorija kakovosti `orphan_topics`.
- **Spletna aplikacija:** stran Tematike, gumb »Tematika« v Triage (filter in množični popravek), Ctrl+K, podrobnosti videa, Skupine
  (»Dodaj serijo v tematiko«), Novo (vir), Pravila, Statistika, Kakovost.
- **Popravljena starejša napaka:** razveljavitev dejanja, ki ni iz vrste odločitev (Zgodovina, pravila, Ctrl+K), je seznam videov
  prenesla enkrat **za vsak video** (571 videov = 571 prenosov) in aplikacijo za nekaj minut zasedla. Zdaj enkrat
  (`decision-queue.test.ts`). To je verjetno tudi vzrok za opombo pri promptu 04, da se je `__wlhMock.sql()` ustavil.
- Popravljeno tudi: zadetki v Ctrl+K so med tipkanjem izginjali (cmdk si zapomni prve ključne besede).
- **Meritve (20 tematik × 30 izrazov, Node):** 5k ≈ 85 ms, 20k ≈ 265–280 ms (cilj < 300). Brskalnik (dev, 2 tematiki, 5k → 20k):
  račun ≈ 0,55 s, celoten pregled uvoza 3,1–3,7 s, ker mock vseh pet klicev v bazo izvede zaporedno (≈ 2,5 s). Cilj < 2 s v mocku
  torej **ni dosežen**, na pravem Supabaseu ni izmerjen.
- **Brskalnik (mock, 5.000 in 20.000 izmišljenih videov):** predlog → filter → množično dejanje → razveljavitev; izločitev in vrnitev
  videa; množično dodajanje; neznana tematika v povezavi; pravilo s tematiko (uporaba, razveljavitev, uvoz s 1.333 izidi); tematika
  spremenjena med pregledom in potrditvijo (nič zapisano); brisanje uporabljene; 375×812 brez vodoravnega drsenja; obe temi.
- **Testi:** domena + web + skripta 271, PGlite 308; lint, typecheck, build in pregled builda brez napak.

### 2026-12-24 — starost videov (skripta 1.0.2)

- Vzrok za 2.914 videov brez datuma: slovenski YouTube v seznamu krajša starost (»pred 3 ted.«, »pred 5 mes.«, »pred 2 l.«) in
  izpiše oglede brez besede (»19 tis.«). Skripta 1.0.0 starosti ni prepoznala in je namesto nje poslala oglede.
- Popravljeno v domeni (`parseRelativeAge`, `isBareCount`) in skripti; opozorilo `script_age`, če starost manjka pri več kot 5 % videov.
- Prave starosti v bazi ni (poslani so bili samo ogledi), zato je po objavi potreben **nov izvoz s skripto 1.0.2**.
  Edge Function `ingest` ne potrebuje nove namestitve: shrani surovo besedilo, starost izračuna hub ob pregledu uvoza.

### 2026-12-06 — prompt 04 v brskalniku (mock)

- Preverjeno v `dev:mock` s 3000 + 300 izmišljenimi videi: pravilo s sprotnim predogledom (616 zadetkov) → »Uporabi na obstoječih«
  → razveljavitev (vse nazaj na neodločeno, brez vira in oznak pravil); uvoz z izidom pravil (72 novih → izbriši v isti transakciji);
  pravilo spremenjeno po pregledu → potrditev zavrnjena, uvoz ostane v čakanju, naslednja potrditev z osveženim pregledom uspe;
  skupina → »Obdrži najzgodnejšega« (obdrži + izbriši, oba ročno); statistika → klik v celico odpre Triage z ujemajočim filtrom
  (7 = 7); plan iz Triage, »Kaj gledam danes« v proračunu, povezave `watch_videos`; Ctrl+K kanal → »Vse od kanala …«; Kakovost;
  375×812 in namizje, svetla in temna tema. Konzola: samo pričakovani `rules_changed` in 404 sličic izmišljenih ID-jev.
- Popravljeno: ime serije ohrani šumnike in velike črke iz naslova (»Čaj«, ne »Caj«; »LOST«); »3 skupine« namesto »3 skupin«
  (`countOf` v domeni); na telefonu se gumbi na karticah pravil in skupin prelomijo pod besedilo, namesto da ga stisnejo.
- Pregled uvoza 3300 v brskalniku 587 ms (Node 5k: 5 ms za diff; v brskalniku je večina časa branje in razčlenitev datoteke).
- Opomba za mock: razhroščevalni `__wlhMock.sql()` se je v skritem zavihku enkrat ustavil; po osvežitvi strani je deloval.

### 2026-12-06 — prompt 04 (koda in testi)

- **Baza:** migracija `20261206023500_rules_groups_plans.sql` (nameščena na pravi projekt 2026-12-06; preverjeno v razveljavljeni transakciji: pravilo, revizija, ročna odločitev ostane, varnostni svetovalec brez novih opozoril). `videos.decision_source`
  (`null` / `manual` / `rule:<uuid>`); obstoječe odločitve dobijo `manual` brez spremembe `version` in `updated_at`
  (sprožilec je med zapolnitvijo izklopljen), zato jih pravila nikoli ne povozijo. `apply_decisions` nastavi `manual`, `undo_action`
  vrne tudi `decision_source` in `rule_tags`. Nove tabele `rules`, `group_overrides`, `watch_plans`, `watch_plan_items` (owner_id, RLS,
  samo SELECT). RPC: `get_rules` (z revizijo = md5 id@updated_at), `save_rule`, `delete_rule`, `apply_rule_changes`,
  `save/delete_group_override`, `save/delete_watch_plan`, `get_watch_plans`, `get_activity` (ročne odločitve po dnevih, brez
  razveljavljenih in brez pravil). `commit_import(p_import_id, p_baseline_import_id, p_rules)`: izid pravil iz pregleda se zapiše
  **v isti transakciji**; če so se pravila po pregledu spremenila (`rules_changed`) ali izida ni, ko so aktivna pravila, se nič ne
  zapiše in uvoz ostane v čakanju. Strežnik še enkrat preveri, da pravilo ne odloči zaščitenega ali ročno odločenega videa.
  Pravila ob uvozu so eno dejanje v Zgodovini (razveljavitev odstrani tudi `rule_tags`). Varnostna kopija vsebuje nove tabele;
  starejše kopije se obnovijo (odločeni videi dobijo `manual`).
- **Domena:** `rules`, `import-rules`, `grouping` (S01E02, 2x12, sezona/epizoda, »3. del«, del/poglavje, #N; podvojeni na kanalu,
  ponovno naloženi na več kanalih; popravki združi/loči/izloči/vzdevek), `score` (ocena čiščenja z razlogi), `stats`, `plans`,
  `quality`. Filtri: ogledani (prag 90 %, nastavljiv v Nastavitvah, velja za napravo), ocena, mesec dodajanja, skupina; iskanje tudi
  po oznakah pravil.
- **Spletna aplikacija:** nove strani se naložijo ob obisku. *Pravila* (urejevalnik s sprotnim predogledom, spori, »Uporabi na
  obstoječih« s predogledom in razveljavitvijo). *Skupine* (velikost, trajanje, odločitve; podrobnosti = Triage s filtrom skupine;
  »Obdrži enega« po najzgodnejšem/najnovejšem/najbolj gledanem s predogledom, zaščiteni in ročno odločeni izvzeti; vzdevek, razpusti,
  seznam popravkov). *Plani* (proračun, vrstni red, ogledano/preskočeno, povezave `watch_videos` po 50, »Odpri naslednji«, Markdown,
  »Kaj gledam danes«). *Statistika* (KPI, največji kanali, delež odločenih; na računalniku še matrika kanal × starost, tok po tednih,
  hitrost dodajanja, kohorte; klik odpre Triage s filtrom; grafi imajo skrito tabelo za bralnike zaslona). *Kakovost* (kategorije,
  osiroteli popravki). Triage: stolpec in razvrstitev po oceni, čipa »Verjetno za brisanje« in »Ogledani« (skrit brez podatkov o
  ogledu), »V plan«, »Združi / Loči / Izloči iz skupine«; podrobnosti videa pokažejo pravila (predlogi), kdo je odločil in razloge
  ocene (ocena nikoli sama ne odloči). Novo: viri skupina, pravilo, oznaka, plan. Uvoz: izid pravil v pregledu, ob spremenjenih
  pravilih osvežen pregled. Ctrl+K: videi, kanali, shranjeni pogledi, »Vse od kanala X → mogoče/izbriši« s predogledom in razveljavitvijo.
- **Spremembe glede na stari hub:** ključne besede se ujemajo kot cele besede ali fraze (`react*` = začetek besede), ne kot podniz
  (»art« je ujel »party«); »najzgodnejši/najnovejši« brez številk epizod uporabi datum objave (stari hub ni vrnil ničesar); ponovno
  naloženi videi na več kanalih morajo imeti tudi enako dolžino (±3 s), da reakcije na isti napovednik niso ena skupina.
- **Meritve (Vitest, Node):** 5k: pregled uvoza 5 ms, pravila 26 ms, skupine 68 ms, statistika 13 ms, ocene 51 ms; 20k: 12 / 98 /
  160 / 25 / 132 ms (cilj za pregled 20k v brskalniku < 2 s). Skupine se izračunajo enkrat in ostanejo v predpomnilniku, dokler se ne
  spremenijo naslovi ali prisotnost; ocene se preračunajo 0,7 s po zadnji odločitvi.
- **Velikost:** glavni JS 943 kB (280 kB gzip; prej 893/265 — logika pravil in skupin je potrebna v Novo in Ctrl+K); ločeno Pravila
  15,9 kB, Plani 12,0, Statistika 10,4, Skupine 8,0, Kakovost 5,6, »Obdrži enega« 2,5 kB.
- **Testi:** domena + web 217 (po preverjanju v brskalniku 219), PGlite 274 (nov `supabase/tests/rules.test.ts`: zapolnitev, pravila ob uvozu v isti transakciji, ročna
  odločitev ostane, spremenjena pravila, ponovitev, razveljavitev, plani, popravki, aktivnost, kopija; dostop v `access.test.ts`).
  Lint, typecheck, build in pregled builda brez napak.

### 2026-12-05 — popravek filtra kanala

- Kanal je samostojen gumb ob iskanju (Triage), ne več v »Filtri«: ikona, iskalni seznam kanalov s črkovnim avatarjem in
  številom videov, izbrani kanal v gumbu z »×«. Iskanje se na računalniku samo fokusira, na telefonu ne (tipkovnica).
  Preverjeno v brskalniku (mock), namizje in 375 px. Osnutek prompta 05 (tematike: Marvel, Gospodar prstanov …).

### 2026-12-05 — prompt 03

- **Baza:** migracija `20261205200806_userscript_sync.sql` (nameščena na pravi projekt, glej spodaj).
  `ingest_tokens` (samo SHA-256 in predpona; žeton `wlh_` + 64 hex iz dveh `gen_random_uuid` se pokaže enkrat),
  `create_ingest_token` / `revoke_ingest_token` / `get_ingest_tokens`, obsega `ingest` in `cleanup`, največ 10 aktivnih,
  120 zahtev/min na žeton, `last_used_at`. `ingest_items` hrani surov v2 izvoz, dokler ga hub ne pregleda; ob potrditvi ali
  zavrnitvi ga sprožilec izbriše. `private.ingest_*` (begin/stage/finish/get_plan/submit_report) izvaja **samo `service_role`**;
  `authenticated` in `anon` nimata dostopa. Hub: `get_ingest_payload` → isti `parseExport`/`buildImportPreview` kot pri datoteki
  → `adopt_script_import` → `stage_import_items` → `commit_import`. Načrt za skripto vsebuje samo videe, ki so še prisotni,
  še »izbriši« in niso zaščiteni (ostali so »umaknjeni«); poročilo skripte čaka na `commit_reconciliation` (ali `discard_script_report`),
  naslednji dan (dnevna meja) lahko pride novo poročilo za isti načrt. `get_overview`: `script_import`, `script_reports`, `active_tokens`.
  Opuščen nalaganje datoteke ne pobriše več pripravljenega uvoza iz skripte. Vse nove tabele in RPC v matriki `access.test.ts`
  (+ `service_role` sme izvajati natanko 5 funkcij `private.ingest_*`, odjemalec ne vidi `token_hash`).
- **Edge Functions** `ingest` (begin/chunk/finish) in `cleanup-plan` (GET načrt, POST poročilo): koda v
  `supabase/functions/_shared/handlers.ts`, `verify_jwt = false`, žeton v glavi `x-wlh-token`, zod za telo, največ 6 MB,
  brez CORS glav (skripta kliče z GM_xmlhttpRequest), napake brez notranjih podrobnosti (28000 → 401, 42501 → 403, WLH29 → 429).
  `npm run build:functions` jih zapakira v en `index.ts` na funkcijo (koda iz `packages/domain` je vključena, zod ostane uvoz `npm:zod@<točna verzija iz packages/domain>`; v `.gitignore`).
  `functions.test.ts`: 17 testov na PGlite (žetoni, obsegi, rate limit, celoten izvoz → pregled → potrditev, ponovitve,
  izolacija tujcev, načrt, poročilo, zavrnitve).
- **Skripta** `packages/userscript` (TypeScript, vite-plugin-monkey 8.1.1, ime »Watch Later Hub — skripta«, drug namespace kot
  0.9.0): moduli extract/load/export/execute/reconcile/hub/ui; vsi selektorji v `selectors.ts`, preverjanje ob zagonu (prvih 10
  vrstic mora imeti naslov, kanal, trajanje). `@connect` samo na projekt Supabase, `@updateURL` na GitHub Pages; build gre v
  `apps/web/dist`, `scan-build` preveri tudi `.user.js` (brez žetona, brez mock URL-ja, `@connect` samo `*.supabase.co`).
  Service worker ne prestreže `.user.js` (`navigateFallbackDenylist`), sicer bi klik »Namesti« odprl aplikacijo.
  Format v2 dobi `durationKind` (LIVE/PREMIERE/SHORTS/UPCOMING → značka, trajanje prazno).
- **Hub UI:** Nastavitve → Skripta (namestitev, žeton enkrat s kopiranjem, seznam s predpono in zadnjo uporabo, preklic s potrditvijo,
  3 koraki); Uvoz in Novo »Nov uvoz iz skripte čaka na pregled« (Preglej / Zavrzi), pika v stranski vrstici pri Uvoz in Čiščenje;
  Čiščenje: »odobren · čaka na skripto« → »Skripta je načrt prevzela …« → poročilo skripte s predogledom (Potrdi / Zavrzi);
  datoteka 0.9.0 in poročilo iz datoteke sta pod »Rezerva«. Prazno stanje: 1. namesti skripto → 2. pošlji export → 3. triage.
- **Testi skripte** (`packages/userscript/test`, jsdom, 37): izmišljena fixtura sl/en (navaden video, `UC…` in `@handle`, napredek,
  V ŽIVO/SHORTS/UPCOMING, nedostopen, značka, »4.821 videoposnetkov«, »Skritih je 12 …«, novejša »view model« glava); lažni YouTube
  (`src/testing/fake-youtube.ts`) z nadaljevanjem, menijem sl/en in napakami: napačen ID ob odprtem meniju → preskok, CAPTCHA in
  »nenavaden promet« → ustavitev, meni se ne odpre → ustavitev, en ponovni poskus, dnevna meja → ustavitev in nadaljevanje naslednji
  dan, dolg premor, pavza, cilj ni na seznamu → nikoli »izbrisan«; hubov parser sprejme izvoz in poročilo; odjemalec huba (kosi,
  ponovitve ob 5xx/omrežju/429, 401 brez ponovitve).
- **Preverjeno v brskalniku (mock):** nov laboratorij `apps/web/lab/youtube.html` (samo dev mock, ni v buildu) z zgrajeno skripto in
  GM_* nadomestki → ustvarjen žeton → vpis v skripto → nalaganje 60 videov (3 strani) → »Pošlji v hub« → pasica na Novo in pika
  pri Uvoz → pregled (60 novih, skripta 1.0.0) → potrditev (`source = userscript`, surov izvoz izbrisan, značka LIVE) → triage
  (4 × izbriši) → osnutek → odobritev (»čaka na skripto«) → po odobritvi 1 video na »obdrži« → skripta dobi 3 + 1 zaščiten + 1
  umaknjen → kopija seznama, `DELETE 3`, brisanje prek menija ⋮ → zaščiten ostane → poročilo (3/3) → poslano → hub: predogled
  in potrditev (3 označeni kot odstranjeni, video 4 prisoten z »obdrži«). Preklican žeton: skripta takoj javi »Žeton ni veljaven
  ali je preklican« (401, brez ponovnih poskusov). Teki po ponovnem nalaganju strani se obnovijo iz GM shrambe.
- **Namestitev na pravi projekt** (konektor, po potrditvi uporabnika): migracija nameščena kot `20261205200806_userscript_sync`
  (datoteka preimenovana). Katalog: `anon` in `authenticated` ne smeta izvajati `private.ingest_*`, `service_role` natanko 5;
  RLS na obeh novih tabelah; odjemalec ne vidi `token_hash` in nima `INSERT`. Dimni preizkus v transakciji z `ROLLBACK`
  (žeton → begin/stage/finish → pregled v hubu → preklic → 28000; `anon` zavrnjen), po njem v bazi ni ostankov.
  Edge Functions `ingest` in `cleanup-plan` (v1, `verify_jwt = false`): brez žetona 401, neznan žeton 401 (pot prek baze in
  service ključa deluje), napačno telo 400, napačna metoda 405, brez CORS glav, `nosniff`. Advisors: security le
  »Leaked Password Protection Disabled« (nastavitev Auth); performance le neuporabljena indeksa na prazni bazi.
- **Popravljeno med preverjanjem:** PGlite worker izgubi SQLSTATE napak, zato je mock edge vračal 500 in skripta je ponavljala
  (mock zdaj kodo obnovi iz sporočila; pravi PostgREST jo vrne); besedila v hubu so omenjala gumbe, ki jih v skripti ni; »1 videov«.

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

- Pregled uvoza 20k v brskalniku proti pravemu Supabaseu (v mocku 3,1–3,7 s, od tega račun ≈ 0,55 s).
- Pokritost vgrajenih izrazov tematik na pravem seznamu (ocenjena samo s podobno poizvedbo: ≈ 42 % videov v 9 tematikah).
- **Edge Functions s pravim žetonom** (prvi pravi izvoz in poročilo) — preizkušeni samo z neveljavnimi žetoni, baza v transakciji.
- **Skripta na pravem YouTubu in v pravem Tampermonkeyju** — preverjeno samo na izmišljenih straneh (jsdom in lab z GM_* nadomestki).
  Selektorji za meni ⋮, oznake »Odstrani iz …«, glavo in opozorilo o skritih videih so iz 0.9.0 in fixtur, ne iz trenutnega YouTuba.
  Ali YouTube ob počasnem brisanju pokaže CAPTCHA ali »nenavaden promet«, ni znano; prvo brisanje naj bo z nizko mejo.
- Klik »Namesti skripto« na GitHub Pages (Tampermonkey namestitvena stran, samodejne posodobitve z `@updateURL`).
- Velik izvoz (5.000+) prek prave Edge Function (čas, velikost kosa ~1 MB) in rate limit na pravem projektu.

- Minimalna dolžina gesla (16) — ni vidna v javnih nastavitvah, preveri v dashboardu.
- Obnovitev iz prave kopije v novo bazo (postopek je preizkušen le na PGlite; prava kopija je zaenkrat prazna).
- Namestitev PWA na pravem telefonu in obvestilo »Na voljo je nova različica« (potrebuje dve objavi).
- Velikost JS: glavni del 943 kB (280 kB gzip), ostale strani ločeno. Sprejemljivo za zasebno aplikacijo.
- Uvoz 20k proti pravemu Supabaseu (velikost zahteve: kos 2.000 ≈ 1 MB; `statement_timeout` 8 s za `commit_import` in
  `restore_backup`) ni izmerjen — preizkusi s prvim pravim uvozom.
- Dotik na pravem telefonu (poteg, dolg pritisk, sistemska kretnja »nazaj«, vrnitev iz aplikacije YouTube) — preverjeno samo s
  sintetičnimi dogodki in emulacijo 375×812.
- Pravi export in pravo poročilo skripte (testi in brskalnik uporabljajo izmišljene podatke; skladnost s skripto 0.9.0 preverja test s pravo kodo skripte).
- Dve pravi napravi hkrati (spor je preverjen z dvema zavihkoma nad istim PGlite).
