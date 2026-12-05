# Watch Later Hub — varnostne kopije (predloga)

Ta mapa je **predloga za ločen ZASEBEN repozitorij** (npr. `watchlater-hub-backups`).
V javnem repu aplikacije se ne izvaja: datoteke in artefakti javnega repa so dostopni vsem.

## Namestitev

1. Na GitHubu ustvari **zaseben** repo, npr. `watchlater-hub-backups`.
2. Vanj prekopiraj vsebino te mape (`.github/`, `scripts/`, `README.md`) in pushaj.
3. *Settings → Secrets and variables → Actions*:
   - **Secret** `SUPABASE_DB_URL`: Supabase → *Connect* → **Session pooler** (IPv4; neposredna povezava je samo IPv6 in na GitHub Actions ne deluje), z geslom baze:
     `postgresql://postgres.<ref>:<geslo>@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`
   - **Variable** `SUPABASE_URL`: `https://<ref>.supabase.co`
   - **Variable** `SUPABASE_PUBLISHABLE_KEY`: publishable ključ (za keep-alive)
4. *Actions → Varnostna kopija → Run workflow* in preveri, da je v `backups/daily/<datum>/` nastal `data.sql.gz`.

## Kaj dela

- vsak dan ob 03:17 UTC: `pg_dump` sheme (`public`, `private`) in podatkov (`public`) → `backups/daily/YYYY-MM-DD/`
- prvi dan v mesecu še kopija v `backups/monthly/YYYY-MM/`
- obdrži 30 dnevnih in 12 mesečnih kopij (`scripts/prune.sh`)
- isti zagon je **keep-alive** (brezplačen projekt se po ~7 dneh neaktivnosti ustavi)

GitHub ustavi načrtovane workflowe v repu brez aktivnosti 60 dni — ker ta workflow vsak dan commita, repo ostane aktiven.

Obnovitev: glej `docs/obnovitev.md` v repu aplikacije.
