# Watch Later Hub — predlog rewrita (GitHub Pages + Supabase)

> Stanje pregledano 22. 11. 2026. Pregledano: `D:\Git\youtube-watchlater-hub` (trenutni ChatGPT Site) in `D:\Git\youtube-watchlater-toolbox` (stara statična aplikacija + Tampermonkey skripta `youtube-watchlater-toolbox.user.js` v0.9.0).

**Sprejete odločitve:**
- Brez neuradnih YouTube API-jev (InnerTube ipd.) — skripta ostane pri branju DOM-a.
- Brez Google API-jev (YouTube Data API) — vse metapodatke daje userscript.
- **Brez 2FA** — prijava je samo uporabniško ime + geslo (odločitev 5. 12. 2026; prej TOTP).
- **Telefon je podprt** že v prvi verziji (responsive + PWA, mobilni triage).
- **Brez migracije podatkov** — v trenutnem hubu ni odločitev, začne se s svežim exportom. Legacy/workspace import ni potreben.
- **Moderna stran** — glej poglavje 5.5.

---

## 1. Kaj projekt sploh dela

Zasebno orodje za **pospravljanje ogromnega YouTube Watch Later seznama** (več tisoč videov). Cikel je:

```text
Tampermonkey: export WL (JSON)  →  Hub: import s previewem in diffom
→  Triage (keep / maybe / delete, tagi, opombe, zaščita)
→  cleanup export (seznam za brisanje)  →  Tampermonkey: briše na YouTubu (klikanje menijev)
→  reconciliation report  →  Hub: potrdi, kaj je res izbrisano
```

Trenutni hub ima:

| Pogled | Kaj dela |
|---|---|
| **Triage** | seznam z obsežnimi filtri (status, kanal, tag, trajanje, starost, ogledi, dostopnost, badge, opomba, import state), saved views, bulk akcije, bližnjice, iframe preview |
| **Channel Insights** | KPI-ji, matrika kanal × starost, velocity, cohort/survival analitika, throughput, rast kanalov |
| **Series & Groups** | deterministično grupiranje serij (S01E02, 2x12 …), duplikati/reuploadi čez kanale, merge/split/alias, "keep earliest only" |
| **Plans** | trajne gledalne vrste s časovnim budgetom, watched/skipped |
| **Quality** | nedostopni videi, manjkajoči metapodatki, sumljive spremembe kanala, osiroteli popravki |
| **Ostalo** | pravila (keyword/channel/tag) s previewem ob importu, focus sessions, cleanup score z razlogi, action history + undo, backup/restore, legacy workspace import |

Tehnično: vinext (Next.js na Vite) → Cloudflare Worker + D1 (SQLite) prek Drizzle, prijava prek ChatGPT headerjev (`oai-authenticated-user-*`). ~20 tabel, 9 API route-ov.

### Opažanja o trenutni kodi (zakaj se rewrite splača)

- `app/page.tsx` je en sam client komponent z zelo dolgimi, zgoščenimi vrsticami; domenska logika (`lib/domain/*.mjs`) je napisana kot "minified" one-linerji → težko berljivo in vzdrževati.
- Vezava na ChatGPT Sites (auth headerji, `.openai/hosting.json`, `@openai/sites-vite-plugin`) — brez te platforme aplikacija ne teče.
- **Bug v podatkih:** `uploaded` se shrani kot relativni niz ("5 years ago") in se starost računa proti `Date.now()`. Starost je točna samo na dan exporta, potem "zamrzne" do naslednjega importa. Pravilno: ob importu pretvoriti v približen datum (`exportedAt − starost`).
- `channelKey` temelji na URL-ju kanala (handle `@ime`), ki se lahko spremeni → "sumljive spremembe kanala". Stabilen ključ je `UC…` channel ID.
- Veliko funkcij je dobrih in premišljenih (preview pred vsako spremembo, zaščita keep/maybe, reconciliation kot vir resnice) — **to filozofijo je treba ohraniti**, prepisati pa izvedbo.

---

## 2. Je Supabase primeren? — Da.

