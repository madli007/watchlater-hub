import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { LockKeyhole } from 'lucide-react';
import { useAuth } from '@/auth/AuthProvider';
import { unsavedCount } from '@/lib/data';
import { Button, Card, Input, Label } from '@/components/ui';
import { safeNext } from '@/lib/utils';

export function LoginPage() {
  const { status, expired, signIn } = useAuth();
  const pending = unsavedCount();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'signedIn') return <Navigate to={next} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const message = await signIn(username, password);
    setBusy(false);
    if (message) {
      setError(message);
      setPassword('');
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-4 py-[max(2.5rem,env(safe-area-inset-top))]">
      <Card className="w-full max-w-sm p-6 sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-fg" aria-hidden>
            <LockKeyhole className="size-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Watch Later Hub</h1>
            <p className="text-sm text-muted">Zasebno. Prijava samo za lastnika.</p>
          </div>
        </div>

        {expired ? (
          <p role="status" className="mb-4 rounded-lg bg-accent-soft px-3 py-2 text-sm">
            Seja je potekla. Prijavi se znova — vrneš se na isto stran.
            {pending ? ` Neshranjene spremembe (${pending}) se shranijo po prijavi.` : ''}
          </p>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="username">Uporabniško ime</Label>
            <Input
              id="username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              aria-invalid={error ? true : undefined}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Geslo</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'login-error' : undefined}
            />
          </div>
          {error ? (
            <p id="login-error" role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="w-full" disabled={busy || status === 'loading'}>
            {busy ? 'Prijavljanje …' : 'Prijava'}
          </Button>
        </form>
      </Card>
    </main>
  );
}
