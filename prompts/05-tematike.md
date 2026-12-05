# Prompt 05: Watch Later Hub — tematike (Marvel, Gospodar prstanov …)

> **Stanje:** ⬜ osnutek — predpogoj 04 (serije in skupine, pravila). Pred izvedbo ga preglej in dopolni po dejanski kodi 04.

Delovna mapa: `D:\Git\Brainstorm\watchlater-hub`. Najprej preberi `CLAUDE.md`, `PROGRESS.md`, ta prompt in dejansko stanje
kode po promptu 04 (pravila, skupine/serije, `filters.ts`, `ChannelPicker` v `components/filters.tsx`). Pravila iz promptov 01–04
veljajo naprej.

**Cilj:** videe, ki spadajo k isti »tematiki« (franšiza, svet, tema), izbereš z enim filtrom — tudi kadar ime tematike ni v
naslovu. Primer: »Loki S2 recap«, »Wakanda Forever ending explained« in video s kanala Marvel Entertainment so vsi v tematiki
Marvel; »Rings of Power«, »Hobbit«, »Tolkien lore« pa v Gospodarju prstanov.

## Kako video pride v tematiko (vse razložljivo, nič skritega)
1. **Izrazi** (vzdevki): seznam besed in fraz na tematiko (Marvel: MCU, Avengers, Iron Man, Loki, Thor, Wakanda, Spider-Man …).
   Ujemanje po celih besedah, brez razlike v velikih črkah in šumnikih; fraze kot celota. Izrazi za izločitev (npr. »thorough«
   ne sme ujeti »Thor«, splošno »ring« ne šteje, »Rings of Power« šteje).
2. **Kanali**: vsi videi kanala spadajo v tematiko (Marvel Entertainment, LOTR Lore kanal …).
3. **Serije in skupine iz 04**: če serija spada v tematiko, spadajo vse njene epizode, tudi brez izraza v naslovu.
   To je glavni odgovor na »po seriji naj ve, kam spada«.
4. **Ročno**: dodaj video v tematiko / izloči ga iz nje (prednost pred vsem zgoraj).
- Video je lahko v več tematikah. Pri vsakem videu je vidno, **zakaj** je v tematiki (kateri izraz, kanal, serija ali ročno).
- Vse računanje v `packages/domain` kot čiste funkcije s testi (tudi lažno pozitivni primeri).

## Začetni paketi
- Vgrajeni predlogi za pogoste tematike (Marvel, DC, Gospodar prstanov / Hobit / Tolkien, Vojna zvezd, Harry Potter,
  Igra prestolov / Hiša zmaja, Zvezdne steze …) z izrazi. Uporabnik jih vklopi posamično, **vedno s predogledom** (koliko videov,
  kateri, kateri izraz jih je ujel) in jih lahko ureja.
- Predlogi iz podatkov: pogosti kanali in fraze, ki se pojavljajo skupaj (»mogoče tematika?«), samo predlog, nikoli samodejno.
- (Odprto vprašanje, ne izvajaj brez potrditve uporabnika) razvrščanje z jezikovnim modelom za videe brez izraza: naslovi bi šli
  zunanji storitvi — zasebnost in strošek; najprej preveri, koliko pokrijejo izrazi + serije + kanali.

## Filter in pogledi
- Tematika kot gumb ob iskanju (kot Kanal: ikona, iskalni seznam, število videov, »×« za počisti), v URL-ju (`?topic=`),
  v shranjenih pogledih, v Ctrl+K.
- Pogled Tematike: seznam z velikostjo, skupnim trajanjem, stanjem odločitev; klik odpre Triage s filtrom.
- Skupinska dejanja nad tematiko gredo skozi obstoječo pot (predogled → `apply_decisions` → Zgodovina → razveljavitev).
- Pravila iz 04 dobijo pogoj »tematika = X« (npr. vse Marvel recape starejše od 2 let → predlog izbriši).
- Statistika: top tematike po številu in trajanju.

## Baza
- Tabele (npr. `topics`, izrazi in kanali v njej ali ločeno, `topic_overrides` za ročno dodaj/izloči) po pravilih iz `CLAUDE.md`,
  v matriki `access.test.ts`. Pripadnost se računa na odjemalcu; v bazi se hranijo samo definicije in ročni popravki.
- Ročni popravki za videe, ki niso več prisotni, se pokažejo v Kakovosti (kot osiroteli popravki skupin v 04).
- Migracija na pravi projekt samo s potrditvijo uporabnika; tam so pravi podatki.

## Preverjanje
- Testi domene: ujemanje (cele besede, šumniki, fraze, izločitve), serija → tematika, kanal → tematika, ročno ima prednost,
  več tematik na video.
- Brskalnik (mock): vklop paketa Marvel s predogledom → filter → skupinsko dejanje → razveljavitev; telefon 375 px.
- `PROGRESS.md`, stanje tega prompta in `prompts/README.md`.