| Zahteva | Supabase |
|---|---|
| Relacijski podatki (videi, importi, članstva, pravila, plani) | Postgres — boljši od D1 (jsonb, `text[]`, enumi, `timestamptz`, trigram iskanje, transakcijske funkcije) |
| Velikost (≈5–20k videov + zgodovina importov) | daleč pod 500 MB free limita |
| Prijava samo zame | Supabase Auth + izklop registracij |
| Zaklep podatkov | Row Level Security (RLS) na vsaki tabeli |
| Atomični import | RPC funkcija v Postgresu (ena transakcija) |
| Strežniška logika brez lastnega serverja | Edge Functions (ingest iz userscripta, YouTube API) |

**Pasti, ki jih je treba vedeti vnaprej:**

1. **Free projekt se po ~7 dneh neaktivnosti pavzira.** Rešitev: GitHub Action cron (npr. vsak dan), ki naredi en lahek query — hkrati lahko dela backup (glej spodaj).
2. **Na free planu ni backupov, na katere bi se lahko zanesel.** Rešitev: nočni GitHub Action → `pg_dump` ali JSON export → shrani v **zaseben** repo / artifact. Plus v aplikaciji gumb "Download backup".
3. Anon (publishable) ključ je v frontend kodi **javen po definiciji** — to je OK, varnost je v RLS. `service_role` ključ **nikoli** ne sme v frontend ali v repo.

Alternativa, če bi kdaj hotel še ožji zaklep: Cloudflare Pages + Cloudflare Access (zaklene že dostop do strani). Za ta primer ni potrebno — GitHub Pages + Supabase RLS je dovolj.

---

## 3. Zaklep: da se nihče drug ne more prijaviti, videti ali brisati

GitHub Pages je javen: kdorkoli lahko odpre stran in prebere JS. To ni problem, dokler **baza sama zavrača vse, kar ni tvoja seja**. Plasti zaščite:

### 3.1 Prijava

1. **Izklopi registracije** v Supabase (Authentication → Sign In / Providers → "Allow new users to sign up" = off). Svoj račun ustvariš ročno v dashboardu. Gumba "Sign up" v aplikaciji sploh ni.
2. **Username + password:** Supabase Auth dela z emailom, zato "username" preslikaš v fiktiven email, npr. `matej` → `matej@watchlater.invalid` (račun ustvariš ročno, potrditev emaila ni potrebna). V UI vpišeš samo username.
3. **Brez 2FA** (odločitev 5. 12. 2026). Zato dolgo naključno geslo iz upravljalnika gesel in višja minimalna dolžina gesla v nastavitvah Auth. Na telefonu je seja shranjena.
4. Opcijsko: **CAPTCHA na loginu** (Supabase podpira hCaptcha / Cloudflare Turnstile) proti ugibanju gesel; Supabase ima tudi vgrajen rate limit za auth.

### 3.2 Baza (najpomembnejše)

- RLS **vklopljen na vseh tabelah**, brez politik za `anon` → anonimni klic ne dobi ničesar.
- Vsaka tabela ima `owner_id uuid default auth.uid()`, politika `owner_id = auth.uid()`.
- Politika (brez MFA nivoja, ker 2FA ni):

```sql
create policy "owner only" on videos
  for select to authenticated
  using (owner_id = auth.uid());
```

### 3.3 Zaščita pred brisanjem (tudi lastnimi napakami)

- Nad `videos` **ni `DELETE` pravice** za `authenticated` (`revoke delete on videos from authenticated`). Videi se samo označijo (`present = false`, `archived_at`), nikoli fizično brišejo iz aplikacije.
- Bulk spremembe gredo **samo prek RPC funkcij** (`apply_decisions`, `commit_import`, `undo_action`), ki zapišejo `action_log` z before/after — vse je mogoče razveljaviti.
- Nočni backup (3.2 zgoraj) kot zadnja varnostna mreža.

### 3.4 Ostalo

- Seja: kratka veljavnost access tokena (privzeto 1 h) + refresh; gumb "Sign out everywhere".
- Ne objavljaj osebnih exportov v repo (`.gitignore` kot v toolboxu).
- Repo je lahko javen (koda ni skrivnost), podatki pa nikoli niso v njem.

---

## 4. Predlagana arhitektura

