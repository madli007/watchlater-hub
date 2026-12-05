import { Inbox, ListChecks, Settings, Trash2, Upload, type LucideIcon } from 'lucide-react';

export type NavItem = { to: string; label: string; icon: LucideIcon; keywords: string };

export const NAV_ITEMS: NavItem[] = [
  { to: '/novo', label: 'Novo', icon: Inbox, keywords: 'inbox novo zadnji uvoz' },
  { to: '/triage', label: 'Triage', icon: ListChecks, keywords: 'seznam odločitve keep maybe delete' },
  { to: '/ciscenje', label: 'Čiščenje', icon: Trash2, keywords: 'brisanje cleanup načrt' },
  { to: '/uvoz', label: 'Uvoz', icon: Upload, keywords: 'import export datoteka json' },
  { to: '/nastavitve', label: 'Nastavitve', icon: Settings, keywords: 'odjava tema račun settings' },
];
