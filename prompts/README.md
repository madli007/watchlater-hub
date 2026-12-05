# Watch Later Hub — prompti

Vsak prompt se izvede v **novi seji** z delovno mapo `D:\Git\Brainstorm\watchlater-hub`:
**»Preberi prompts/NN-ime.md in ga v celoti izvedi.«**

Načrt (zakaj in kaj): `D:\Git\Brainstorm\youtube-watchlater-hub-rewrite.md`. Prompt 01 ga prekopira v `docs/nacrt.md`.
Kjer se prompt in načrt razlikujeta, **velja prompt**.

| # | Prompt | Vsebina | Stanje | Commit | Predpogoj |
|---|---|---|---|---|---|
| 01 | [osnova](01-osnova.md) | repo, baza, zaklep, prijava (brez 2FA), ogrodje UI, objava, varnostne kopije | ✅ | 6e86a1c | — |
| 02 | [uvoz-triage](02-uvoz-triage.md) | domena, uvoz s predogledom, triage na računalniku in telefonu, razveljavitev | ✅ | c49dd77 | 01 |
| 03 | *(še ni napisan)* | nova skripta, pošiljanje v hub, brisanje in potrditev | 📝 | | 02 |
| 04 | *(še ni napisan)* | pravila, serije, statistika, plani, nove funkcije | 📝 | | 02 |

Prompta 03 in 04 se napišeta po izvedbi 02, da temeljita na dejanski kodi.
**Po izvedbi:** stanje na vrhu prompta in v tabeli → ✅ s commitom.
