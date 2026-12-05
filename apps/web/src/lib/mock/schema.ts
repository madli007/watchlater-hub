import { hash64 } from '@wlh/domain';
import stub from '../../../../../supabase/tests/supabase-stub.sql?raw';

/** The real migrations, in order. The mock runs exactly the SQL the Supabase project runs. */
const migrations = import.meta.glob<string>('../../../../../supabase/migrations/*.sql', { query: '?raw', import: 'default', eager: true });

export const MIGRATION_SQL: string[] = Object.keys(migrations)
  .sort()
  .map((k) => migrations[k]!);

export const STUB_SQL = stub;

/** Changes whenever a migration changes, so the persisted mock database is rebuilt. */
export const SCHEMA_HASH = hash64([stub, ...MIGRATION_SQL]);

export const MOCK_USER_ID = '11111111-1111-4111-8111-111111111111';
export const MOCK_EMAIL = 'test@watchlater.invalid';
