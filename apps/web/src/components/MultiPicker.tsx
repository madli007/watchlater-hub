import { Command } from 'cmdk';
import { Check, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { channelOptions, type VideoRow } from '@wlh/domain';
import { ChannelAvatar } from './filters';

const pickerItem = 'flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm data-[selected=true]:bg-accent-soft';

export type PickOption = { key: string; label: string; count?: number; hint?: string };

/** Searchable list where several entries can be chosen; the chosen ones are removable chips above it. */
export function MultiPicker({
  label,
  options,
  value,
  nameOf,
  onToggle,
  placeholder,
  empty,
  removeLabel,
  avatars = false,
}: {
  label: string;
  options: readonly PickOption[];
  value: readonly string[];
  /** Name of a chosen key that is (maybe) no longer among the options. */
  nameOf(key: string): string;
  onToggle(key: string, name: string): void;
  placeholder: string;
  empty: string;
  removeLabel: string;
  avatars?: boolean;
}) {
  const [search, setSearch] = useState('');
  // The list appears on first focus: cmdk scrolls its selected item into view when it mounts, which
  // would open a long form scrolled to the picker.
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      {value.length ? (
        <div className="flex flex-wrap gap-1">
          {value.map((k) => (
            <button
              key={k}
              type="button"
              className="min-h-8 rounded-full border border-accent/50 bg-accent-soft px-2 text-xs text-accent"
              onClick={() => onToggle(k, nameOf(k))}
              aria-label={`${removeLabel} ${nameOf(k)}`}
            >
              {nameOf(k)} ×
            </button>
          ))}
        </div>
      ) : null}
      <Command label={label} shouldFilter onFocus={() => setOpen(true)} className="rounded-lg border border-border">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Command.Input
            value={search}
            onValueChange={setSearch}
            placeholder={placeholder}
            className="min-h-10 w-full rounded-lg bg-transparent pl-9 pr-3 text-base outline-none sm:text-sm"
          />
        </div>
        <Command.List className={open ? 'max-h-40 overflow-y-auto border-t border-border p-1' : 'hidden'}>
          <Command.Empty className="px-2 py-3 text-xs text-muted">{empty}</Command.Empty>
          {(open ? options.slice(0, search ? 500 : 30) : []).map((o) => (
            <Command.Item key={o.key} value={`${o.label} ${o.key}`} onSelect={() => onToggle(o.key, o.label)} className={pickerItem}>
              {avatars ? <ChannelAvatar label={o.label} channelKey={o.key} className="size-6" /> : null}
              <span className="min-w-0 flex-1 truncate">
                {o.label}
                {o.hint ? <span className="text-xs text-muted"> · {o.hint}</span> : null}
              </span>
              {o.count !== undefined ? <span className="text-xs tabular-nums text-muted">{o.count}</span> : null}
              {value.includes(o.key) ? <Check className="size-4 text-accent" aria-hidden /> : null}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}

export function ChannelMulti({
  videos,
  value,
  labels,
  onChange,
  label,
}: {
  videos: readonly VideoRow[];
  value: string[];
  labels: Record<string, string>;
  onChange(channels: string[], labels: Record<string, string>): void;
  label: string;
}) {
  const channels = useMemo(() => channelOptions(videos), [videos]);
  return (
    <MultiPicker
      label={label}
      options={channels}
      value={value}
      nameOf={(k) => labels[k] ?? k}
      placeholder="Išči kanal …"
      empty="Ni takega kanala."
      removeLabel="Odstrani kanal"
      avatars
      onToggle={(key, name) => {
        if (value.includes(key)) {
          onChange(
            value.filter((k) => k !== key),
            Object.fromEntries(Object.entries(labels).filter(([k]) => k !== key)),
          );
        } else onChange([...value, key], { ...labels, [key]: name });
      }}
    />
  );
}