```text
GitHub Pages (statični SPA)                Supabase
┌──────────────────────────┐     HTTPS    ┌─────────────────────────────────┐
│ Vite + React + TS         │ ───────────▶ │ Auth (password, no signup)      │
│ supabase-js (anon key)    │              │ Postgres + RLS                  │
│ domain/ (čiste TS funkc.) │              │ RPC: commit_import, apply_*,    │
│ PWA (desktop + telefon)   │              │      undo_action, ...           │
└──────────────────────────┘              │ Edge Functions:                 │
          ▲                                │   ingest (userscript → staging) │
Tampermonkey userscript ─── ingest token ─▶│   cleanup-plan (read approved)  │
(na youtube.com)                           └─────────────────────────────────┘
GitHub Actions: build+deploy Pages · nočni backup · keep-alive ping
```

### Stack

- **Vite + React + TypeScript** (brez Next/SSR — GitHub Pages je čist statični hosting).
- **TanStack Router ali hash router** (GH Pages nima SPA fallbacka; alternativa je trik s `404.html`).
- **TanStack Query** za podatke, **TanStack Virtual** za seznam 5k+ videov.
- **Tailwind + shadcn/ui + Motion** (moderen UI, glej 5.5).
- **zod** za validacijo import formatov (namesto ročnih `normalize*`).
- **Vitest** za domensko logiko (obstoječe teste prenesti kot specifikacijo).
- **Supabase CLI** za migracije (`supabase/migrations/*.sql`) in lokalni razvoj.

### Struktura repozitorija

```text
apps/web/            SPA (GitHub Pages)
packages/domain/     čiste funkcije: parse, diff, grouping, rules, scoring, analytics (+ testi)
packages/userscript/ Tampermonkey skripta (build z vite-plugin-monkey), deli domain/schema
supabase/migrations/ SQL shema, RLS, RPC funkcije
supabase/functions/  ingest, cleanup-plan
.github/workflows/   deploy-pages.yml, backup.yml, keepalive.yml
```

Ključna ideja: **`packages/domain` deli isti TypeScript tip/zod shemo exporta med userscriptom in hubom** — ni več dveh ločenih interpretacij formata.

### Podatkovni model (poenostavljen, Postgres)

```text
videos            video_id PK, owner_id, title, channel_id (UC…), channel_name, channel_handle,
                  duration_s, published_at_approx (date),
                  view_count, thumbnail_url, is_unavailable, watch_progress_pct,
                  decision enum, protected bool, tags text[], rule_tags text[], note,
                  present bool, first_seen_import, last_seen_import, updated_at
imports           id, source (userscript|file|legacy), status (pending|committed|rejected),
                  exported_at, script_version, reported_total, counts…, warnings jsonb
import_items      import_id, video_id, position, raw jsonb (samo za pending)
import_changes    import_id, video_id, change_type, fields jsonb
rules             id, kind, config jsonb, mode (suggest|apply_undecided|always), priority, enabled
saved_views       id, name, filters jsonb, is_default
group_overrides   id, kind (merge|split|alias|exclude), payload jsonb
plans / plan_items
focus_sessions / focus_items
cleanup_runs      id, status (draft|approved|executing|reconciled), video_ids, created_at
reconciliations   id, cleanup_run_id, confirmed_removed[], still_present[], protected_missing[]
action_log        id, action, payload jsonb (before/after), created_at, undone_at
ingest_tokens     id, hash, scope, last_used_at, revoked_at
```

Opombe:
- `published_at_approx` se izračuna **ob importu** iz `exportedAt − relativna starost` → odpravi "zamrznjeno starost".
- Import diff in preview lahko še naprej računa odjemalec (domain paket), **commit** pa je ena RPC transakcija z optimistic checkom: "baseline import mora biti še vedno trenutni", sicer zavrni (to ima tudi zdajšnja koda).
- Statistike (insights, analytics) najprej računaj na odjemalcu iz enega fetcha vseh videov (~5k vrstic je malo). Če kdaj postane počasno → Postgres view / materialized view.

---

## 5. Featureji

### 5.1 MVP — kar mora biti v prvi verziji (bistveno)

1. Prijava (username + geslo), RLS, backup.
2. **Import s previewem in diffom** (novi / odstranjeni / spremenjeni / ohranjene odločitve, opozorila ob >35 % izginotja).
3. **Backup/restore** v lastnem formatu (JSON celotnega stanja) — legacy import iz starega huba ni potreben.
4. **Triage**: virtualiziran seznam, keep/maybe/delete/undecided, tagi, opombe, zaščita, bližnjice na tipkovnici, bulk akcije, filtri, saved views.
5. **Telefon od začetka** (glej 5.4): responsive layout, PWA, mobilni "en video naenkrat" triage s swipe gestami.
6. **Latest import inbox** ("novo od zadnjega importa, neodločeno") — najpogostejši vsakodnevni workflow.
7. **Cleanup plan → reconciliation** (zaenkrat lahko še prek datotek).
8. **Action log + undo**.

