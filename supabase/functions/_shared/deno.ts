// The two Deno APIs the entry points need (typed here so the code type-checks without Deno types).
type DenoApi = { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): unknown };
const deno = (globalThis as unknown as { Deno: DenoApi }).Deno;

/** Supabase sets SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for every Edge Function; nothing is in the repo. */
export function denoEnv(name: string): string {
  const value = deno.env.get(name);
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

export function denoServe(handler: (req: Request) => Promise<Response>): void {
  deno.serve(handler);
}
