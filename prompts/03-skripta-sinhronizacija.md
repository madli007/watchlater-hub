# Prompt 03: Watch Later Hub — nova skripta, pošiljanje v hub, brisanje

> **Stanje:** ✅ izvedeno (migracija in Edge Functions čakata na namestitev)

Delovna mapa: `D:\Git\Brainstorm\watchlater-hub`. Najprej preberi `CLAUDE.md`, `PROGRESS.md` (tudi »Ni bilo preverjeno«)
in `docs/nacrt.md` (poglavja 3.3, 4, 5.3 točki 1 in 3, 6), nato **dejansko stanje kode**: `packages/domain`
(`export-format.ts`, `cleanup.ts`, `userscript-compat.test.ts`), migraciji v `supabase/migrations/`, `ImportPage.tsx`,
`CleanupPage.tsx`, `SettingsPage.tsx`, `supabase/tests/`. Pravila iz promptov 01 in 02 veljajo naprej.

**Cilj:** konec ročnega prenašanja datotek. Nova skripta izvozi Watch Later v formatu v2 in ga pošlje v hub, kjer čaka na
pregled; odobren načrt čiščenja povleče iz huba, varno in počasi briše na YouTubu in poročilo pošlje nazaj. Datoteke
ostanejo kot rezervna pot.

## Pravila
- Stara skripta `D:\Git\youtube-watchlater-toolbox\youtube-watchlater-toolbox.user.js` (0.9.0) je **specifikacija in samo za
  branje**. Prenesi njene varovalke in preverjene selektorje, kode ne kopiraj. Nova skripta ima drugo `@name` in `@namespace`,
  da lahko obe tečeta vzporedno, dokler uporabnik nove ne preizkusi.
- Brez neuradnih API-jev YouTuba (InnerTube ipd.) in brez Google API-jev: samo branje DOM-a in klikanje menijev.
- Brisanje se izvaja **samo na YouTubu prek skripte**, nikoli iz huba. Hub videov ne briše fizično (sprožilec ostane).
- Skripta ne pozna gesla in ne dobi seje uporabnika. Uporablja **ločen žeton** z ozkim obsegom (spodaj).
- `service_role` / `sb_secret_` ključa ni v repu, v skripti ne v buildu. Edge Function ga dobi samo iz okolja Supabasea.
- Ne vpisuj testnih podatkov v pravi projekt; preizkusi tam samo v transakciji, ki se razveljavi.
- Osebnih exportov ali posnetkov strani YouTube z osebnimi podatki ne commitaj; fixture HTML so izmišljeni.

## 1. Žetoni za skripto (baza)
Nova migracija (pravila iz `CLAUDE.md`):
- `ingest_tokens`: `id`, `name`, `token_hash` (SHA-256, nikoli žeton sam), `prefix` (prvih nekaj znakov za prikaz),
  `scopes` (`ingest`, `cleanup`), `created_at`, `last_used_at`, `revoked_at`. Lastnik vidi samo svoje; žeton se pokaže
  **enkrat**, ob ustvaritvi.
- RPC za lastnika (seja): `create_ingest_token(name, scopes)` → vrne žeton enkrat, `revoke_ingest_token(id)`.
- Funkcije za Edge Function (`private.ingest_*`): sprejmejo žeton (ali njegov hash), same preverijo, da ni preklican in da ima
  obseg, in iz njega določijo `owner_id`. `EXECUTE` **samo** za `service_role` (ne `authenticated`, ne `anon`). Ker
  `auth.uid()` tu ni, ne uporabljaj `require_user()`; vsaka funkcija dela izključno nad lastnikom žetona.
- Žeton z obsegom `ingest` lahko samo ustvari in napolni **pending** uvoz (vir `userscript`). Ne more brati videov, potrditi
  uvoza ali spremeniti odločitev.
- Žeton z obsegom `cleanup` lahko prebere samo **odobren** načrt (ID-ji za brisanje + ID-ji, ki so zaščiteni) in odda poročilo,
  ki **čaka na pregled** v hubu. Ne more potrditi poročila.
- Omejitve: velikost kosa, največ en nepotrjen uvoz iz skripte naenkrat (novejši zamenja starejšega), osnovna omejitev
  pogostosti na žeton, `last_used_at`.
- Matrika v `supabase/tests/access.test.ts`: nove tabele in RPC; dodaj preverjanje, da `authenticated` in `anon` ne moreta
  klicati `private.ingest_*`, in teste: preklican žeton, napačen obseg, tuj lastnik, ponovitev istega kosa.

## 2. Edge Functions (`supabase/functions/`)
- `ingest`: `begin` → `chunk` (isti kosi in meje kot `stage_import_items`) → `finish`. Ponovitev zahteve z istim ID-jem ne
  ustvari drugega uvoza. Vse preverjanje oblike naredi tudi strežnik (zod shema iz `packages/domain`, deljena prek builda).
- `cleanup-plan`: `GET` odobren načrt; `POST` poročilo (ista oblika kot poročilo, ki ga hub že bere).
- Deploy z `verify_jwt = false` (žeton ni JWT), zato funkcija **sama** preveri žeton pred vsem drugim. Brez CORS glav
  (skripta uporablja `GM_xmlhttpRequest`, brskalniki z drugih strani je ne smejo klicati). Napake brez notranjih podrobnosti.
- Testi: logika funkcij kot čiste funkcije (Vitest) + `private.ingest_*` na PGlite. Namestitev prek konektorja
  (`deploy_edge_function`) **šele po potrditvi uporabnika**; enako za migracijo.

## 3. Hub
- **Nastavitve → Skripta:** namestitev (povezava na `.user.js` na GitHub Pages), ustvari žeton (pokaži enkrat, gumb kopiraj),
  seznam žetonov z zadnjo uporabo, preklic. Kratka navodila v 3 korakih.