### 5.2 Faza 2 — prenos ostalih obstoječih funkcij

- Pravila s previewem ob importu (z načini `suggest` / `apply to undecided` / `always`, prioriteto in prikazom konfliktov).
- Series & Groups (grouping logika se prenese skoraj 1:1, samo berljivo napisana + testi).
- Channel Insights + velocity/cohort analitika.
- Plans, focus mode, cleanup score z razlogi, data quality.

**Izvedeno v promptu 04 — odstopanja od načrta in starega huba:**
- Pravila se ovrednotijo v brskalniku; strežnik preveri revizijo pravil in znova preveri, da pravilo ne odloči zaščitenega ali
  ročno odločenega videa (`videos.decision_source`). Izid ob uvozu se zapiše v isti transakciji kot uvoz.
- Ključne besede: cele besede in fraze (`beseda*` = začetek besede) namesto podnizov.
- Ponovno naložen video na drugem kanalu: enak naslov **in** enaka dolžina (±3 s). »Najzgodnejši/najnovejši« brez epizod po datumu objave.
- »Focus mode« je »Kaj gledam danes« v Planih (proračun časa); ocena čiščenja je le predlog in nikoli ne odloči sama.
- Statistika je izračunana na odjemalcu (ročni grafi brez knjižnice); dnevna aktivnost pride iz `get_activity`.

### 5.3 Nove ali izboljšane funkcije (priporočila)

**Najbolj koristne:**

1. **Neposredna sinhronizacija userscript ↔ hub (brez datotek).**
   - Userscript pošlje export na Edge Function `ingest` z **ločenim ingest tokenom** (omejen scope: lahko samo ustvari `pending` import, ne more brati ali brisati ničesar). V hubu se prikaže "Nov import čaka na pregled".
   - Obratno: userscript z istim tokenom prebere **odobren** cleanup plan (`cleanup-plan` funkcija) in pošlje reconciliation nazaj.
   - Konec prenašanja `watchlater_*.json` datotek sem in tja; preview/potrditev ostaneta v hubu.
2. **Pravilna starost videov** (`published_at_approx`, izračunana ob importu iz `exportedAt`). Ker ni API-ja, je natančnost toliko, kot jo pokaže YouTube ("5 years ago" ≈ ±6 mesecev) — za filtre in analitiko je to dovolj; ob vsakem novem importu se vrednost osveži in natančnost pri mlajših videih raste.
3. **Watch progress**: YouTube v seznamu prikaže rdečo vrstico že ogledanega dela. Userscript naj izvozi `% ogledano` → v hubu filter "že (skoraj) ogledano" → očitni kandidati za delete. (Za čisto ogledane ima YouTube v WL meniju tudi vgrajen "Remove watched videos".)
4. **"Odpri plan na YouTubu"**: iz plana generiraj povezavo `https://www.youtube.com/watch_videos?video_ids=id1,id2,…` (do ~50 ID-jev), ki odpre začasno playlisto. To ni API, ampak navadna povezava — če jo YouTube kdaj ukine, ostane fallback "odpri naslednji video".
5. **Hiter full-text search** (Postgres `pg_trgm` ali kar na odjemalcu) po naslovu, kanalu, opombah, tagih.

**Manjše izboljšave:**

- Validacija popolnosti exporta: primerjaj število exportanih videov s številom v glavi playliste (glej 6.1).
- Kanal kot entiteta (`UC…` ID) → konec "sumljivih sprememb kanala" ob spremembi handla.
- Group akcije `keep newest only` / `keep most viewed only` (stari toolbox jih je imel).
- Preview dialog z odločitvijo + "next" brez zapiranja; shranjen playback timestamp.
- "Time to zero": ob trenutni hitrosti odločanja/brisanja kdaj bo backlog pod X ur.
- Temna tema, export plana kot Markdown.

**Česa ne bi delal** (se strinjam z obstoječim `docs/feature-predlogi.md`): brisanja na YouTubu direktno iz huba, obveznega AI-ja, offline replike baze, gamificationa. Po odločitvi tudi ne: neuradnih YouTube API-jev in Google API-jev.

