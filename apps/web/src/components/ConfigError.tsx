import { TriangleAlert } from 'lucide-react';
import { Card } from './ui';

export function ConfigError({ missing, invalid }: { missing: string[]; invalid: string[] }) {
  return (
    <main className="flex min-h-full items-center justify-center px-4 py-10">
      <Card role="alert" className="w-full max-w-lg p-6">
        <div className="mb-3 flex items-center gap-2 text-danger">
          <TriangleAlert className="size-5" aria-hidden />
          <h1 className="text-lg font-semibold">Aplikacija ni nastavljena</h1>
        </div>
        <p className="text-sm text-muted">Manjka povezava do baze Supabase, zato se aplikacija ne more zagnati.</p>
        {missing.length ? (
          <p className="mt-3 text-sm">
            Manjka: <code className="rounded bg-surface-2 px-1">{missing.join(', ')}</code>
          </p>
        ) : null}
        {invalid.length ? (
          <p className="mt-2 text-sm">
            Neveljavno: <code className="rounded bg-surface-2 px-1">{invalid.join(', ')}</code> (pričakovan je URL projekta in
            <em> publishable</em> ključ, nikoli <code>service_role</code>/<code>sb_secret_</code>).
          </p>
        ) : null}
        <p className="mt-4 text-sm text-muted">
          Lokalno: kopiraj <code>.env.example</code> v <code>apps/web/.env.local</code> in izpolni vrednosti. Na GitHub Pages: nastavi
          repozitorijske <em>Variables</em> (glej README).
        </p>
      </Card>
    </main>
  );
}
