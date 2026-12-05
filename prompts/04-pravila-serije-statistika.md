# Prompt 04: Watch Later Hub — pravila, serije, statistika, plani

> **Stanje:** ⬜ čaka — predpogoj 02 (03 priporočen: brez njega ni `watchProgressPct` in filter »že ogledano« ostane skrit)

Delovna mapa: `D:\Git\Brainstorm\watchlater-hub`. Najprej preberi `CLAUDE.md`, `PROGRESS.md` in `docs/nacrt.md`
(poglavja 1, 5.2, 5.3, 5.4, 5.5), nato **dejansko stanje kode** (`packages/domain`, migracije, `data.tsx`,
`decision-queue.ts`, `TriagePage.tsx`, `InboxPage.tsx`, `ImportPage.tsx`, `CommandPalette.tsx`). Pravila iz promptov 01 in 02
veljajo naprej.

**Cilj:** pariteta s starim hubom (pravila, serije in skupine, statistika, plani, kakovost podatkov) in nove funkcije iz
načrta. Po tem promptu stari hub ni več potreben.

## Pravila
- Specifikacija (samo za branje), prenesi pravila in teste, kode ne kopiraj (zgoščene vrstice):
  - `D:\Git\youtube-watchlater-hub\lib\domain\rules.mjs`, `grouping.mjs`, `analytics.mjs`; `db\schema.ts` (tabele `rules`,
    `grouping_overrides`, `series_aliases`, `watch_plans`, `watch_plan_items`, `focus_sessions`);
    `tests\domain-workflows.test.mjs`, `docs\feature-predlogi.md`
  - `D:\Git\youtube-watchlater-toolbox\tests\grouping-*.test.cjs`, `insights*.test.cjs`, `groups-view.test.cjs`
- Napačno staro obnašanje popravi in zapiši v `PROGRESS.md` (kot v promptu 02).
- Vse računanje (pravila, skupine, statistika, ocena) v `packages/domain` kot čiste funkcije s testi. Statistika se računa na
  odjemalcu iz že naloženih videov in `action_log`; pogled v bazi samo, če meritev pokaže potrebo.
- Vsaka sprememba odločitev (pravila, skupinska dejanja, plani) gre skozi obstoječo pot: predogled → `apply_decisions`
  (ali nov RPC po pravilih iz `CLAUDE.md`) → `action_log` → razveljavitev z enim klikom.
- Nove strani in knjižnice za grafe se naložijo šele ob obisku (glavni JS ne sme opazno zrasti; zapiši velikosti).

## 1. Pravila
- Vrste: ključne besede (pozitivne, negativne, kanali, oznake, `and`/`or`), kanal, oznaka. Izid: oznaka v `rule_tags`
  in/ali predlog odločitve.
- Načini: `suggest` (samo prikaz), `apply_undecided` (samo neodločeni), `always` (ob vsakem uvozu znova, a **samo videi, katerih
  odločitev je postavilo pravilo**). Pravilo **nikoli** ne povozi ročne odločitve, zaščite, `keep` ali `maybe`, ki jih je
  postavil uporabnik. Za to dodaj vir odločitve (npr. `decision_source`: `manual` | `rule:<id>`), ki ga `apply_decisions`
  postavi na `manual`.
- Prioriteta in prikaz sporov (dve pravili, različen izid → zmaga višja prioriteta, spor je viden).
- Urejevalnik z živim predogledom (koliko videov, kateri, kaj bi se spremenilo). Uporaba na obstoječih videih = predogled →
  potrditev → eno dejanje v Zgodovini.
- **Ob uvozu:** predogled uvoza pokaže tudi izid pravil za nove in vrnjene videe. Kar je v predogledu, mora biti točno to, kar se
  zapiše (ista funkcija; če se pravila med predogledom spremenijo, potrditev zavrne). Razveljavitev uvoza pravil ne pusti za sabo.
- Tabela `rules` po pravilih iz `CLAUDE.md`, v matriki `access.test.ts`.

## 2. Serije in skupine
- Deterministično grupiranje: epizode (`S01E02`, `2x12`, »Part 3«, »Ep. 4«, slovenski zapisi), podpis naslova, duplikati in
  ponovno naloženi videi čez kanale.
