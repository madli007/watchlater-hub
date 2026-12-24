# Prompt 05: Watch Later Hub — tematike (Marvel, Gospodar prstanov …)

> **Stanje:** ✅ izveden 2026-12-24 (migracija še ni nameščena na pravi projekt)

Delovna mapa: koren repozitorija. Najprej preberi `CLAUDE.md`, `PROGRESS.md`, ta prompt in dejansko kodo:
`packages/domain/src/{rules,import-rules,grouping,filters,stats,quality,backup}.ts`, `apps/web/src/lib/{insights.ts,api.ts,backend.ts}`,
`components/{filters,CommandPalette,VideoInsights}.tsx`, `pages/{Rules,Triage,Inbox,Import,Groups,Stats,Quality}Page.tsx` in migracijo
`20261206023500_rules_groups_plans.sql`. Pravila iz promptov 01–04 veljajo naprej.

**Cilj:** videe iste »tematike« (franšiza, svet, tema) izbereš z enim filtrom, tudi kadar imena tematike ni v naslovu.
»Loki S2 recap«, »Wakanda Forever ending explained« in video s kanala Marvel Entertainment so vsi Marvel.

## Odločitve (iz pregleda kode)
1. **Pripadnost se računa na odjemalcu**, v bazi so samo definicije in ročni popravki. Nič se ne zapiše v `videos`, `tags` ali `rule_tags`.
2. **Ujemanje izrazov uporabi `keywordMatches()` iz `rules.ts`** (cele besede, fraze, `beseda*`, brez šumnikov in ločil:
   »Spider-Man« = »spider man«, ne pa »spiderman«). Ne piši drugega ujemanja. Išče se **samo po naslovu**, ne po `haystack()` iz pravil,
   ki vsebuje tudi kanal in oznake: kanali imajo svojo pot, oznake pa bi naredile krog (pravilo → oznaka → tematika → pravilo).
3. **Serija se v tematiko poveže po imenu (`VideoGroup.base`), ne po `id`.** `id` serije je zgoščena vrednost kanala in imena, zato je
   ista serija na vsakem kanalu druga skupina in se `id` ob vzdevku spremeni. Shrani ime, normalizirano z `normalizeSeriesName()`;
   velja za vse kanale. Skupine vrst `duplicate`, `reupload` in `manual` nimajo stabilnega imena → zanje ročno dodajanje videov.
4. **Kratice, ki so tudi navadne besede (GOT, DC), niso v vgrajenih paketih.** Ujemanje ne loči velikih črk, zato »got« ujame
   »I got …«. Enako previdno: »Flash«, »Thor« (ne ujame »thorough«, ker gre za cele besede), »ring«.
5. **Pravila nimajo pogoja starosti.** »Marvel recapi, starejši od 2 let → izbriši« se naredi v Triage (tematika + starost + množično
   dejanje). Pogoj starosti v pravilih ni del tega prompta.
6. **Razvrščanje z jezikovnim modelom ni del tega prompta** (naslovi bi šli zunanji storitvi; najprej izmeri pokritost brez njega).

## 1. Domena (`packages/domain/src/topics.ts`)
- `Topic = { id, name, config: { phrases, negative, channels, channelLabels, series } }`; zod shema in `normalizeTopic` po vzoru
  `ruleConfigSchema` / `normalizeRule`. Kanali so ključi iz `channelKey()`.
- `TopicOverride = { topic_id, video_id, kind: 'include' | 'exclude' }`.
- `assignTopics(videos, topics, overrides, grouping)` → `topicsOf: Map<video_id, TopicHit[]>` in `byTopic: Map<topic_id, video_id[]>`.
  `TopicHit` nosi **razlog**: izraz, kanal, serija ali ročno (vsi razlogi, ne samo prvi).
- Vrstni red: ročno `exclude` / `include` ima prednost pred vsem; `negative` izniči samo zadetek po izrazu, ne kanala ali serije.
- Video je lahko v več tematikah.
- `TOPIC_PRESETS` (vgrajeni predlogi z izrazi): Marvel, Vojna zvezd, Igra prestolov / Hiša zmaja, Zvezdna vrata, The Last of Us,
  Tolkien, DC, Harry Potter, Doctor Who, šah. Predlog, ki v seznamu nima zadetka, se ne ponuja.
- `suggestTopics(...)`: pogosta imena serij na več kanalih in pogoste fraze, ki še niso v nobeni tematiki. Izloči splošne fraze
  (»first time watching«, »reaction review«, »season 2 episode«, »part 1«): uporabi `WRAPPER_TERMS` in besede epizod iz `grouping.ts`.
  Samo predlog, nikoli samodejno.

## 2. Baza (nova migracija)
- `topics` (`owner_id`, `id`, `name` 1–100, `config jsonb` ≤ 16 kB, `created_at`, `updated_at`; največ 200) in `topic_overrides`
  (ključ `owner_id, topic_id, video_id`; `kind`; tuja ključa z `owner_id` na `topics` — `on delete cascade` — in `videos`).
- RPC po pravilih iz `CLAUDE.md`: `get_topics()` (tematike, popravki), `save_topic(jsonb)`, `delete_topic(uuid)`,
  `set_topic_overrides(topic_id, include[], exclude[], clear[])` (največ 2.000 ID-jev na klic).
