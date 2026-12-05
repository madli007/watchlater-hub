import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, KeyRound } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/auth/AuthProvider';
import { Alert, Button, Card, ConfirmDialog, Input, Label, formatDateTime } from '@/components/ui';
import { createIngestToken, describeError, getIngestTokens, revokeIngestToken, type IngestScope, type IngestToken } from '@/lib/api';
import { overviewKey } from '@/lib/data';

/** Served next to the hub on GitHub Pages; Tampermonkey updates it from there. */
const SCRIPT_URL = `${import.meta.env.BASE_URL}watchlater-hub.user.js`;

const SCOPE_LABEL: Record<IngestScope, string> = { ingest: 'pošiljanje izvoza', cleanup: 'načrt čiščenja in poročilo' };

/**
 * Settings → Skripta: install link, access tokens for the userscript (shown once, then only their
 * prefix), revocation, and the three steps to get started.
 */
export function ScriptCard() {
  const { backend, session } = useAuth();
  const queryClient = useQueryClient();
  const tokensKey = ['ingest-tokens', session?.userId] as const;
  const tokens = useQuery({ queryKey: tokensKey, queryFn: () => getIngestTokens(backend) });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Record<IngestScope, boolean>>({ ingest: true, cleanup: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<(IngestToken & { token: string }) | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoke, setRevoke] = useState<IngestToken | null>(null);

  const refresh = () =>
    Promise.all([queryClient.invalidateQueries({ queryKey: tokensKey }), queryClient.invalidateQueries({ queryKey: overviewKey(session?.userId) })]);

  async function create() {
    const chosen = (Object.keys(scopes) as IngestScope[]).filter((s) => scopes[s]);
    if (!chosen.length) {
      setError('Izberi vsaj eno dovoljenje.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await createIngestToken(backend, name.trim() || 'Tampermonkey', chosen);
      setCreated(res);
      setCopied(false);
      setName('');
      await refresh();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.token);
      setCopied(true);
      toast.success('Žeton je kopiran. Prilepi ga v nastavitve skripte.');
    } catch {
      toast.error('Kopiranje ni uspelo; označi žeton in ga kopiraj ročno.');
    }
  }

  async function doRevoke() {
    if (!revoke) return;
    setBusy(true);
    try {
      await revokeIngestToken(backend, revoke.id);
      if (created?.id === revoke.id) setCreated(null);
      toast.success(`Žeton »${revoke.name}« je preklican.`);
      await refresh();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
      setRevoke(null);
    }
  }

  const list = tokens.data ?? [];
  const active = list.filter((t) => !t.revoked_at);

  return (
    <Card className="p-5" id="skripta">
      <h2 className="font-semibold">Skripta na YouTubu</h2>
      <p className="mt-1 text-sm text-muted">
        Skripta izvozi seznam Poznejši ogled neposredno v hub, prevzame odobren načrt čiščenja, počasi briše na YouTubu in pošlje poročilo nazaj. Datoteke ostajajo kot rezerva.
      </p>

      <ol className="mt-4 space-y-3 text-sm">
        <li className="flex gap-3">
          <Step n={1} />
          <div>
            <p className="font-medium">Namesti skripto</p>
            <p className="text-muted">Potrebuješ Tampermonkey (ali Violentmonkey). Klik odpre namestitev; posodobitve pridejo same.</p>
            <a href={SCRIPT_URL} className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-4 font-medium hover:bg-surface-2">
              <Download className="size-4" aria-hidden /> Namesti skripto
            </a>
          </div>
        </li>
        <li className="flex gap-3">
          <Step n={2} />
          <div className="min-w-0 flex-1">
            <p className="font-medium">Ustvari žeton in ga vpiši v skripto</p>
            <p className="text-muted">Žeton velja samo za pošiljanje izvoza in načrt čiščenja (ne za prijavo). Pokaže se samo enkrat.</p>
          </div>
        </li>
        <li className="flex gap-3">
          <Step n={3} />
          <div>
            <p className="font-medium">Na YouTubu odpri Poznejši ogled</p>
            <p className="text-muted">V plošči skripte klikni »Naloži seznam in pripravi izvoz«, nato »Pošlji v hub«. Izvoz se pojavi tu pod Uvoz in čaka na pregled.</p>
          </div>
        </li>
      </ol>

      {created ? (
        <Alert tone="success" title={`Nov žeton »${created.name}«`} className="mt-4">
          <p>Kopiraj ga zdaj in prilepi v skripto (⚙ Nastavitve). Ko zapreš to okno, ga ne bo več mogoče videti.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-surface-2 px-2 py-1.5 font-mono text-xs text-text" data-testid="new-token">
              {created.token}
            </code>
            <Button size="sm" onClick={() => void copy()}>
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} {copied ? 'Kopirano' : 'Kopiraj'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setCreated(null)}>
              Skrij
            </Button>
          </div>
        </Alert>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div>
          <Label htmlFor="token-name">Ime žetona</Label>
          <Input id="token-name" value={name} maxLength={100} placeholder="npr. Tampermonkey, prenosnik" onChange={(e) => setName(e.target.value)} />
        </div>
        <Button onClick={() => void create()} disabled={busy || active.length >= 10}>
          <KeyRound className="size-4" aria-hidden /> Ustvari žeton
        </Button>
      </div>
      <fieldset className="mt-2 flex flex-wrap gap-4 text-sm">
        <legend className="sr-only">Dovoljenja žetona</legend>
        {(Object.keys(SCOPE_LABEL) as IngestScope[]).map((s) => (
          <label key={s} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5 accent-[var(--accent)]" checked={scopes[s]} onChange={(e) => setScopes({ ...scopes, [s]: e.target.checked })} />
            {SCOPE_LABEL[s]}
          </label>
        ))}
      </fieldset>
      {active.length >= 10 ? <p className="mt-1 text-xs text-muted">Največ 10 aktivnih žetonov; najprej prekliči kakšnega.</p> : null}
      {error ? <Alert tone="danger" className="mt-3" title={error} /> : null}

      <h3 className="mt-5 text-sm font-semibold">Žetoni</h3>
      <ul className="mt-2 divide-y divide-border rounded-lg border border-border text-sm" data-testid="token-list">
        {list.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="min-w-0">
              <p className={t.revoked_at ? 'text-muted line-through' : 'font-medium'}>
                {t.name} <span className="font-mono text-xs text-muted">{t.prefix}…</span>
              </p>
              <p className="text-xs text-muted">
                {t.scopes.map((s) => SCOPE_LABEL[s]).join(', ')} · ustvarjen {formatDateTime(t.created_at)} ·{' '}
                {t.last_used_at ? `nazadnje uporabljen ${formatDateTime(t.last_used_at)}` : 'še ni bil uporabljen'}
                {t.revoked_at ? ` · preklican ${formatDateTime(t.revoked_at)}` : ''}
              </p>
            </div>
            {!t.revoked_at ? (
              <Button size="sm" variant="danger" onClick={() => setRevoke(t)} disabled={busy}>
                Prekliči
              </Button>
            ) : null}
          </li>
        ))}
        {tokens.isSuccess && !list.length ? <li className="px-3 py-2 text-muted">Še ni žetonov.</li> : null}
      </ul>

      <ConfirmDialog
        open={revoke !== null}
        onOpenChange={(o) => !o && setRevoke(null)}
        title={`Prekličem žeton »${revoke?.name ?? ''}«?`}
        confirmLabel="Prekliči žeton"
        danger
        busy={busy}
        onConfirm={() => void doRevoke()}
      >
        Skripta s tem žetonom takoj izgubi dostop. Preklic ni mogoče razveljaviti; za nadaljevanje ustvari nov žeton.
      </ConfirmDialog>
    </Card>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent" aria-hidden>
      {n}
    </span>
  );
}
