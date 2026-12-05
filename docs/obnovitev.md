# Obnovitev iz varnostne kopije

Kopije nastajajo v **zasebnem** repu (predloga: `backup-repo/`). Vsak dan je mapa
`backups/daily/YYYY-MM-DD/` z `data.sql.gz` (podatki sheme `public`), `schema.sql.gz` (samo za referenco) in `counts.txt`.

Postopek je samodejno preizkušen na izmišljenih podatkih: `supabase/tests/restore.test.ts`
(isti `pg_dump` parametri, prazna baza z migracijami, nov ID uporabnika, enako število vrstic, RLS deluje).

## Kaj potrebuješ

- `psql` 17 (npr. iz PostgreSQL namestitve ali Dockerja; na Supabase je PostgreSQL 17)
- povezavo do ciljne baze (Supabase → *Connect* → *Session pooler*), nikoli je ne shrani v repo
- kopijo `data.sql.gz` in njen `counts.txt`

## 1. Prazna baza z migracijami

Nov projekt (ali obstoječ, a prazen):

```bash
npx supabase@latest link --project-ref <novi-ref>
npx supabase@latest db push          # požene supabase/migrations/*.sql
```

Brez CLI: vsebino vsake datoteke iz `supabase/migrations/` po vrsti zaženi v *SQL Editorju*.
Nato nastavi Auth kot v README (registracije izklopljene).

## 2. Račun

*Authentication → Users → Add user → Create new user*: `<ime>@watchlater.invalid`, geslo, **Auto Confirm User**.
Kopiraj njegov **User UID** (nov račun ima drug ID kot stari).

Stari ID je v `counts.txt` iste kopije (vrstica `owner=…`).

## 3. Zamenjava ID-ja in nalaganje

```bash
OLD=<stari-uid>; NEW=<novi-uid>
zcat data.sql.gz | sed "s/$OLD/$NEW/g" > restore.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 \
  -c "set session_replication_role = replica" \
  -f restore.sql
rm restore.sql
```

- `-1` = vse v eni transakciji: ob napaki se ne zapiše nič.
- `session_replication_role = replica` izklopi preverjanje tujih ključev in sprožilcev med nalaganjem
  (tabela `imports` se sklicuje sama nase, zato vrstni red ni vedno pravi). Po nalaganju so ključi spet dosledni.

## 4. Preverjanje

```sql
select 'videos=' || count(*) from public.videos;
select 'imports=' || count(*) from public.imports;
-- noben video ne kaže na neobstoječ uvoz
select count(*) from public.videos v
  left join public.imports i on i.owner_id = v.owner_id and i.id = v.first_seen_import
  where v.first_seen_import is not null and i.id is null;   -- mora biti 0
```

Številki primerjaj s `counts.txt`. Nato se prijavi v aplikacijo in preveri, da so videi vidni.

## Obnovitev v bazo, ki že ima podatke

Ne nalagaj čez obstoječe podatke (podvojeni ključi → celotna transakcija se zavrne, kar je varno, a nič ne obnovi).
Najprej naredi svežo kopijo (*Actions → Varnostna kopija → Run workflow*), nato bazo izprazni z
`truncate public.reconciliations, public.cleanup_runs, public.action_log, public.saved_views, public.import_changes, public.import_items, public.videos, public.imports;`
in ponovi korak 3. Brisanje videov sicer blokira sprožilec; `truncate` ga ne sproži.

## Kopija iz aplikacije (JSON)

*Nastavitve → Varnostna kopija* prenese celotno stanje računa kot JSON (`watchlater-hub-backup-*.json`, format
`watchlater-hub-backup` različica 1: uvozi, videi, spremembe uvozov, pogledi, zgodovina dejanj, načrti, poročila;
`import_items` so začasni in niso vključeni). Datoteka vsebuje osebne podatke — ne v javni repo (`.gitignore` jo izključi).

*Obnovi iz kopije …* najprej pokaže primerjavo števila vrstic (zdaj / iz kopije):
- **prazen račun:** obnovi vse, stanje je enako kot ob kopiji (tudi `version`);
- **račun s podatki:** gumb »Zamenjaj« se odklene šele, ko v istem oknu preneseš kopijo trenutnega stanja in označiš,
  da razumeš zamenjavo. RPC `restore_backup(p_mode => 'replace')` v eni transakciji izbriše in naloži; če kaj ne uspe, ostane staro stanje.

Preizkušeno: `supabase/tests/rpc.test.ts` (prazna baza in zamenjava → enako stanje) in v brskalniku (mock, 5.300 videov).
