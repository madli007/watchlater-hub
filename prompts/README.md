# Watch Later Hub — prompti

Vsak prompt se izvede v **novi seji** z delovno mapo `D:\Git\Brainstorm\watchlater-hub`:
**»Preberi prompts/NN-ime.md in ga v celoti izvedi.«**

Načrt (zakaj in kaj): `D:\Git\Brainstorm\youtube-watchlater-hub-rewrite.md`. Prompt 01 ga prekopira v `docs/nacrt.md`.
Kjer se prompt in načrt razlikujeta, **velja prompt**.

| # | Prompt | Vsebina | Stanje | Commit | Predpogoj |
|---|---|---|---|---|---|
| 01 | [osnova](01-osnova.md) | repo, baza, zaklep, prijava (brez 2FA), ogrodje UI, objava, varnostne kopije | ✅ | 6e86a1c | — |
| 02 | [uvoz-triage](02-uvoz-triage.md) | domena, uvoz s predogledom, triage na računalniku in telefonu, razveljavitev | ✅ | c49dd77 | 01 |
| 03 | [skripta-sinhronizacija](03-skripta-sinhronizacija.md) | nova skripta, žetoni, pošiljanje v hub, brisanje in poročilo | ✅ | 8c996d3 | 02 |
| 04 | [pravila-serije-statistika](04-pravila-serije-statistika.md) | pravila, serije, statistika, plani, kakovost, nove funkcije | ✅ | 1503aa2 | 02 (03 priporočen) |
| 05 | [tematike](05-tematike.md) | tematike (Marvel, Gospodar prstanov …) prek izrazov, kanalov, serij in ročno; filter | ✅ | v zgodovini gita | 04 |

Prompta 03 in 04 sta napisana po izvedbi 02 in temeljita na dejanski kodi. Lahko se izvedeta v poljubnem vrstnem redu, 03 je priporočen prej.
**Po izvedbi:** stanje na vrhu prompta in v tabeli → ✅ s commitom.
