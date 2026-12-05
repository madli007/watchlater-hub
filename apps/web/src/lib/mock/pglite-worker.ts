/// <reference lib="webworker" />
import { PGlite } from '@electric-sql/pglite';
import { worker } from '@electric-sql/pglite/worker';
import { MIGRATION_SQL, MOCK_EMAIL, MOCK_USER_ID, SCHEMA_HASH, STUB_SQL } from './schema';

/**
 * One PGlite shared by all tabs (the leader tab runs it, persisted in IndexedDB).
 * This is what lets the browser test two tabs editing the same data.
 */
void worker({
  async init() {
    const db = new PGlite(`idb://wlh-mock-${SCHEMA_HASH}`);
    await db.waitReady;
    const ready = await db.query<{ ok: boolean }>(`select to_regclass('public.videos') is not null as ok`);
    if (!ready.rows[0]?.ok) {
      await db.exec(STUB_SQL);
      for (const sql of MIGRATION_SQL) await db.exec(sql);
      await db.query('insert into auth.users (id, email) values ($1, $2) on conflict do nothing', [MOCK_USER_ID, MOCK_EMAIL]);
    }
    return db;
  },
});