### 5.4 Telefon

Hub je PWA ("Add to Home screen"), en codebase za desktop in telefon.

- **Mobilni triage**: kartica z enim videom (thumbnail, naslov, kanal, trajanje, starost, tagi). Swipe desno = keep, levo = delete, gor = maybe; spodaj gumbi za iste akcije (swipe ni edini način). Takojšen **Undo** toast po vsaki odločitvi.
- Izbira vira za sejo: "novo iz zadnjega importa", "najstarejši neodločeni", kanal, saved view, skupina — to je isti focus mode kot na desktopu, samo z mobilnim UI-jem.
- Tap na thumbnail odpre video v YouTube aplikaciji (navaden `youtube.com/watch?v=` link), po vrnitvi si na istem mestu.
- Seznamski pogled na telefonu: kompaktne vrstice, filtri v spodnjem panelu (bottom sheet), bulk izbira z dolgim pritiskom.
- Insights na telefonu poenostavljeni (KPI-ji + top kanali), matrika kanal × starost samo na desktopu.
- Plan pogled: "kaj gledam danes" z označevanjem watched/skipped.
- Offline: ni zahtevan (zavestno brez lokalne replike baze); ob izgubi povezave jasno sporočilo in odločitve, ki niso shranjene, se ne izgubijo tiho (čakalna vrsta v pomnilniku + retry).
- Tehnično: `vite-plugin-pwa` (manifest + service worker samo za statične datoteke), `@use-gesture/react` ali lasten pointer handler za swipe, Tailwind breakpointi; testiranje z mobilnim viewportom.

### 5.5 Moderen izgled in občutek

Cilj: občutek "prave aplikacije" (kot Linear, Raycast, Things), ne admin tabele.

**Osnova**
- **shadcn/ui** (Radix primitivi + Tailwind) — moderni, dostopni gradniki (dialogi, dropdowni, command palette, toasti), koda je v repozitoriju in jo lahko prilagodiš.
- **Motion** (Framer Motion) za animacije: swipe kartice, prehodi med pogledi, odločitev "odleti" iz seznama.
- **lucide-react** ikone, font **Inter** ali **Geist** (že uporabljen v trenutnem projektu).
- Temna in svetla tema (privzeto po sistemu), en akcentni barvni ton; keep/maybe/delete z doslednimi barvami (zelena / rumena / rdeča) po vsej aplikaciji.

**Postavitev (desktop)**
- Levo ozek sidebar: Inbox, Triage, Groups, Plans, Insights, Quality + saved views kot podmeni.
- Sredina: seznam z velikimi thumbnaili ali kompaktnimi vrsticami (preklop gostote).
- Desno: detail panel izbranega videa (preview, tagi, opomba, skupina, zgodovina) — brez odpiranja dialogov.
- **Command palette (Ctrl+K)**: iskanje videov/kanalov, preklop pogledov, akcije ("Mark all from channel X as maybe").
- Tipkovnica: `j/k` premik, `1/2/3` keep/maybe/delete, `p` preview, `z` undo, `?` seznam bližnjic.

**Občutek hitrosti**
- **Optimistični updati**: odločitev se v UI pokaže takoj, shranjevanje teče v ozadju (TanStack Query), ob napaki se vrne nazaj z obvestilom.
- Skeleton loaderji namesto spinnerjev, virtualiziran seznam (gladko pri 5.000+ videih).
- Toast z **Undo** po vsaki (bulk) akciji namesto "Are you sure?" dialogov — potrditev samo pri res destruktivnih stvareh (cleanup plan).

**Prazna in posebna stanja**
- Prvi zagon: jasen onboarding "1. namesti userscript → 2. pošlji export → 3. začni triage".
- Inbox zero: prijazno stanje "Vse novo je pregledano" + statistika seje.
- Insights: čisti grafi (Recharts ali visx), heatmapa kanal × starost.

---

## 6. Tampermonkey skripta — kako izboljšati export

Trenutna skripta (`youtube-watchlater-toolbox.user.js`, ~2100 vrstic) dela tako: scrolla dno strani v intervalu 1,2 s, dokler se število vrstic 3× ne spremeni, nato iz DOM-a (`ytd-playlist-video-renderer`) bere naslov, kanal, trajanje (tekst), metadata vrstico (ogledi/starost kot lokaliziran tekst, ročni regexi za SLO/EN), thumbnail. Brisanje: za vsak video odpre meni ⋮ in klikne "Remove from Watch later" (z dobrimi varovalkami: preverjanje ID-ja, typed `DELETE <n>`, pause/resume, backup pred brisanjem, reconciliation).

