import type { RedisInfo, RedisSlowlogEntry } from '@jarvis/shared';
import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchRedisInfo, fetchRedisSlowlog } from '@/api/homer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { selectActiveConnection, useHomerStore } from './homer-store';
import { formatUptime, hitRate } from './model';

export function ServerView() {
  const active = useHomerStore(selectActiveConnection)!;
  const [data, setData] = useState<{ info: RedisInfo; slowlog: RedisSlowlogEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedTick, setLoadedTick] = useState(-1);
  const [auto, setAuto] = useState(false);
  const [tick, setTick] = useState(0);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let live = true;
    Promise.all([fetchRedisInfo(active.id), fetchRedisSlowlog(active.id).catch(() => [])]).then(
      ([info, slowlog]) => {
        if (!live) return;
        setData({ info, slowlog });
        setError(null);
        setLoadedTick(tick);
      },
      (err: unknown) => {
        if (!live) return;
        setError(errorMessage(err));
        setLoadedTick(tick);
      },
    );
    return () => {
      live = false;
    };
  }, [active.id, tick]);

  useEffect(() => {
    if (!auto) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 5000);
    return () => window.clearInterval(t);
  }, [auto]);

  const loading = loadedTick !== tick;
  const s = data?.info.sections;
  const rate = hitRate(s?.stats);
  const totalKeys = data?.info.databases.databases.reduce((n, d) => n + d.keys, 0) ?? 0;

  const raw = useMemo(() => {
    if (!s) return [];
    const q = filter.trim().toLowerCase();
    return Object.entries(s)
      .map(([section, fields]) => ({
        section,
        fields: Object.entries(fields).filter(
          ([k, v]) =>
            !q || k.toLowerCase().includes(q) || v.toLowerCase().includes(q) || section.includes(q),
        ),
      }))
      .filter((x) => x.fields.length > 0);
  }, [s, filter]);

  return (
    <div className="h-full overflow-auto bg-bg">
      <div className="mx-auto flex max-w-6xl flex-col gap-5 p-5">
        <header className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-fg">{active.name}</h2>
            <p className="font-mono text-2xs text-fg-muted">
              {active.host}:{active.port}
              {s?.server?.redis_version && ` · Redis ${s.server.redis_version}`}
              {s?.server?.redis_mode && ` · ${s.server.redis_mode}`}
              {s?.replication?.role && ` · ${s.replication.role}`}
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-fg-muted">
            <Switch checked={auto} onCheckedChange={setAuto} aria-label="Refresh every 5 seconds" />
            Every 5 s
          </label>
          <Button size="sm" onClick={() => setTick((n) => n + 1)} disabled={loading}>
            <RefreshCw className={cn(loading && 'animate-[jarvis-spin_0.8s_linear_infinite]')} />{' '}
            Refresh
          </Button>
        </header>

        {error && (
          <p role="alert" className="rounded-md bg-danger-muted px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
        {!data && loading && (
          <div className="flex items-center gap-2 text-xs text-fg-muted">
            <Spinner /> Reading INFO…
          </div>
        )}

        {s && data && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat
                label="Used memory"
                value={s.memory?.used_memory_human ?? '—'}
                detail={
                  s.memory?.used_memory_peak_human && `peak ${s.memory.used_memory_peak_human}`
                }
              />
              <Stat
                label="Keys"
                value={totalKeys.toLocaleString()}
                detail={`${data.info.databases.databases.length} databases in use`}
              />
              <Stat
                label="Clients"
                value={s.clients?.connected_clients ?? '—'}
                detail={s.clients?.blocked_clients && `${s.clients.blocked_clients} blocked`}
              />
              <Stat
                label="Ops / sec"
                value={s.stats?.instantaneous_ops_per_sec ?? '—'}
                detail={
                  s.stats?.total_commands_processed &&
                  `${Number(s.stats.total_commands_processed).toLocaleString()} total`
                }
              />
              <Stat
                label="Hit rate"
                value={rate === null ? '—' : `${(rate * 100).toFixed(1)}%`}
                detail={
                  s.stats &&
                  `${Number(s.stats.keyspace_hits ?? 0).toLocaleString()} hits · ${Number(s.stats.keyspace_misses ?? 0).toLocaleString()} misses`
                }
              />
              <Stat
                label="Uptime"
                value={
                  s.server?.uptime_in_seconds
                    ? formatUptime(Number(s.server.uptime_in_seconds))
                    : '—'
                }
                detail={s.server?.os}
              />
              <Stat
                label="Evicted / expired"
                value={`${s.stats?.evicted_keys ?? 0} / ${s.stats?.expired_keys ?? 0}`}
                detail={s.memory?.maxmemory_policy && `policy ${s.memory.maxmemory_policy}`}
              />
              <Stat
                label="Persistence"
                value={
                  s.persistence?.aof_enabled === '1'
                    ? 'AOF'
                    : s.persistence?.rdb_last_save_time
                      ? 'RDB'
                      : '—'
                }
                detail={
                  s.persistence?.rdb_changes_since_last_save &&
                  `${s.persistence.rdb_changes_since_last_save} changes since save`
                }
              />
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <Panel title="Keyspace">
                <table className="w-full text-xs">
                  <thead className="text-left text-2xs text-fg-subtle uppercase">
                    <tr>
                      <th className="px-3 py-1.5 font-medium">Database</th>
                      <th className="px-3 py-1.5 text-right font-medium">Keys</th>
                      <th className="px-3 py-1.5 text-right font-medium">With expiry</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.info.databases.databases.map((d) => (
                      <tr key={d.index} className="border-t border-border">
                        <td className="px-3 py-1.5 font-mono">db{d.index}</td>
                        <td className="px-3 py-1.5 text-right font-mono">
                          {d.keys.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono">
                          {d.expires.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.info.databases.databases.length === 0 && (
                  <p className="px-3 py-4 text-center text-xs text-fg-muted">
                    No keys in any database.
                  </p>
                )}
              </Panel>
              <Panel title={`Slow log (${data.slowlog.length})`}>
                {data.slowlog.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-fg-muted">
                    No slow commands recorded{s.server && ' (slowlog-log-slower-than applies)'}.
                  </p>
                ) : (
                  <div className="max-h-72 overflow-auto">
                    <table className="w-full table-fixed text-xs">
                      <thead className="sticky top-0 bg-surface text-left text-2xs text-fg-subtle uppercase">
                        <tr>
                          <th className="w-24 px-3 py-1.5 font-medium">When</th>
                          <th className="w-20 px-3 py-1.5 text-right font-medium">Took</th>
                          <th className="px-3 py-1.5 font-medium">Command</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.slowlog.map((e) => (
                          <tr key={e.id} className="border-t border-border align-top">
                            <td
                              className="px-3 py-1.5 text-fg-muted"
                              title={new Date(e.timestamp * 1000).toLocaleString()}
                            >
                              {new Date(e.timestamp * 1000).toLocaleTimeString()}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono">
                              {e.durationMicros >= 1000
                                ? `${(e.durationMicros / 1000).toFixed(1)} ms`
                                : `${e.durationMicros} µs`}
                            </td>
                            <td
                              className="truncate px-3 py-1.5 font-mono"
                              title={e.command.join(' ')}
                            >
                              {e.command.join(' ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>

            <Panel
              title="INFO"
              action={
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-fg-subtle" />
                  <Input
                    aria-label="Filter INFO fields"
                    placeholder="Filter fields…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    className="h-6 w-48 pl-6 text-xs"
                  />
                </div>
              }
            >
              <div className="grid gap-x-6 p-3 md:grid-cols-2 xl:grid-cols-3">
                {raw.map(({ section, fields }) => (
                  <div key={section} className="mb-4 min-w-0">
                    <h4 className="mb-1 text-2xs font-semibold tracking-wide text-fg-subtle uppercase">
                      {section}
                    </h4>
                    <dl className="text-2xs">
                      {fields.map(([k, v]) => (
                        <div key={k} className="flex gap-2 border-b border-border/50 py-0.5">
                          <dt className="min-w-0 flex-1 truncate font-mono text-fg-muted" title={k}>
                            {k}
                          </dt>
                          <dd className="max-w-[55%] truncate font-mono text-fg" title={v}>
                            {v}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-3.5 py-3">
      <p className="text-2xs text-fg-subtle">{label}</p>
      <p className="mt-0.5 font-mono text-lg font-semibold text-fg">{value}</p>
      {detail && <p className="truncate text-2xs text-fg-muted">{detail}</p>}
    </div>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-surface">
      <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h3 className="text-xs font-semibold text-fg">{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}