- Ročni popravki: združi, razdeli, vzdevek serije, izloči (`group_overrides`). Osiroteli popravki (video ni več prisoten) se
  pokažejo v Kakovosti, ne povzročijo napake.
- Pogled Skupine: seznam skupin z velikostjo, trajanjem, stanjem odločitev; podrobnosti skupine v istem seznamu kot Triage.
- Skupinska dejanja s predogledom: obdrži najzgodnejšega / najnovejšega / najbolj gledanega, ostale označi za brisanje
  (zaščiteni in ročno odločeni so izvzeti).

## 3. Statistika
- KPI: prisotni, neodločeni, skupno trajanje (ure), odločeno ta teden, izbrisano (potrjeno), »time to zero« ob trenutni hitrosti.
- Kanali: top po številu in trajanju, rast med uvozi, delež odločitev.
- Matrika kanal × starost (samo namizje), hitrost dodajanja, kohorte po mesecu dodajanja (koliko jih še čaka), pretok
  (dodani / odločeni / izbrisani na teden).
- Klik na celico ali stolpec odpre Triage s tem filtrom (filtri v URL-ju že obstajajo).
- Telefon: samo KPI in top kanali. Grafi dostopni (opisi, kontrast v obeh temah).

## 4. Plani in fokus
- Plan: ime, časovni proračun, vrstni red, stanje postavke (`watched` / `skipped`), dodaj iz Triage, Skupin ali pogleda.
- »Odpri na YouTubu«: povezava `https://www.youtube.com/watch_videos?video_ids=…` (največ 50; pri več razdeli), rezerva
  »odpri naslednji video«. »Izvozi kot Markdown«.
- Telefon: »Kaj gledam danes« z označevanjem.
- Fokus: Novo dobi še vire skupina, pravilo/oznaka in plan. Trajne `focus_sessions` niso potrebne (seja v `sessionStorage`
  že obstaja), razen če uporabnik reče drugače.

## 5. Kakovost in ocena čiščenja
- Kakovost: nedostopni, manjkajoči metapodatki, neprepoznan datum ali ogledi (z izvirnim besedilom), kanal z istim `UC…` in
  novim handlom (samo informacija), osiroteli popravki skupin, videi brez prisotnosti dolgo časa.
- Ocena čiščenja z razlogi (star, dolg, že ogledan, nedostopen, kanal z veliko izbrisanimi …): stolpec in razvrščanje v Triage,
  predlogi »verjetno za brisanje«, nikoli samodejna odločitev.
- **Že ogledano:** filter po `watch_progress_pct` (≥ 90 %, nastavljivo). Če noben video nima vrednosti, je filter skrit.

## 6. Iskanje in Ctrl+K
- Iskanje po naslovu, kanalu, opombi in oznakah (že obstoječe filtre razširi; `pg_trgm` samo, če meritev pokaže potrebo).
- Ctrl+K: iskanje videov in kanalov, skok na pogled, dejanja (»Vse od kanala X → mogoče« s predogledom in razveljavitvijo).

## 7. Preverjanje
- Testi: domena (pravila, spori, načini; grupiranje s primeri iz starih testov; statistika na izmišljenih podatkih z znanim
  izidom; ocena), RPC na PGlite (pravila ob uvozu v isti transakciji, ročna odločitev ostane, razveljavitev), dostop.
- Meritve pri 5.000 in 20.000: grupiranje, statistika, uporaba pravil ob uvozu (cilj: predogled uvoza 20k < 2 s v brskalniku).
- Brskalnik (mock): pravilo → predogled → uvoz z izidom pravil → razveljavitev; skupina → »obdrži najzgodnejšega«; statistika →
  klik v Triage; plan → povezava na YouTube (samo preveri URL); 375×812 in namizje, obe temi, tipkovnica, konzola brez napak.

## Zaključek
Posodobi `PROGRESS.md`, `README.md`, `docs/nacrt.md` (kaj je odstopilo), stanje tu in v `prompts/README.md`; commit, brez pusha
(razen če uporabnik izrecno reče). Ustavi strežnike, zapri zavihke. V odgovoru: kaj dela, meritve, kaj ni preverjeno, kaj mora
uporabnik narediti (migracije), in ali je stari hub še za kaj potreben.
