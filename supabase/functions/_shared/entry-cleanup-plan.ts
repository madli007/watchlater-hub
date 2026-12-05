// Entry of the Edge Function `cleanup-plan` (bundled into cleanup-plan/index.ts by scripts/build-functions.mjs).
import { handleCleanupPlan, postgrestRpc, serve, sha256Hex } from './handlers';
import { denoEnv, denoServe } from './deno';

denoServe(serve(handleCleanupPlan, { rpc: postgrestRpc(denoEnv('SUPABASE_URL'), denoEnv('SUPABASE_SERVICE_ROLE_KEY')), sha256Hex, log: (m, d) => console.error(m, d) }));
