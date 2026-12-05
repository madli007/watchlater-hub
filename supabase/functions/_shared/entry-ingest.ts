// Entry of the Edge Function `ingest` (bundled into ingest/index.ts by scripts/build-functions.mjs).
import { handleIngest, postgrestRpc, serve, sha256Hex } from './handlers';
import { denoEnv, denoServe } from './deno';

denoServe(serve(handleIngest, { rpc: postgrestRpc(denoEnv('SUPABASE_URL'), denoEnv('SUPABASE_SERVICE_ROLE_KEY')), sha256Hex, log: (m, d) => console.error(m, d) }));
