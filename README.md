# Watch Later Hub

Zasebno orodje za pospravljanje ogromnega YouTube *Watch Later* seznama: export s skripto → uvoz s pregledom →
odločanje (obdrži / mogoče / izbriši) → načrt brisanja → potrditev.

- Spletna aplikacija: Vite + React + TypeScript na **GitHub Pages** (PWA, deluje tudi na telefonu)
- Baza in prijava: **Supabase** (Postgres + RLS), registracije izklopljene, en sam račun
- Načrt: [`docs/nacrt.md`](docs/nacrt.md), napredek: [`PROGRESS.md`](PROGRESS.md), prompti: [`prompts/`](prompts/README.md)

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
| `npm run build` | build v `apps/web/dist` |
| `npm test` | enotni testi (domena, spletna aplikacija) |
| `npm run test:db` | testi dostopa, RPC in obnovitve na PGlite (Postgres v npm, brez Dockerja) |
| `npm run lint`, `npm run typecheck` | ESLint, TypeScript |
| `npm run check` | vse zgoraj |

## Nastavitev Supabase (enkrat)

Projekt: `watchlater-hub` (eu-central-1). Migracije so v `supabase/migrations/`; vsako novo namesti po vrsti (*SQL Editor* ali konektor), preden objaviš kodo, ki jo potrebuje.

1. *Authentication → Sign In / Providers*: **Allow new users to sign up = off**; *Email*: **Confirm email = off**.
2. *Authentication → Sign In / Providers → Email* (klik na ponudnika Email): *Minimum password length* = **16**, *Password requirements* = male + velike črke + številke → *Save*.
3. *Authentication → Users → Add user → Create new user*: e-naslov `<ime>@watchlater.invalid`
   (npr. `matej@watchlater.invalid`), dolgo geslo, **Auto Confirm User**. V aplikaciji vpišeš samo `<ime>`.
   Domena `.invalid` je rezervirana (RFC 2606) in ne more prejemati pošte. Če je Supabase ne sprejme,
   uporabi `<ime>@watchlater.test` in spremeni `LOGIN_EMAIL_DOMAIN` v `packages/domain/src/auth.ts`.
4. *URL Configuration*: Site URL = naslov na GitHub Pages.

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