Varnostni del je dober. Izboljšave so predvsem pri **zbiranju podatkov**:

### 6.1 Ostani pri DOM-u, ampak ga beri bolje

Skripta še naprej scrolla in bere vidno stran (brez neuradnih API-jev). Izboljšave znotraj tega:

- **Channel ID iz DOM-a:** link kanala je včasih `/channel/UC…`, včasih `/@handle`. Shrani oboje, kar je na voljo (`channelHandle`, `channelId`), hub pa naj kanal identificira po ID-ju, ko ga enkrat pozna, in handle obravnava kot alias → manj lažnih "sprememb kanala".
- **Watch progress iz DOM-a:** rdeča vrstica na thumbnailu (`ytd-thumbnail-overlay-resume-playback-renderer #progress`) ima širino v `%` → izvozi `watchProgressPct`.
- **Trajanje:** "LIVE", "PREMIERE", "SHORTS" ipd. obravnavaj kot posebne vrednosti, ne kot 0 s.
- **Jezik:** namesto rastočega seznama regexov za SLO/EN prepoznaj jezik iz `document.documentElement.lang` in uporabi tabelo enot po jeziku (en, sl). Neznan jezik → shrani surovo besedilo in opozori, hub pa ga ne razčlenjuje na slepo.
- **Selektorji na enem mestu** z verzijo in samodejnim "health checkom" ob zagonu: če ključni selektor (naslov, kanal, trajanje) ne najde ničesar na prvih 10 vrsticah, skripta to takoj pove, namesto da izvozi prazna polja.

### 6.2 Zanesljivejše nalaganje in kontrola popolnosti

- Iz glave playliste preberi skupno število ("1.234 videos") in ga primerjaj s številom exportanih. Če manjka >1 % → jasno opozorilo; `reportedTotal` pošlji tudi v hub, da to preveri še preview.
- Upoštevaj "X unavailable videos are hidden" (YouTube skrije nedostopne videe; ponudi gumb, ki jih prikaže, preden začneš export).
- Ustavitveni pogoj: namesto "3× brez spremembe po 1,2 s" čakaj, dokler **ni več `ytd-continuation-item-renderer`** (YouTubov element za "naloži še") in je število stabilno; časovna meja naj se prilagaja (daljše čakanje, če se je zadnja serija nalagala počasi).
- Nalaganje z `scrollIntoView` na continuation element namesto `scrollTo(dno)` — bolj zanesljivo sproži nalaganje.
- Gumb **Stop** in prikaz napredka "1.850 / 4.821".
- Pri zelo dolgih seznamih se stran zaradi tisočih DOM elementov upočasni; skripta naj podatke zbira sproti v `Map` (po `videoId`), da ji ni treba na koncu še enkrat prebrati celotnega DOM-a.

### 6.3 Format exporta v2

```json
{
  "schemaVersion": 2,
  "exportedAt": "2026-11-22T18:00:00Z",
  "source": { "script": "wl-toolbox", "version": "1.0.0", "method": "dom", "locale": "sl" },
  "reportedTotal": 4821,
  "hiddenUnavailable": 12,
  "videos": [{
    "videoId": "…", "position": 1,
    "title": "…", "channelId": "UC… ali null", "channelName": "…", "channelHandle": "@…",
    "durationSeconds": 1529, "publishedText": "pred 5 leti", "publishedAtApprox": "2021-11-22",
    "viewsText": "1,2 tis. ogledov", "viewCount": 1200, "watchProgressPct": 85,
    "isUnavailable": false, "badges": []
  }]
}
```

Odstrani odvečna polja (`searchText`, `embedUrl`, `cleanUrl`, `metadataText` …) — hub jih izračuna sam. Surova besedila (`publishedText`, `viewsText`) ostanejo zraven, da lahko hub kasneje izboljša razčlenjevanje brez novega exporta. Hub naj še vedno sprejme v1 (backward compatible).

### 6.4 Neposredni upload v hub

