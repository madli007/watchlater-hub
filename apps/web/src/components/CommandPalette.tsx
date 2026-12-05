import { Command } from 'cmdk';
import { LogOut, Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { NAV_ITEMS } from '@/nav';
import { useTheme } from '@/theme';

const itemClass =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm text-text data-[selected=true]:bg-accent-soft data-[selected=true]:text-accent';

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const navigate = useNavigate();
  const { signOut } = useAuth();
  const { setPreference } = useTheme();
  const [search, setSearch] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    setSearch('');
    fn();
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Ukazna paleta"
      overlayClassName="fixed inset-0 z-40 bg-black/40"
      contentClassName="fixed left-1/2 top-[15vh] z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
    >
      <Command.Input
        value={search}
        onValueChange={setSearch}
        placeholder="Pojdi na … ali ukaz"
        className="min-h-12 w-full border-b border-border bg-transparent px-4 text-base outline-none placeholder:text-muted"
      />
      <Command.List className="max-h-80 overflow-y-auto p-2">
        <Command.Empty className="px-3 py-6 text-center text-sm text-muted">Ni zadetkov.</Command.Empty>
        <Command.Group heading="Pogledi" className="text-xs text-muted [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2">
          {NAV_ITEMS.map((item) => (
            <Command.Item key={item.to} value={`${item.label} ${item.keywords}`} onSelect={() => run(() => navigate(item.to))} className={itemClass}>
              <item.icon className="size-4" aria-hidden />
              {item.label}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Tema" className="text-xs text-muted [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2">
          <Command.Item value="tema sistemska" onSelect={() => run(() => setPreference('system'))} className={itemClass}>
            <Monitor className="size-4" aria-hidden /> Tema: po sistemu
          </Command.Item>
          <Command.Item value="tema svetla" onSelect={() => run(() => setPreference('light'))} className={itemClass}>
            <Sun className="size-4" aria-hidden /> Tema: svetla
          </Command.Item>
          <Command.Item value="tema temna" onSelect={() => run(() => setPreference('dark'))} className={itemClass}>
            <Moon className="size-4" aria-hidden /> Tema: temna
          </Command.Item>
        </Command.Group>
        <Command.Group heading="Račun" className="text-xs text-muted [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2">
          <Command.Item value="odjava logout" onSelect={() => run(() => void signOut('local'))} className={itemClass}>
            <LogOut className="size-4" aria-hidden /> Odjava
          </Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
