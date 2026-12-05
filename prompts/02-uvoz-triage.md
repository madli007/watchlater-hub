# Prompt 02: Watch Later Hub — uvoz in triage

> **Stanje:** ✅ izvedeno 5. 12. 2026 (glej PROGRESS.md)

Delovna mapa: `D:\Git\Brainstorm\watchlater-hub`. Najprej preberi `CLAUDE.md`, `PROGRESS.md` in `docs/nacrt.md`
(poglavja 1, 4, 5.1, 5.4, 5.5, 6.3), nato **dejansko stanje kode**. Pravila iz prompta 01 veljajo naprej.

**Cilj:** aplikacija zamenja stari hub za vsakdanje delo na računalniku in telefonu. Datoteke se še prenašajo ročno.

## 1. Domena (`packages/domain`)
Čiste funkcije v TypeScriptu, brez Reacta in Supabasea. Specifikacija sta staro obnašanje in testi (samo za branje):
- `D:\Git\youtube-watchlater-hub`: `lib/domain/imports.mjs`, `reconciliation.mjs`, `ui.mjs`; `tests/domain-workflows.test.mjs`, `tests/ui-domain.test.mjs`
- `D:\Git\youtube-watchlater-toolbox`: `youtube-watchlater-toolbox.user.js` (format exporta v1), `tests/fixtures/*.json`

Prenesi pravila in teste, kode ne kopiraj (zgoščene vrstice). Če je staro obnašanje napačno, ga popravi in zapiši v `PROGRESS.md`.

- zod sheme: **export v1** (dejanski format skripte) in **v2** (poglavje 6.3), obe v eno notranjo obliko.
- `publishedAtApprox` ob uvozu iz `exportedAt − starost` (slovenski in angleški zapisi); nerazpoznano ostane `null` s surovim besedilom. Nikoli proti `Date.now()`.
- Kanal: `UC…`, če je znan, sicer handle; sprememba handla ob istem `UC…` ni sprememba kanala.
- Uvoz: prstni odtis, podvojeni in neveljavni videi, novi/odstranjeni/vrnjeni/spremenjeni, opozorila (≥ 35 % izginulih, manjkajoči glede na `reportedTotal`, enak uvoz, starejši od zadnjega).
- Filtri, razvrščanje, načrt brisanja, poročilo po brisanju.

## 2. Uvoz
1. Datoteka (povleci ali izberi) → preverjanje → **predogled** (števci, seznami, opozorila, ohranjene odločitve). Do potrditve se v `videos` ne zapiše nič.
2. Potrditev prek RPC `commit_import` v **eni transakciji**: izhodiščni uvoz mora biti še aktualen, sicer zavrni; preverjanje ponovi tudi strežnik (meje velikosti, podvojeni ID-ji, oblika ID-ja).
3. Uvoz **nikoli** ne spremeni odločitev, oznak, opomb in zaščite. Izginuli video dobi `present = false`, vrnjeni vse staro nazaj.
4. Ponovitev iste potrditve (dvojni klik, prekinjena povezava) ne naredi drugega uvoza.
5. Preizkusi z 20.000 videi; večje pošiljke razdeli v kose, vidne šele po potrditvi.

## 3. Triage — namizje
- Virtualiziran seznam (TanStack Virtual), dve gostoti, desno podrobnosti s predvajalnikom (`youtube-nocookie`, naloži se šele na klik).
- keep / maybe / delete / undecided, zaščita, oznake, opombe. Bližnjice `j k 1 2 3 0 p z ? /`, ki med pisanjem ne delujejo.
- Filtri: besedilo, stanje, kanal, oznaka, trajanje, starost, ogledi, dostopnost, opomba, novo iz zadnjega uvoza. Filtri v naslovu strani, shranjeni pogledi s privzetim.
- Množična izbira (Shift, »vse najdeno«) z jasno številko; potrditev pred označitvijo več kot 50 videov za brisanje.
- **Novo:** neodločeni iz zadnjega uvoza, na koncu povzetek seje.

## 4. Triage — telefon
- En video naenkrat: poteg desno keep, levo delete, gor maybe; spodaj isti gumbi. Poteg ne sme blokirati navpičnega pomikanja in sistemske geste nazaj.
- Vir: novo, najstarejši neodločeni, kanal, shranjen pogled. Vrnitev iz YouTuba ohrani mesto.
- Kompakten seznam, filtri v spodnjem panelu, izbira z dolgim pritiskom.

## 5. Shranjevanje in razveljavitev
- Odločitve se pokažejo takoj. RPC `apply_decisions` preveri `version`; spor z drugo napravo ne prepiše tiho, ampak ponudi izbiro.
- Brez povezave: čakalna vrsta v pomnilniku, vidno »N neshranjenih«, ponovni poskusi, opozorilo pred zaprtjem. Vsak ukaz ima ID, zato se ponovitev ne izvede dvakrat.
- `action_log` s stanjem pred/po; `undo_action` razveljavi tudi množično dejanje. Če je bil video medtem spremenjen, ga preskoči in to pove.
- Toast »Razveljavi« po vsakem dejanju, pogled Zgodovina.

## 6. Čiščenje
- Osnutek samo iz prisotnih, nezaščitenih videov z `delete` → pregled → odobritev → prenos v formatu, ki ga **obstoječa skripta 0.9.0** sprejme (preveri v njeni kodi in s testom).
- Odobren načrt je zamrznjen. Pred prenosom preveri, ali so odločitve še enake, in opozori.
- Uvoz poročila skripte → predogled (potrjeno izbrisani, še prisotni, težave) → potrditev prek RPC. Dejanje ni fizično brisanje.

## 7. Varnostna kopija v aplikaciji
Prenos celotnega stanja (JSON z različico) in obnovitev s predogledom. Obnovitev v prazno bazo mora dati enako stanje; v polno samo po izrecni potrditvi in s prejšnjim prenosom kopije.

## 8. Preverjanje
- Testi: domena, RPC (transakcija, zastarelo izhodišče, dvojni klic, spor različic, razveljavitev), dostop iz prompta 01 razširjen na nove RPC.
- Izmišljeni podatki za 5.000 in 20.000 videov. Meri: uvoz, prvi prikaz, filtriranje (cilj < 100 ms pri 5.000), tekoče pomikanje. Zapiši rezultate.
- Brez Dockerja: RPC testi na PGlite, brskalnik z nadomestnim odjemalcem nad PGlite. V pravi projekt ne vpisuj testnih podatkov. Cel krog v brskalniku: uvoz → triage → razveljavitev → drugi uvoz → čiščenje → poročilo; dva zavihka s sporom; izguba povezave.
- 375×812 in namizje, svetla in temna tema, samo tipkovnica, konzola brez napak. Dotika na pravem telefonu ne označi kot preverjenega.
- Osebnih exportov ne commitaj in jih ne uporabljaj v testih.

## Zaključek
Posodobi dokumentacijo in stanja, commit, brez pusha (razen če uporabnik izrecno reče). Ustavi strežnike, zapri zavihke.
V odgovoru: kaj dela, meritve, kaj ni preverjeno, kaj mora uporabnik narediti (npr. pognati migracije), in kaj naj upoštevata prompta 03 in 04.
**Ni del naloge:** nova skripta in neposredno pošiljanje (03); pravila, serije, statistika, plani (04).