- `delete_topic` zavrne brisanje, če jo uporablja pravilo; sporočilo našteje pravila.
- **Revizija pravil:** `private.rules_revision` je zdaj odvisna samo od `rules`. Ko pravilo uporablja tematiko, je izid odvisen tudi od
  `topics`, `topic_overrides` in `group_overrides` (serije), zato mora revizija zajeti tudi te tabele. Sicer bi se sprememba tematike med
  pregledom in potrditvijo uvoza zapisala po starem izidu. `group_overrides` nima `updated_at` in se posodablja na mestu, zato tam
  (in pri `topic_overrides`) v revizijo vključi vsebino, ne samo ID-ja in časa. Pokrij s testom: sprememba tematike → `rules_changed`.
- **Varnostna kopija:** dopolni `get_backup_tables`, `private.restore_backup` (neobvezni tabeli, preverjanje »prazen račun«, vrstni red
  brisanja in vnosa), `BACKUP_TABLES`, oznake in shemo v `backup.ts`. Različica kopije ostane 1; starejše kopije se morajo obnoviti.
- Matrika v `access.test.ts`, seme v `harness.ts`, `restore.test.ts`.
- **Na pravi projekt samo s potrditvijo uporabnika in pred pushem kode, ki jo potrebuje.**

## 3. Filter
- `filtersSchema.topic` (ID, `null`), URL `?topic=`, `FilterContext.topicsOf`; prek tega deluje tudi v shranjenih pogledih.
- `useTopics()` v `insights.ts`: predpomnilnik kot `cachedGrouping` (odvisen od `structureKey`, tematik, popravkov in skupin;
  odločitev ne sproži ponovnega računanja). Dodaj `topicsOf` v `useFilterContext()`.
- `TopicPicker` ob `ChannelPicker` (ikona, iskalni seznam, število videov, »×«); kot kanal se ne šteje v »Filtri«. Gumb je skrit, dokler
  ni nobene tematike. Na 375 px se vrstica z iskanjem ne sme prelomiti v tri vrstice.
- Izbrisana tematika v URL-ju ali pogledu: 0 zadetkov in čip »Neznana tematika ×«, brez napake.
- Ctrl+K: tematike kot kanali, tudi »Vse od tematike X → mogoče/izbriši« po obstoječi poti s predogledom.
- Novo: vir »Tematika« (ob skupini, pravilu, oznaki in planu).

## 4. Stran Tematike (`/tematike`, naložena ob obisku, `mobile: false`)
- Seznam: število videov, skupno trajanje, stanje odločitev; klik odpre Triage s filtrom. Na vrhu: pokritost (»v tematikah je X od Y
  videov«) in koliko jih je v več tematikah.
- Urejevalnik z **živim predogledom** (kot Pravila): število videov, kateri, in **koliko jih ujame vsak izraz**, da se napačen izraz
  hitro vidi. Ob spremembi obstoječe tematike pokaži dodane in odstranjene videe.
- Predlogi (vgrajeni in iz podatkov) se vklopijo posamično in vedno s predogledom.
- Podrobnosti videa (`VideoInsights`): tematike z razlogi, »dodaj v tematiko« in »izloči iz tematike«. V Triage oboje tudi za izbrane videe.
  Popravek ni odločitev, zato ne gre v Zgodovino; obvestilo ponudi »Razveljavi«.
- Skupine: »Dodaj serijo v tematiko«.

## 5. Pravila, statistika, kakovost
- Pravila: `config.topics` kot dodaten pogoj pri vrsti `keyword` (ob kanalih in oznakah) in kot edini pogoj (brez ključnih besed).
  Popravi `ruleMatches`, `validateRule`, urejevalnik in vse klicatelje (`planRuleChanges`, `evaluateRules`, `InboxPage`, `VideoInsights`).
  Več tematik = katera koli. Pravilo z neznano tematiko ne ujame ničesar.
- **Uvoz:** `planImportRules` mora skupine in tematike izračunati na `videosAfterImport(...)`, ne na trenutnem stanju; sicer novi videi
  nimajo tematike. Isti izid v pregledu in zapisu.
- Statistika: top tematike po številu in trajanju; klik odpre Triage. Video v več tematikah se šteje v vsaki (to napiši ob grafu).
- Kakovost: popravki za videe, ki niso več prisotni, in serije v tematikah, ki nimajo več nobenega videa.

## 6. Preverjanje
- Domena: cele besede, fraze, šumniki, `*`, izločitve; »thorough« ≠ Thor; »I got …« ni Igra prestolov; serija na dveh kanalih → ista
  tematika; vzdevek serije; ročno ima prednost; več tematik; razlogi; pravilo s tematiko; uvoz z novim videom v tematiki.
- PGlite: dostop, RPC, omejitve, brisanje uporabljene tematike, revizija, kopija (nova in stara).
- Meritev 5k in 20k z 20 tematikami po 30 izrazov (cilj: 20k < 300 ms v Node; pregled uvoza 20k v brskalniku ostane < 2 s).
- Brskalnik (mock; `fakeExport` dopolni z izmišljenimi naslovi za vsaj dve tematiki): vklop predloga s predogledom → filter → množično
  dejanje → razveljavitev; izločitev videa; pravilo s tematiko ob uvozu; 375×812 in namizje, obe temi, tipkovnica, konzola brez napak.

## Zaključek
Posodobi `PROGRESS.md`, `README.md`, `CLAUDE.md` (struktura), stanje tu in v `prompts/README.md`; commit, brez pusha (razen če uporabnik
izrecno reče). V odgovoru: kaj dela, meritve, dejanska pokritost, kaj ni preverjeno in kaj mora narediti uporabnik.
