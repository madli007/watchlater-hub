import { History, Inbox, ListChecks, Settings, Trash2, Upload, type LucideIcon } from 'lucide-react';

/** `mobile: false` items are left out of the 5-slot bottom bar (reachable from Nastavitve and the palette). */
export type NavItem = { to: string; label: string; icon: LucideIcon; keywords: string; mobile?: boolean };

export const NAV_ITEMS: NavItem[] = [
  { to: '/novo', label: 'Novo', icon: Inbox, keywords: 'inbox novo zadnji uvoz' },
  { to: '/triage', label: 'Triage', icon: ListChecks, keywords: 'seznam odločitve keep maybe delete' },
  { to: '/ciscenje', label: 'Čiščenje', icon: Trash2, keywords: 'brisanje cleanup načrt' },
  { to: '/uvoz', label: 'Uvoz', icon: Upload, keywords: 'import export datoteka json' },
  { to: '/zgodovina', label: 'Zgodovina', icon: History, keywords: 'history razveljavi undo dejanja', mobile: false },
  { to: '/nastavitve', label: 'Nastavitve', icon: Settings, keywords: 'odjava tema račun settings kopija backup' },
];
