import { Search } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { emailToUsername } from '@wlh/domain';
import { NAV_ITEMS } from '@/nav';
import { cn } from '@/lib/utils';
import { DataProvider, useOverview } from '@/lib/data';
import { CommandPalette } from './CommandPalette';
import { ConflictDialog, SyncStatus } from './SyncStatus';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function AppLayout() {
  const { session } = useAuth();
  return (
    <DataProvider key={session?.userId ?? 'none'}>
      <Shell />
    </DataProvider>
  );
}

const WIDE = ['/triage', '/novo'];

function Shell() {
  const { session } = useAuth();
  const { pathname } = useLocation();
  const wide = WIDE.some((p) => pathname.startsWith(p));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const overview = useOverview();
  // Things the userscript sent that wait for the user in the hub.
  const badges: Record<string, string | undefined> = {
    '/uvoz': overview.data?.script_import ? 'Nov uvoz iz skripte čaka na pregled' : undefined,
    '/ciscenje': overview.data?.script_reports ? 'Poročilo skripte čaka na potrditev' : undefined,
  };

  return (
    <div className="flex min-h-full">
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
        className="sr-only z-50 rounded-lg bg-accent px-3 py-2 text-accent-fg focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Preskoči na vsebino
      </a>

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
        <div className="px-5 pb-4 pt-5">
          <p className="text-base font-semibold tracking-tight">Watch Later Hub</p>
          <p className="truncate text-xs text-muted">{emailToUsername(session?.email)}</p>
        </div>
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="mx-3 mb-3 flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 text-sm text-muted hover:bg-surface-2"
        >
          <Search className="size-4" aria-hidden />
          <span className="flex-1 text-left">Pojdi na …</span>
          <kbd className="rounded border border-border px-1.5 text-[11px]">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <nav aria-label="Glavna navigacija" className="flex flex-1 flex-col gap-1 px-3">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors',
                  isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-text',
                )
              }
            >
              <item.icon className="size-4" aria-hidden />
              <span className="flex-1">{item.label}</span>
              {badges[item.to] ? (
                <span className="size-2.5 rounded-full bg-accent" title={badges[item.to]} role="status" aria-label={badges[item.to]} data-testid={`badge-${item.to.slice(1)}`} />
              ) : null}
            </NavLink>
          ))}
        </nav>
        <SyncStatus className="border-t border-border px-5 py-3" />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <SyncStatus className="justify-end px-4 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden" />
        <main id="main" tabIndex={-1} className={cn('mx-auto w-full flex-1', wide ? 'max-w-[1600px]' : 'max-w-5xl', 'px-4 pb-28 pt-3 outline-none md:px-8 md:pb-10 md:pt-10')}>
          <Outlet />
        </main>
      </div>

      {/* Mobile bottom navigation */}
      <nav
        aria-label="Glavna navigacija"
        className="fixed inset-x-0 pb-[env(safe-area-inset-bottom)] bottom-0 z-30 border-t border-border bg-surface/95 backdrop-blur md:hidden"
      >
        <ul className="grid grid-cols-5">
          {NAV_ITEMS.filter((i) => i.mobile !== false).map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                    isActive ? 'text-accent' : 'text-muted',
                  )
                }
              >
                <span className="relative">
                  <item.icon className="size-5" aria-hidden />
                  {badges[item.to] ? <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-accent" role="status" aria-label={badges[item.to]} /> : null}
                </span>
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <ConflictDialog />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
