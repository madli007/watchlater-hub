import { BarChart3, History, Inbox, Layers, ListChecks, ListVideo, Settings, Shapes, ShieldCheck, Trash2, Upload, Wand2, type LucideIcon } from 'lucide-react';

/** `mobile: false` items are left out of the 5-slot bottom bar (reachable from Nastavitve and the palette). */
export type NavItem = { to: string; label: string; icon: LucideIcon; keywords: string; mobile?: boolean };

export const NAV_ITEMS: NavItem[] = [
  { to: '/novo', label: 'Novo', icon: Inbox, keywords: 'inbox novo zadnji uvoz' },
  { to: '/triage', label: 'Triage', icon: ListChecks, keywords: 'seznam odločitve keep maybe delete' },
  { to: '/skupine', label: 'Skupine', icon: Layers, keywords: 'serije epizode podvojeni duplikati groups', mobile: false },
  { to: '/tematike', label: 'Tematike', icon: Shapes, keywords: 'topics tema svet franšiza marvel star wars', mobile: false },
  { to: '/plani', label: 'Plani', icon: ListVideo, keywords: 'plan ogled danes playlist gledam', mobile: false },
  { to: '/ciscenje', label: 'Čiščenje', icon: Trash2, keywords: 'brisanje cleanup načrt' },
  { to: '/uvoz', label: 'Uvoz', icon: Upload, keywords: 'import export datoteka json' },
  { to: '/pravila', label: 'Pravila', icon: Wand2, keywords: 'rules samodejno ključne besede oznake', mobile: false },
  { to: '/statistika', label: 'Statistika', icon: BarChart3, keywords: 'stats grafi kanali tempo kpi', mobile: false },
  { to: '/kakovost', label: 'Kakovost', icon: ShieldCheck, keywords: 'quality podatki manjkajoči nedostopni', mobile: false },
  { to: '/zgodovina', label: 'Zgodovina', icon: History, keywords: 'history razveljavi undo dejanja', mobile: false },
  { to: '/nastavitve', label: 'Nastavitve', icon: Settings, keywords: 'odjava tema račun settings kopija backup' },
];
