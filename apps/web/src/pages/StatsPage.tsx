import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  addVelocity,
  ageMatrix,
  channelStats,
  cohortsByMonth,
  computeKpis,
  topChannels,
  topicStats,
  weeklyFlow,
  type AgeMatrix,
  type ChannelRow,
  type Cohort,
  type TopicStats,
  type WeekFlow,
} from '@wlh/domain';
import { Card, PageHeader, Segmented, Spinner, Stat } from '@/components/ui';
import { useData } from '@/lib/data';
import { today, useMediaQuery } from '@/lib/hotkeys';
import { useActivity, useImportTimeline, useTopics } from '@/lib/insights';
import { cn } from '@/lib/utils';

const nf = (n: number, digits = 0) => n.toLocaleString('sl-SI', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const pct = (x: number) => `${Math.round(x * 100)} %`;

function shortDate(d: string): string {
  const [, m, day] = d.split('-');
  return `${Number(day)}. ${Number(m)}.`;
}

function monthLabel(m: string): string {
  const [y, mm] = m.split('-');
  return `${Number(mm)}/${y!.slice(2)}`;
}

export function StatsPage() {
  const { videos, loading, latestImportId } = useData();
  const activity = useActivity();
  const timeline = useImportTimeline();
  const desktop = useMediaQuery('(min-width: 1024px)');
  const [by, setBy] = useState<'count' | 'hours' | 'added'>('count');
  const day = today();
  const { topics, assignment } = useTopics();
  const topicRows = useMemo(() => topicStats(videos, topics, assignment.topicsOf), [videos, topics, assignment]);

  const kpis = useMemo(() => computeKpis(videos, activity.data ?? [], day), [videos, activity.data, day]);
  const channels = useMemo(() => channelStats(videos, latestImportId), [videos, latestImportId]);
  const top = useMemo(() => topChannels(channels, by, 10), [channels, by]);
  const addedLatest = useMemo(() => channels.reduce((s, c) => s + c.added, 0), [channels]);

  if (loading || activity.isPending || timeline.loading) return <Spinner />;

  const decidedShare = kpis.present ? (kpis.present - kpis.undecided) / kpis.present : 0;

  return (
    <>
      <PageHeader title="Statistika" description="Koliko je na seznamu, kako hitro odločaš in od kod prihaja. Klik na kanal, celico ali mesec odpre Triage s tem filtrom." />
      <section aria-label="Ključni podatki" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Na seznamu" value={kpis.present} />
        <Stat label="Neodločenih" value={kpis.undecided} tone="text-undecided" />
        <Stat label="Odločenih" value={pct(decidedShare)} tone="text-keep" />
        <Stat label="Ur gledanja (neodl.)" value={`${nf(kpis.hours)} (${nf(kpis.undecidedHours)})`} />
        <Stat label="Odločeno ta teden" value={kpis.decidedThisWeek} />
        <Stat label="Novih v zadnjem uvozu" value={addedLatest} tone="text-accent" />
      </section>
      <p className="mt-3 text-sm text-muted">
        Tempo zadnjih 14 dni: {nf(kpis.ratePerDay, 1)} odločitev na dan.{' '}
        {kpis.timeToZeroDays === 0
          ? 'Vse je odločeno.'
          : kpis.timeToZeroDays === null
            ? 'S tem tempom seznam ne bo nikoli prazen — odloči kaj v Novo ali Triage.'
            : `S tem tempom bo vse odločeno v ${nf(kpis.timeToZeroDays)} dneh (${shortDate(kpis.timeToZeroDate!)}).`}{' '}
        Izbrisanih in potrjenih s čiščenjem: {nf(kpis.deletedConfirmed)}.
      </p>

      <Card className="mt-6 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Največji kanali</h2>
          <Segmented<'count' | 'hours' | 'added'>
            label="Razvrsti kanale po"
            value={by}
            onChange={setBy}
            options={[
              { value: 'count', label: 'Videi' },
              { value: 'hours', label: 'Ure' },
              { value: 'added', label: 'Rast' },
            ]}
          />
        </div>
        <TopChannels rows={top} by={by} />
      </Card>

      {topics.length ? <TopTopicsCard stats={topicRows} /> : null}

      {desktop ? (
        <div className="mt-6 space-y-6">
          <MatrixCard videos={videos} day={day} />
          <div className="grid gap-6 xl:grid-cols-2">
            <FlowCard flow={weeklyFlow(videos, timeline.committed, activity.data ?? [], day)} />
            <VelocityCard points={addVelocity(timeline.committed, videos)} />
          </div>
          <CohortCard cohorts={cohortsByMonth(videos, timeline.committed)} />
        </div>
      ) : (
        <p className="mt-6 text-xs text-muted">Matrika kanal × starost, tok po tednih in kohorte so na večjem zaslonu.</p>
      )}
    </>
  );
}

function TopTopicsCard({ stats }: { stats: TopicStats }) {
  const [by, setBy] = useState<'count' | 'seconds'>('count');
  const rows = [...stats.rows].filter((r) => r.count).sort((a, b) => b[by] - a[by]).slice(0, 10);
  const max = Math.max(1, ...rows.map((r) => r[by]));
  return (
    <Card className="mt-6 p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Največje tematike</h2>
        <Segmented<'count' | 'seconds'>
          label="Razvrsti tematike po"
          value={by}
          onChange={setBy}
          options={[
            { value: 'count', label: 'Videi' },
            { value: 'seconds', label: 'Ure' },
          ]}
        />
      </div>
      <p className="mb-3 text-xs text-muted">
        V tematikah je {nf(stats.covered)} od {nf(stats.total)} videov. Video v več tematikah ({nf(stats.multiple)}) se šteje v vsaki.
      </p>
      <ol className="space-y-2">
        {rows.map((r) => {
          const value = by === 'count' ? nf(r.count) : `${nf(r.seconds / 3600, 1)} h`;
          const decided = pct((r.count - r.decisions.undecided) / r.count);
          return (
            <li key={r.id}>
              <Link to={`/triage?topic=${r.id}`} className="block rounded-lg p-1 hover:bg-surface-2" aria-label={`${r.name}: ${value}, odločenih ${decided}. Odpri v Triage.`}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="truncate font-medium">{r.name}</span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {value} · odločenih {decided}
                  </span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-surface-2" aria-hidden>
                  <div className="h-2 rounded-full bg-accent" style={{ width: `${(r[by] / max) * 100}%` }} />
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
      {!rows.length ? <p className="text-sm text-muted">Nobena tematika nima videov.</p> : null}
    </Card>
  );
}

function TopChannels({ rows, by }: { rows: ChannelRow[]; by: 'count' | 'hours' | 'added' }) {
  const max = Math.max(1, ...rows.map((r) => r[by]));
  if (!rows.length) return <p className="text-sm text-muted">{by === 'added' ? 'Zadnji uvoz ni prinesel novih videov.' : 'Ni podatkov.'}</p>;
  return (
    <ol className="space-y-2">
      {rows.map((r) => {
        const value = by === 'hours' ? `${nf(r.hours, 1)} h` : by === 'added' ? `+${r.added}` : nf(r.count);
        return (
          <li key={r.key}>
            <Link to={`/triage?ch=${encodeURIComponent(r.key)}`} className="block rounded-lg p-1 hover:bg-surface-2" aria-label={`${r.label}: ${value}, odločenih ${pct(r.decidedShare)}. Odpri v Triage.`}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate font-medium">{r.label}</span>
                <span className="shrink-0 tabular-nums text-muted">
                  {value} · odločenih {pct(r.decidedShare)}
                </span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                <div className="flex h-full" style={{ width: `${(r[by] / max) * 100}%` }}>
                  <div className="h-full bg-keep" style={{ width: `${r.decidedShare * 100}%` }} />
                  <div className="h-full flex-1 bg-accent/60" />
                </div>
              </div>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

function MatrixCard({ videos, day }: { videos: Parameters<typeof ageMatrix>[0]; day: string }) {
  const navigate = useNavigate();
  const [onlyUndecided, setOnlyUndecided] = useState(true);
  const m: AgeMatrix = useMemo(() => ageMatrix(videos, day, 12, onlyUndecided), [videos, day, onlyUndecided]);
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold" id="matrix-title">
          Kanal × starost videa
        </h2>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={onlyUndecided} onChange={(e) => setOnlyUndecided(e.target.checked)} />
          Samo neodločeni
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1 text-xs" aria-labelledby="matrix-title">
          <thead>
            <tr>
              <th scope="col" className="text-left font-medium text-muted">
                Kanal
              </th>
              {m.buckets.map((b) => (
                <th key={b.key} scope="col" className="font-medium text-muted">
                  {b.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.channels.map((c, ci) => (
              <tr key={c.key}>
                <th scope="row" className="max-w-48 truncate text-left font-medium">
                  {c.label}
                </th>
                {m.buckets.map((b, bi) => {
                  const n = m.cells[ci]![bi]!;
                  const alpha = n ? 0.12 + (n / Math.max(1, m.max)) * 0.78 : 0;
                  return (
                    <td key={b.key} className="p-0">
                      <button
                        type="button"
                        disabled={!n}
                        onClick={() => navigate(`/triage?ch=${encodeURIComponent(c.key)}&age=${b.key}${onlyUndecided ? '&d=undecided' : ''}`)}
                        className={cn('h-9 w-full min-w-12 rounded tabular-nums', n ? 'hover:ring-2 hover:ring-accent' : 'text-muted')}
                        style={n ? { backgroundColor: `color-mix(in srgb, var(--accent) ${Math.round(alpha * 100)}%, transparent)`, color: alpha > 0.55 ? 'var(--accent-fg)' : undefined } : undefined}
                        aria-label={`${c.label}, ${b.label}: ${n}`}
                      >
                        {n || '·'}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** Grouped bars with a hidden data table for screen readers. */
function FlowCard({ flow }: { flow: WeekFlow[] }) {
  const max = Math.max(1, ...flow.flatMap((w) => [w.added, w.decided, w.deleted]));
  const series = [
    { key: 'added', label: 'Dodani', cls: 'bg-accent' },
    { key: 'decided', label: 'Odločeni', cls: 'bg-keep' },
    { key: 'deleted', label: 'Izbrisani', cls: 'bg-delete' },
  ] as const;
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Tok po tednih</h2>
      <Legend items={series} />
      <div className="mt-3 flex h-40 items-end gap-1" aria-hidden>
        {flow.map((w) => (
          <div key={w.week} className="flex h-full flex-1 flex-col justify-end" title={`Teden ${shortDate(w.week)}: dodanih ${w.added}, odločenih ${w.decided}, izbrisanih ${w.deleted}`}>
            <div className="flex h-full items-end gap-px">
              {series.map((s) => (
                <div key={s.key} className={cn('flex-1 rounded-t-sm', s.cls)} style={{ height: `${(w[s.key] / max) * 100}%`, minHeight: w[s.key] ? 2 : 0 }} />
              ))}
            </div>
            <span className="mt-1 truncate text-center text-[10px] text-muted">{shortDate(w.week)}</span>
          </div>
        ))}
      </div>
      <table className="sr-only">
        <caption>Tok po tednih (ponedeljek tedna)</caption>
        <thead>
          <tr>
            <th scope="col">Teden</th>
            {series.map((s) => (
              <th key={s.key} scope="col">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {flow.map((w) => (
            <tr key={w.week}>
              <th scope="row">{w.week}</th>
              <td>{w.added}</td>
              <td>{w.decided}</td>
              <td>{w.deleted}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function VelocityCard({ points }: { points: { importId: string; day: string; added: number }[] }) {
  const recent = points.slice(-20);
  const max = Math.max(1, ...recent.map((p) => p.added));
  const avg = recent.length ? recent.reduce((s, p) => s + p.added, 0) / recent.length : 0;
  return (
    <Card className="p-4">
      <h2 className="font-semibold">Hitrost dodajanja</h2>
      <p className="text-xs text-muted">Novih videov na uvoz (zadnjih {recent.length}), povprečno {nf(avg, 1)}.</p>
      {recent.length ? (
        <>
          <div className="mt-3 flex h-40 items-end gap-1" aria-hidden>
            {recent.map((p) => (
              <div key={p.importId} className="flex h-full flex-1 flex-col justify-end" title={`${shortDate(p.day)}: +${p.added}`}>
                <div className="rounded-t-sm bg-accent" style={{ height: `${(p.added / max) * 100}%`, minHeight: p.added ? 2 : 0 }} />
                <span className="mt-1 truncate text-center text-[10px] text-muted">{shortDate(p.day)}</span>
              </div>
            ))}
          </div>
          <table className="sr-only">
            <caption>Novi videi po uvozih</caption>
            <tbody>
              {recent.map((p) => (
                <tr key={p.importId}>
                  <th scope="row">{p.day}</th>
                  <td>{p.added}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">Še ni uvozov.</p>
      )}
    </Card>
  );
}

function CohortCard({ cohorts }: { cohorts: Cohort[] }) {
  const navigate = useNavigate();
  const max = Math.max(1, ...cohorts.map((c) => c.added));
  const series = [
    { key: 'undecided', label: 'Neodločeni', cls: 'bg-undecided/60' },
    { key: 'decided', label: 'Odločeni (na seznamu)', cls: 'bg-keep' },
    { key: 'deleted', label: 'Izbrisani', cls: 'bg-delete' },
  ] as const;
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Kohorte po mesecu dodajanja</h2>
      <Legend items={series} />
      {cohorts.length ? (
        <div className="mt-3 flex h-44 items-end gap-2">
          {cohorts.slice(-24).map((c) => {
            const decided = c.present - c.undecided;
            return (
              <button
                key={c.month}
                type="button"
                onClick={() => navigate(`/triage?added=${c.month}`)}
                className="flex h-full min-w-8 flex-1 flex-col justify-end rounded hover:bg-surface-2"
                aria-label={`${c.month}: dodanih ${c.added}, neodločenih ${c.undecided}, odločenih ${decided}, izbrisanih ${c.deleted}. Odpri v Triage.`}
              >
                <div className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm" style={{ height: `${(c.added / max) * 100}%` }}>
                  <div className="bg-delete" style={{ flexGrow: c.deleted }} />
                  <div className="bg-keep" style={{ flexGrow: decided }} />
                  <div className="bg-undecided/60" style={{ flexGrow: c.undecided }} />
                  <div style={{ flexGrow: Math.max(0, c.added - c.present - c.deleted) }} className="bg-surface-2" />
                </div>
                <span className="mt-1 w-full truncate text-center text-[10px] text-muted">{monthLabel(c.month)}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">Še ni uvozov.</p>
      )}
    </Card>
  );
}

function Legend({ items }: { items: readonly { key: string; label: string; cls: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-3 text-xs text-muted" aria-hidden>
      {items.map((i) => (
        <li key={i.key} className="flex items-center gap-1">
          <span className={cn('size-2.5 rounded-sm', i.cls)} /> {i.label}
        </li>
      ))}
    </ul>
  );
}