- **Uvoz:** »Nov uvoz iz skripte čaka na pregled« (na Novo/Uvoz in v stranski vrstici). Pregled in potrditev sta **isti** kot pri
  datoteki (`commit_import`, ista opozorila, isto zastarelo izhodišče); zavrnitev ga zavrže. Uvoz z datoteko ostane.
- **Čiščenje:** odobren načrt je viden skripti (stanje »čaka na skripto« → `executing`, ko ga skripta prevzame). Prispelo poročilo
  se pokaže kot predogled (že obstoječi `commit_reconciliation`). Datoteka za skripto 0.9.0 ostane kot rezerva.
- Prazno stanje ob prvem zagonu: »1. namesti skripto → 2. pošlji export → 3. začni triage«.

## 4. Nova skripta (`packages/userscript`)
Vite + `vite-plugin-monkey`, TypeScript, moduli `extract`, `load`, `export`, `execute`, `reconcile`, `ui`, `hub`.
Zod shema in tipi iz `packages/domain` (en format za skripto in hub).
- Glava: `@match https://www.youtube.com/playlist?list=WL*`, `@grant GM_xmlhttpRequest`, `GM_setValue`, `GM_getValue`,
  `@connect` na projekt Supabase (iz iste spremenljivke kot `VITE_SUPABASE_URL`), `@updateURL`/`@downloadURL` na GitHub Pages
  (build skripte gre v `dist` spletne aplikacije; `scan-build` ga preišče tudi).
- **Branje (6.1):** vsi selektorji na enem mestu z različico; preverjanje ob zagonu (prvih 10 vrstic mora imeti naslov, kanal,
  trajanje, sicer jasno sporočilo in brez izvoza). `channelId` (`UC…`) in handle, kar je na voljo; `watchProgressPct`;
  `LIVE`/`PREMIERE`/`SHORTS` kot posebne vrednosti, ne 0 s; jezik iz `document.documentElement.lang` (sl, en), neznan →
  surovo besedilo in opozorilo. Podatki se zbirajo sproti v `Map` po `videoId`.
- **Nalaganje (6.2):** `reportedTotal` iz glave seznama, opozorilo o skritih nedostopnih videih, `scrollIntoView` na element za
  nalaganje, konec šele, ko ga ni več in je število stabilno; prilagodljivo čakanje, napredek »1.850 / 4.821«, gumb Ustavi.
  Manjka > 1 % → opozorilo pred pošiljanjem.
- **Izvoz:** format v2 (6.3) → »Pošlji v hub« ali »Prenesi JSON«. Ob napaki pošiljanja ponudi prenos, da se izvoz ne izgubi.
- **Brisanje (6.5):** samo odobren načrt iz huba (ali datoteka v istem formatu kot zdaj). Prenesi varovalke 0.9.0: preverjanje
  ID-ja vrstice pred klikom, vpis `DELETE <n>`, pavza/nadaljuj, lokalna kopija pred začetkom, zaščiteni se nikoli ne brišejo.
  Novo: ocena trajanja, naključni razmik 2,5–6 s, daljša pavza vsakih 30–50, **dnevna meja** (privzeto 300, nastavljiva,
  nadaljevanje naslednji dan), en ponoven poskus, takojšnja ustavitev ob CAPTCHA / »unusual traffic« / neodzivnem meniju
  (brez ponovnih poskusov). Na začetku ponudi YouTubov »Remove watched videos« (samo kot napotek; klik naredi uporabnik).
- **Poročilo:** po koncu (ali ob ustavitvi) potrjeno izbrisani, še prisotni, težave → pošlji v hub ali prenesi.
- Nastavitve skripte: URL huba, žeton (`GM_setValue`, nikoli v `localStorage` strani), dnevna meja.

## 5. Preverjanje
- Testi: domena (v2 iz skripte = v2, ki ga hub bere; obratna združljivost v1), `private.ingest_*` in žetoni na PGlite,
  skripta na **izmišljenih HTML fixturih** Watch Later strani (sl in en, nedostopen video, `UC…` in handle, napredek,
  LIVE/SHORTS, element za nalaganje), brisanje proti lažnemu DOM-u (napačen ID vrstice → preskoči, CAPTCHA → ustavi,
  dnevna meja → ustavi in nadaljuje).
- Brskalnik (mock): fixture stran z naloženo zgrajeno skripto in nadomestki `GM_*` → export → pošiljanje v mock hub → pregled →
  potrditev → triage → načrt → skripta ga povleče → lažno brisanje → poročilo → potrditev v hubu. Preklican žeton zavrne.
- Pravi YouTube in prava namestitev v Tampermonkey: **ne označi kot preverjeno**; daj uporabniku kratek seznam korakov
  (najprej export na nekaj videih, brisanje z dnevno mejo 5).
- Prvi pravi uvoz prek skripte izmeri 20k proti pravemu Supabaseu (če uporabnik to naredi med izvedbo) in zapiši v `PROGRESS.md`.
- Lint, typecheck, testi, build, `scan-build` (tudi `.user.js`: brez skrivnosti, brez žetona).

## Zaključek
Posodobi `PROGRESS.md`, `README.md` (namestitev skripte, žeton, preklic), stanje tu in v `prompts/README.md`; commit, brez
pusha (razen če uporabnik izrecno reče). Ustavi strežnike, zapri zavihke. V odgovoru: kaj dela, kaj ni preverjeno, in
**oštevilčen seznam za uporabnika** (namestitev migracije in Edge Functions, žeton, namestitev skripte, prvi export, prvo
brisanje z nizko mejo).
**Ni del naloge:** pravila, serije, statistika, plani, filter »že ogledano« v UI (04).
