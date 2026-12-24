# Watch Later Hub

Zasebno orodje za pospravljanje ogromnega YouTube *Watch Later* seznama: skripta pošlje seznam v hub → pregled uvoza →
odločanje (obdrži / mogoče / izbriši) → odobren načrt brisanja → skripta počasi briše na YouTubu → potrditev poročila.

- Spletna aplikacija: Vite + React + TypeScript na **GitHub Pages** (PWA, deluje tudi na telefonu)
- Baza in prijava: **Supabase** (Postgres + RLS), registracije izklopljene, en sam račun
- Poleg tega: pravila (samodejne oznake in odločitve, tudi ob uvozu), serije in skupine, tematike (npr. en filter za cel filmski svet), plani za gledanje, statistika,
  kakovost podatkov, ocena čiščenja in Ctrl+K
- Načrt: [`docs/nacrt.md`](docs/nacrt.md), napredek: [`PROGRESS.md`](PROGRESS.md), prompti: [`prompts/`](prompts/README.md)
- **Skripta za Tampermonkey:** [namesti `watchlater-hub.user.js`](https://madli007.github.io/watchlater-hub/watchlater-hub.user.js) (navodila: [Skripta na YouTubu](#skripta-na-youtubu))

## Varnost na kratko

- Stran je javna, podatki niso: baza sama zavrne vse, kar ni seja lastnika (RLS na vseh tabelah, `anon` nima pravic).
- Odjemalec lahko podatke le bere; pisanje gre prek RPC funkcij (izjema: shranjeni pogledi). Videi se nikoli fizično ne brišejo.
- Prijava je **uporabniško ime + geslo, brez 2FA** (odločitev 5. 12. 2026). Zato:
  - geslo naj bo dolgo in naključno (upravljalnik gesel, ≥ 20 znakov),
  - v Supabase nastavi minimalno dolžino gesla 16; vgrajen rate limit prijav ostane vklopljen.
- V repu ni podatkov, exportov, gesel, `service_role` ključa ali povezave do baze. Build se ob objavi preišče za skrivnosti.

## Razvoj

```bash
npm ci
cp .env.example apps/web/.env.local   # izpolni URL in publishable ključ
npm run dev          # http://localhost:5173
npm run dev:mock     # brez Supabasea: račun "test", geslo "pravilno-geslo-123"
```

| Ukaz | Kaj |
|---|---|
| `npm run dev` / `dev:mock` | razvojni strežnik (pravi Supabase / nadomestni odjemalec) |
| `npm run build` | build v `apps/web/dist` (vključno s skripto `watchlater-hub.user.js`) |
| `npm run build:functions` | Edge Functions `ingest` in `cleanup-plan` → `supabase/functions/*/index.ts` (en sam paket za namestitev) |
| `npm test` | enotni testi (domena, spletna aplikacija, skripta na izmišljenih straneh YouTube) |
| `npm run test:db` | testi dostopa, RPC, Edge Functions in obnovitve na PGlite (Postgres v npm, brez Dockerja) |
| `npm run lint`, `npm run typecheck` | ESLint, TypeScript |
| `npm run check` | vse zgoraj |

**Laboratorij za skripto** (samo mock): `npm run build:mock -w @wlh/userscript`, nato `npm run dev:mock` in
`http://localhost:5173/lab/youtube.html` — lažna stran Poznejši ogled z zgrajeno skripto; pošiljanje gre v mock hub.
Parametri: `?n=60&lang=en&captchaAfter=3&trafficAfter=3&menuDead=<id>&reset=1`. Vsi podatki so izmišljeni.

## Skripta na YouTubu

Skripta (`packages/userscript`, Tampermonkey/Violentmonkey) dela samo na `youtube.com/playlist?list=WL` in uporablja le
stran (DOM in meni ⋮), nobenega neuradnega API-ja YouTuba.

1. **Namestitev:** z nameščenim [Tampermonkeyjem](https://www.tampermonkey.net/) odpri
   **[https://madli007.github.io/watchlater-hub/watchlater-hub.user.js](https://madli007.github.io/watchlater-hub/watchlater-hub.user.js)**
   ali v hubu *Nastavitve → Skripta → Namesti skripto* (posodobitve pridejo same). Stara skripta 0.9.0 lahko ostane nameščena — ima drugo ime.
2. **Žeton:** *Nastavitve → Skripta → Ustvari žeton* (dovoljenji »pošiljanje izvoza« in/ali »načrt čiščenja in poročilo«).
   Žeton se pokaže **samo enkrat**; kopiraj ga v skripto (⚙ *Nastavitve skripte*). Shrani se v Tampermonkey, ne na stran.
   V bazi je samo njegov SHA-256. Žeton ne omogoča prijave ne branja podatkov; zgolj pošlje izvoz (ki čaka na tvoj
   pregled), prebere odobren načrt in odda poročilo. Omejitev: 120 zahtev/min, največ 10 aktivnih žetonov.
3. **Preklic:** *Nastavitve → Skripta → Žetoni → Prekliči*. Skripta takoj dobi »Žeton ni veljaven ali je preklican«.
   Ob izgubi računalnika ali sumu zlorabe prekliči in ustvari novega.
4. **Izvoz:** na YouTubu v plošči skripte »Naloži seznam in pripravi izvoz« → »Pošlji v hub«. V hubu se pojavi
   »Nov uvoz iz skripte čaka na pregled« (Novo, Uvoz); pregled in potrditev sta enaka kot pri datoteki.
5. **Brisanje:** v hubu odobri načrt (Čiščenje). V skripti »Povleci odobren načrt iz huba« → »Pripravi brisanje« (naloži
   cel seznam in prenese kopijo) → vpiši `DELETE n`. Skripta briše po en video (2,5–6 s razmika, daljši premor na 30–50,
   dnevna meja privzeto 300, en ponovni poskus) in se takoj ustavi ob CAPTCHA, »nenavadnem prometu«, napaki ali meniju,
   ki se ne odpre. Zaščitenih in »obdrži/mogoče« se ne dotakne; ID vrstice preveri pred klikom in z odprtim menijem.
   Ko konča, »Preveri seznam in naredi poročilo« → »Pošlji poročilo v hub« in ga v hubu potrdi (Čiščenje).
6. **Rezerva:** izvoz in poročilo lahko skripta tudi prenese kot JSON; hub jih uvozi kot prej. Načrt iz huba lahko skripta
   prebere tudi iz datoteke (Čiščenje → Rezerva). Skripta 0.9.0 deluje naprej z datotekami.

Prvič briši z nizko dnevno mejo (npr. 20) in opazuj.

## Nastavitev Supabase (enkrat)

Projekt: `watchlater-hub` (eu-central-1). Migracije so v `supabase/migrations/`; vsako novo namesti po vrsti (*SQL Editor* ali konektor), preden objaviš kodo, ki jo potrebuje.

1. *Authentication → Sign In / Providers*: **Allow new users to sign up = off**; *Email*: **Confirm email = off**.
2. *Authentication → Sign In / Providers → Email* (klik na ponudnika Email): *Minimum password length* = **16**, *Password requirements* = male + velike črke + številke → *Save*.
3. *Authentication → Users → Add user → Create new user*: e-naslov `<ime>@watchlater.invalid`
   (npr. `matej@watchlater.invalid`), dolgo geslo, **Auto Confirm User**. V aplikaciji vpišeš samo `<ime>`.
   Domena `.invalid` je rezervirana (RFC 2606) in ne more prejemati pošte. Če je Supabase ne sprejme,
   uporabi `<ime>@watchlater.test` in spremeni `LOGIN_EMAIL_DOMAIN` v `packages/domain/src/auth.ts`.
4. *URL Configuration*: Site URL = naslov na GitHub Pages.
5. **Edge Functions** za skripto: `npm run build:functions`, nato namesti `supabase/functions/ingest/index.ts` in
   `supabase/functions/cleanup-plan/index.ts` (konektor ali CLI) z **Verify JWT = off** (funkciji sami preverita žeton;
   `supabase/config.toml`). `SUPABASE_URL` in `SUPABASE_SERVICE_ROLE_KEY` Supabase nastavi sam — ključa ne kopiraj nikamor.

**Pozabljeno geslo:** e-pošte ni, zato v dashboardu *Authentication → Users → … → Reset password* ni uporaben.
Uporabnika izbriši in ustvari znova **ne** (podatki so vezani na njegov ID). Namesto tega v *SQL Editorju*:
`update auth.users set encrypted_password = extensions.crypt('<novo-geslo>', extensions.gen_salt('bf')) where email = '<ime>@watchlater.invalid';`

## Objava (GitHub Pages)

1. *Settings → Pages → Source: GitHub Actions*.
2. *Settings → Secrets and variables → Actions → Variables*:
   `VITE_SUPABASE_URL` = `https://<ref>.supabase.co`, `VITE_SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_…`
   (javni vrednosti, zato *Variables*, ne *Secrets*).
3. Push na `main` → workflow *Objava na GitHub Pages* (lint, typecheck, testi, build, preiskava skrivnosti, objava).

Aplikacija uporablja relativne poti in hash router, zato deluje pod katerokoli podmapo.

## Varnostne kopije

Dnevni `pg_dump` teče v **ločenem zasebnem repu** (predloga v [`backup-repo/`](backup-repo/README.md)) in je hkrati keep-alive.
Obnovitev: [`docs/obnovitev.md`](docs/obnovitev.md).