- Gumb **"Send to Hub"** poleg "Download JSON": `GM_xmlhttpRequest` na Supabase Edge Function `ingest` z ingest tokenom, shranjenim v `GM_setValue` (vpišeš ga enkrat v nastavitvah skripte).
- Potrebuje `@grant GM_xmlhttpRequest`, `@grant GM_setValue/GM_getValue` in `@connect <project>.supabase.co`.
- Token se da v hubu kadarkoli preklicati; zmore samo "oddaj pending import" in "preberi odobren cleanup plan / oddaj reconciliation".
- Datotečni export ostane kot backup možnost.

### 6.5 Brisanje

- Obstoječe klikanje menija je počasno, a **varno in dokazano** — naj ostane privzeto.
- Cleanup plan naj skripta **povleče iz huba** (samo `approved` plan), ne iz ročno izbrane datoteke → manj možnosti, da pobrišeš napačen seznam.
- Za ogledane videe: najprej uporabi YouTubov vgrajen "Remove watched videos" (v meniju ⋮ Watch Later seznama) — en klik namesto stotih.
- Ocena trajanja pred startom ("312 videov × 2,5 s ≈ 13 min") in prikaz preostalega časa med izvajanjem.
- Ob napaki na posameznem videu: samodejen en ponovni poskus po kratki pavzi, šele nato zapis kot failure.

**Da ne izgleda kot bot** (namenoma počasi in "človeško"):
- Naključen razmik med brisanji (npr. 2,5–6 s namesto fiksnih 2,5 s) in daljša pavza vsakih 30–50 videov (1–3 min).
- **Dnevni limit** brisanj (privzeto npr. 300/dan); večji cleanup se razdeli na več dni, skripta sama nadaljuje naslednji dan.
- Takojšnja ustavitev, če YouTube pokaže CAPTCHA, "unusual traffic", napako ali se meni ne odzove — brez ponovnih poskusov, samo pavza in obvestilo.
- Pred brisanjem uporabi YouTubov "Remove watched videos" (ena uradna akcija) — manj klikov skripte.
- Export: normalno scrollanje z naravnimi pavzami; ni ga treba delati pogosteje kot enkrat na nekaj dni.

### 6.6 Struktura in vzdrževanje skripte

- Razdeli na module (`extract`, `load`, `export`, `execute`, `reconcile`, `ui`) in builda z **vite-plugin-monkey** v en `.user.js`; deli zod shemo z `packages/domain`.
- `@match https://www.youtube.com/playlist?list=WL*` namesto zastarelega `@include`.
- `@updateURL` / `@downloadURL` na GitHub Pages (ali Releases) → Tampermonkey sam posodablja.
- Testi s shranjenimi HTML primeri Watch Later strani (fixture, brez osebnih podatkov), da takoj vidiš, ko YouTube kaj spremeni.

---

## 7. Plan izvedbe

| Faza | Vsebina | Rezultat |
|---|---|---|
| **0. Priprava** | Supabase projekt, izklop signupa, račun, migracije z RLS, GH Actions (deploy, backup, keep-alive) | prazna, zaklenjena aplikacija na GH Pages |
| **1. Jedro** | `packages/domain` (prenos + testi), design sistem (shadcn/ui, teme), import s previewem, Triage (desktop + mobilni swipe), PWA, saved views, action log/undo | zamenjava za vsakodnevno delo na računalniku in telefonu, začne se s svežim exportom |
| **2. Zanka z YouTubom** | userscript v2 (izboljšan DOM export, kontrola popolnosti, watch progress, format v2), ingest + cleanup-plan Edge Functions, reconciliation | konec ročnega prenašanja datotek |
| **3. Ostali obstoječi featureji** | pravila, groups, insights, plans, focus, quality (vse tudi v mobilni različici, kjer je smiselno) | paritete s trenutnim hubom |
| **4. Nove stvari** | filter "že ogledano", "odpri plan na YouTubu", time-to-zero, search | dodana vrednost |

**Migracija podatkov:** ni potrebna — v starem hubu ni odločitev. Nov hub začne s svežim exportom iz userscripta; stari hub se lahko ugasne, ko nov deluje.

---

## 8. Odprta vprašanja zate

Trenutno ni odprtih vprašanj.

Odgovorjeno: telefon da (od faze 1), brez neuradnih API-jev (DOM), brez Google API-jev, brez 2FA (prej TOTP), brez migracije (svež export), moderen UI, skripta namenoma počasna in "človeška" (naključni razmiki, dnevni limit).
