import { LogOut, Monitor, Moon, ShieldOff, Sun } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { emailToUsername } from '@wlh/domain';
import { useAuth } from '@/auth/AuthProvider';
import { BackupCard } from '@/components/BackupCard';
import { ScriptCard } from '@/components/ScriptCard';
import { Button, Card, Input, Label, PageHeader } from '@/components/ui';
import { useWatchedThreshold } from '@/lib/insights';
import { NAV_ITEMS } from '@/nav';
import { cn } from '@/lib/utils';
import { useTheme, type ThemePreference } from '@/theme';

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Sistem', icon: Monitor },
  { value: 'light', label: 'Svetla', icon: Sun },
  { value: 'dark', label: 'Temna', icon: Moon },
];

export function SettingsPage() {
  const { session, signOut } = useAuth();
  const { preference, setPreference } = useTheme();
  const [busy, setBusy] = useState<'local' | 'global' | null>(null);

  async function doSignOut(scope: 'local' | 'global') {
    setBusy(scope);
    const error = await signOut(scope);
    setBusy(null);
    if (error) toast.error(error);
  }

  return (
    <>
      <PageHeader title="Nastavitve" />
      <div className="space-y-4">
        <Card className="p-5">
          <h2 className="font-semibold">Račun</h2>
          <p className="mt-1 text-sm text-muted">
            Prijavljen kot <span className="font-medium text-text">{emailToUsername(session?.email)}</span>
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => doSignOut('local')} disabled={busy !== null}>
              <LogOut className="size-4" aria-hidden /> {busy === 'local' ? 'Odjavljanje …' : 'Odjava'}
            </Button>
            <Button variant="danger" onClick={() => doSignOut('global')} disabled={busy !== null}>
              <ShieldOff className="size-4" aria-hidden /> {busy === 'global' ? 'Odjavljanje …' : 'Odjavi povsod'}
            </Button>
          </div>
          <p className="mt-3 text-xs text-muted">»Odjavi povsod« prekine seje na vseh napravah (telefon, drugi brskalniki).</p>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold">Tema</h2>
          <div role="radiogroup" aria-label="Tema" className="mt-3 grid grid-cols-3 gap-2 sm:max-w-md">
            {THEMES.map((t) => (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={preference === t.value}
                onClick={() => setPreference(t.value)}
                className={cn(
                  'flex min-h-11 items-center justify-center gap-2 rounded-lg border text-sm',
                  preference === t.value ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:bg-surface-2',
                )}
              >
                <t.icon className="size-4" aria-hidden />
                {t.label}
              </button>
            ))}
          </div>
        </Card>

        <ScriptCard />

        <BackupCard />

        <Card className="p-5 md:hidden">
          <h2 className="font-semibold">Več</h2>
          <ul className="mt-3 grid grid-cols-2 gap-2">
            {NAV_ITEMS.filter((i) => i.mobile === false).map((item) => (
              <li key={item.to}>
                <Link to={item.to} className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2">
                  <item.icon className="size-4" aria-hidden /> {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </Card>

        <WatchedCard />

        <Card className="p-5 text-sm text-muted">
          <h2 className="font-semibold text-text">O aplikaciji</h2>
          <p className="mt-1">Različica {__APP_VERSION__}. Podatki so v tvoji bazi Supabase; dostop ima samo prijavljen lastnik.</p>
        </Card>
      </div>
    </>
  );
}

function WatchedCard() {
  const [threshold, setThreshold] = useWatchedThreshold();
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Ogledani videi</h2>
      <p className="mt-1 text-sm text-muted">Video šteje za ogledanega, ko je na YouTubu ogledan vsaj toliko odstotkov (filter »Ogledani« in ocena čiščenja). Velja za to napravo.</p>
      <div className="mt-3 flex max-w-xs items-center gap-2">
        <Label htmlFor="watched-threshold" className="sr-only">
          Prag ogledanosti v odstotkih
        </Label>
        <Input id="watched-threshold" type="number" min={1} max={100} value={threshold} onChange={(e) => setThreshold(Number(e.target.value) || 90)} className="w-24" />
        <span className="text-sm text-muted">%</span>
      </div>
    </Card>
  );
}
