import {
  getEngine,
  type DatabaseEngine,
  type DatabaseOverview,
  type DatabaseSchema,
  type TableInfo,
} from '@jarvis/shared';
import {
  Blocks,
  Eye,
  KeyRound,
  Link2,
  RefreshCw,
  Server,
  SquareTerminal,
  Table2,
} from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  formatMs,
  outcomeText,
  sqlSummary,
  STATUS_CLASS,
  STATUS_ICON,
  STATUS_LABEL,
} from '@/features/history/history-format';
import { useOpenQuery } from '@/features/saved/use-open-query';
import { cn, formatBytes, formatCount, formatDuration, formatRelativeTime } from '@/lib/utils';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { useConnectionStore } from '@/stores/connection-store';
import { schemaMetrics, tableBytes, type SchemaMetrics } from './metrics';
import { RelationshipMap } from './relationship-map';
import { useDatabaseOverview, useRecentRuns } from './use-overview-data';
import { WorkspaceName } from '@/components/names';

const LIST_LIMIT = 10;

/**
 * The Overview dashboard: the active database at a glance, from real metadata only —
 * the introspected schema plus what the server reports (version, status counters,
 * sizes). Anything the account may not read is said to be unavailable, never guessed.
 */
export function SchemaSummary({ schema }: { schema: DatabaseSchema }) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const metrics = useMemo(() => schemaMetrics(schema), [schema]);
  if (!connectionId) return null;
  return <Dashboard schema={schema} metrics={metrics} connectionId={connectionId} />;
}

function Dashboard({
  schema,
  metrics,
  connectionId,
}: {
  schema: DatabaseSchema;
  metrics: SchemaMetrics;
  connectionId: string;
}) {
  const { state: overview, reload } = useDatabaseOverview(
    connectionId,
    schema.database,
    schema.loadedAt,
  );
  const server = overview.status === 'ready' ? overview.data : null;
  const engine = getEngine(useActiveEngine());
  const mysql = engine.id === 'mysql';
  const cassandra = engine.id === 'cassandra';
  // Engines without foreign keys (ClickHouse, Elasticsearch) skip the relationship cards.
  const relational = engine.workspaces.includes('relationships');
  const size = server?.sizes
    ? server.sizes.dataBytes + server.sizes.indexBytes
    : metrics.dataBytes + metrics.indexBytes;

  const stats: { label: string; value: string; hint?: string }[] = [
    { label: capitalize(engine.tableNounPlural), value: formatCount(metrics.tables) },
    {
      label: engine.id === 'elasticsearch' ? 'Aliases' : 'Views',
      value: formatCount(metrics.views),
    },
    { label: capitalize(engine.columnNounPlural), value: formatCount(metrics.columns) },
    { label: 'Relationships', value: formatCount(metrics.relationships) },
    {
      label: 'Routines',
      value: formatCount(metrics.routines),
      hint: `${metrics.procedures} procedures, ${metrics.functions} functions`,
    },
    { label: 'Triggers', value: formatCount(metrics.triggers) },
    ...(mysql
      ? [
          {
            label: 'Events',
            value: server && server.eventCount !== null ? formatCount(server.eventCount) : '—',
            hint: server && server.eventCount === null ? 'Not readable by this account' : undefined,
          },
        ]
      : []),
    cassandra
      ? {
          label: 'Size',
          value: '—',
          hint: 'Cassandra reports sizes per node (nodetool tablestats)',
        }
      : {
          label: 'Size',
          value: formatBytes(size),
          hint: `Data + indexes, as ${engine.label} reports it`,
        },
  ].filter(
    (s) =>
      !(s.label === 'Relationships' && !engine.workspaces.includes('relationships')) &&
      !((s.label === 'Routines' || s.label === 'Triggers') && !engine.routines),
  );

  return (
    <div className="flex flex-col gap-4">
      <dl
        aria-label="Schema totals"
        className={cn(
          'grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-border bg-border shadow-raised',
          stats.length === 8
            ? 'lg:grid-cols-8'
            : stats.length === 7
              ? 'lg:grid-cols-7'
              : 'lg:grid-cols-6',
        )}
      >
        {stats.map(({ label, value, hint }) => (
          <div key={label} className="bg-surface px-3 py-2.5" title={hint}>
            <dt className="text-2xs tracking-wide text-fg-subtle uppercase">{label}</dt>
            <dd className="mt-0.5 font-mono text-base text-fg tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 lg:grid-cols-2">
        <ServerCard overview={overview} onReload={reload} />
        {!cassandra && <StorageCard metrics={metrics} server={server} engine={engine.id} />}
        {!cassandra && (
          <Card
            title={`Largest ${engine.tableNounPlural}`}
            note={
              engine.id === 'elasticsearch'
                ? 'Store size, replicas included'
                : engine.id === 'clickhouse'
                  ? 'Bytes on disk'
                  : 'Data + indexes'
            }
          >
            {metrics.largest.length === 0 ? (
              <Empty>No table sizes are reported.</Empty>
            ) : (
              <BarList
                items={metrics.largest.map(({ table, bytes }) => ({
                  key: table.name,
                  label: table.name,
                  value: bytes,
                  display: formatBytes(bytes),
                  detail:
                    table.rowEstimate === null
                      ? undefined
                      : `≈ ${formatCount(table.rowEstimate)} ${engine.rowNounPlural}`,
                }))}
              />
            )}
          </Card>
        )}
        {!cassandra && relational && (
          <Card title="Most connected tables" note="Declared foreign keys">
            <RelationshipMap schema={schema} degrees={metrics.mostConnected} />
            {metrics.mostConnected.length > 0 && (
              <BarList
                items={metrics.mostConnected.map((d) => ({
                  key: d.name,
                  label: d.name,
                  value: d.total,
                  display: formatCount(d.total),
                  detail: `${d.outgoing} out · ${d.incoming} in`,
                }))}
              />
            )}
          </Card>
        )}
        {(relational || cassandra) && (
          <Card title="Worth a look">
            <NameList
              title="Tables without a primary key"
              tone="warning"
              tables={metrics.withoutPrimaryKey}
              empty="Every table has a primary key."
            />
            {!cassandra && (
              <NameList
                title="Tables without relationships"
                tables={metrics.withoutRelationships}
                empty="Every table references or is referenced by another."
              />
            )}
          </Card>
        )}
        {mysql && (
          <Card title="Engines and collations">
            <Chips title="Storage engines" items={metrics.engines} unit="table" />
            <Chips title="Table collations" items={metrics.tableCollations} unit="table" />
            {server && !server.unavailable.includes('collations') && (
              <Chips
                title="Column collations"
                items={server.columnCollations.map((c) => ({
                  name: c.collation,
                  tables: c.columns,
                }))}
                unit="column"
              />
            )}
          </Card>
        )}
      </div>

      <RecentRuns connectionId={connectionId} database={schema.database} />
      <TablesTable schema={schema} />
    </div>
  );
}

function Card({
  title,
  note,
  action,
  children,
  className,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-raised',
        className,
      )}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3.5">
        <h2 className="text-xs font-semibold">{title}</h2>
        {note && <span className="text-2xs text-fg-subtle">{note}</span>}
        <span className="ml-auto">{action}</span>
      </header>
      <div className="flex flex-col gap-3 p-3.5">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-3 text-center text-xs text-fg-muted">{children}</p>;
}

const statusValue = (overview: DatabaseOverview, name: string): number | null => {
  const raw = overview.status.find((s) => s.name === name)?.value;
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) ? n : null;
};
const variableValue = (overview: DatabaseOverview, name: string) =>
  overview.variables.find((v) => v.name === name)?.value ?? null;

function ServerCard({
  overview,
  onReload,
}: {
  overview: ReturnType<typeof useDatabaseOverview>['state'];
  onReload: () => void;
}) {
  const engineId = useActiveEngine() ?? 'mysql';
  const action = (
    <Button size="icon-xs" variant="ghost" aria-label="Refresh server status" onClick={onReload}>
      <RefreshCw />
    </Button>
  );
  if (overview.status === 'loading') {
    return (
      <Card title="Server" action={action}>
        <div role="status" className="flex items-center gap-2 py-3 text-xs text-fg-muted">
          <Spinner label="Reading server status" /> Reading server status…
        </div>
      </Card>
    );
  }
  if (overview.status === 'error') {
    return (
      <Card title="Server" action={action}>
        <p role="alert" className="text-xs text-danger">
          Could not read server metadata. {overview.message}
        </p>
      </Card>
    );
  }
  const o = overview.data;
  const genericStatus = engineId === 'clickhouse' || engineId === 'elasticsearch';
  const uptime = o.server.uptimeSeconds;
  const questions = statusValue(o, 'Questions');
  const maxConnections = variableValue(o, 'max_connections');
  const threads = statusValue(o, 'Threads_connected');
  const bufferPool = variableValue(o, 'innodb_buffer_pool_size');
  const bytesIn = statusValue(o, 'Bytes_received');
  const bytesOut = statusValue(o, 'Bytes_sent');

  const rows: [string, ReactNode][] = [];
  if (o.server.version) {
    rows.push([
      'Version',
      <>
        {o.server.version}
        {o.server.versionComment && (
          <span className="text-fg-subtle"> · {o.server.versionComment}</span>
        )}
      </>,
    ]);
  }
  if (uptime !== null) rows.push(['Uptime', formatDuration(uptime)]);
  if (threads !== null) {
    rows.push([
      'Connections',
      `${formatCount(threads)} open${maxConnections ? ` of ${formatCount(Number(maxConnections))} allowed` : ''}`,
    ]);
  }
  const running = statusValue(o, 'Threads_running');
  if (running !== null) rows.push(['Running now', formatCount(running)]);
  const maxUsed = statusValue(o, 'Max_used_connections');
  if (maxUsed !== null) rows.push(['Peak connections', formatCount(maxUsed)]);
  if (questions !== null) {
    rows.push([
      'Statements',
      `${formatCount(questions)}${uptime ? ` · ${(questions / uptime).toFixed(1)}/s average` : ''}`,
    ]);
  }
  const slow = statusValue(o, 'Slow_queries');
  if (slow !== null) rows.push(['Slow queries', formatCount(slow)]);
  const aborted = statusValue(o, 'Aborted_connects');
  if (aborted !== null) rows.push(['Failed connects', formatCount(aborted)]);
  if (bytesIn !== null && bytesOut !== null) {
    rows.push(['Traffic', `${formatBytes(bytesIn)} in · ${formatBytes(bytesOut)} out`]);
  }
  if ((o.charset || o.collation) && engineId !== 'elasticsearch') {
    rows.push([
      engineId === 'clickhouse' ? 'Database engine' : 'Database default',
      [o.charset, o.collation].filter(Boolean).join(' · '),
    ]);
  }
  const engine = variableValue(o, 'default_storage_engine');
  if (engine) rows.push(['Default engine', engine]);
  if (bufferPool) rows.push(['Buffer pool', formatBytes(Number(bufferPool))]);
  // ClickHouse and Elasticsearch report their own metrics: shown as they come.
  if (genericStatus) {
    for (const { name, value } of [...o.status, ...o.variables]) {
      rows.push([humanize(name), value]);
    }
  }

  const hidden = o.unavailable.filter((s) => s === 'status' || s === 'variables' || s === 'server');
  return (
    <Card
      title="Server"
      note={`read ${formatRelativeTime(Date.parse(o.loadedAt))}`}
      action={action}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-subtle">{label}</dt>
            <dd className="min-w-0 truncate font-mono text-fg-muted">{value}</dd>
          </div>
        ))}
      </dl>
      {hidden.length > 0 && (
        <p className="text-2xs text-fg-subtle">
          This account may not read{' '}
          {hidden
            .map((s) =>
              s === 'status'
                ? 'server status'
                : s === 'variables'
                  ? 'server settings'
                  : 'the server version',
            )
            .join(' or ')}
          , so those values are not shown.
        </p>
      )}
    </Card>
  );
}

function StorageCard({
  metrics,
  server,
  engine,
}: {
  metrics: SchemaMetrics;
  server: DatabaseOverview | null;
  engine: DatabaseEngine;
}) {
  const sizes = server?.sizes ?? {
    dataBytes: metrics.dataBytes,
    indexBytes: metrics.indexBytes,
    freeBytes: 0,
  };
  const def = getEngine(engine);
  const parts = [
    {
      label: engine === 'clickhouse' ? 'On disk' : 'Data',
      bytes: sizes.dataBytes,
      className: 'bg-accent',
    },
    { label: 'Indexes', bytes: sizes.indexBytes, className: 'bg-success' },
    {
      // ClickHouse reports what compression saves where others report unused space.
      label: engine === 'clickhouse' ? 'Saved by compression' : 'Allocated, unused',
      bytes: sizes.freeBytes,
      className: 'bg-border-strong',
    },
  ].filter((p) => p.bytes > 0);
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  return (
    <Card
      title="Storage"
      note={
        engine === 'mysql'
          ? 'InnoDB statistics'
          : engine === 'clickhouse'
            ? 'Active parts, compressed'
            : engine === 'elasticsearch'
              ? 'Store size of the cluster'
              : 'Table and index sizes'
      }
    >
      {total === 0 ? (
        <Empty>The server reports no storage here.</Empty>
      ) : (
        <>
          <div
            role="img"
            aria-label={parts.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(', ')}
            className="flex h-2.5 overflow-hidden rounded-full bg-surface-raised"
          >
            {parts.map((p) => (
              <span
                key={p.label}
                className={p.className}
                style={{ width: `${(p.bytes / total) * 100}%` }}
              />
            ))}
          </div>
          <ul className="flex flex-col gap-1 text-xs">
            {parts.map((p) => (
              <li key={p.label} className="flex items-center gap-2">
                <span aria-hidden className={cn('size-2 rounded-sm', p.className)} />
                <span className="text-fg-muted">{p.label}</span>
                <span className="ml-auto font-mono text-fg tabular-nums">
                  {formatBytes(p.bytes)}
                </span>
                <span className="w-10 text-right font-mono text-2xs text-fg-subtle tabular-nums">
                  {Math.round((p.bytes / total) * 100)}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="text-2xs text-fg-subtle">
        ≈ {formatCount(metrics.rowEstimate)} {def.rowNounPlural} across{' '}
        {formatCount(metrics.tables)} {def.tableNounPlural}
        (estimates).
      </p>
    </Card>
  );
}

function BarList({
  items,
}: {
  items: { key: string; label: string; value: number; display: string; detail?: string }[];
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((item) => (
        <li key={item.key} className="flex flex-col gap-0.5">
          <span className="flex items-baseline gap-2 text-xs">
            <span className="min-w-0 truncate font-mono text-fg">{item.label}</span>
            {item.detail && <span className="shrink-0 text-2xs text-fg-subtle">{item.detail}</span>}
            <span className="ml-auto shrink-0 font-mono text-fg-muted tabular-nums">
              {item.display}
            </span>
          </span>
          <span aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-raised">
            <span
              className="block h-full rounded-full bg-accent/70"
              style={{ width: `${(item.value / max) * 100}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

function NameList({
  title,
  tables,
  empty,
  tone,
}: {
  title: string;
  tables: TableInfo[];
  empty: string;
  tone?: 'warning';
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
        {title}
        <Badge tone={tables.length > 0 && tone ? tone : 'neutral'}>{tables.length}</Badge>
      </h3>
      {tables.length === 0 ? (
        <p className="text-xs text-fg-muted">{empty}</p>
      ) : (
        <p className="font-mono text-xs leading-5 text-fg-muted">
          {tables
            .slice(0, LIST_LIMIT)
            .map((t) => t.name)
            .join(', ')}
          {tables.length > LIST_LIMIT && (
            <span className="font-sans text-fg-subtle">
              {' '}
              and {formatCount(tables.length - LIST_LIMIT)} more
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function Chips({
  title,
  items,
  unit,
}: {
  title: string;
  items: { name: string; tables: number }[];
  unit: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">{title}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-fg-muted">None reported.</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {items.map((item) => (
            <Badge key={item.name} className="font-mono">
              {item.name}
              <span className="text-fg-subtle">
                {formatCount(item.tables)} {unit}
                {item.tables === 1 ? '' : 's'}
              </span>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

function RecentRuns({ connectionId, database }: { connectionId: string; database: string }) {
  const runs = useRecentRuns(connectionId, database);
  const openQuery = useOpenQuery();
  return (
    <Card title="Recent query activity" note={`in ${database}`}>
      {runs.status === 'loading' ? (
        <div role="status" className="flex items-center gap-2 text-xs text-fg-muted">
          <Spinner label="Loading activity" /> Loading activity…
        </div>
      ) : runs.status === 'error' ? (
        <p className="text-xs text-danger">Could not load the history. {runs.message}</p>
      ) : runs.data.length === 0 ? (
        <Empty>
          No queries have been run here from the <WorkspaceName id="query" /> yet.
        </Empty>
      ) : (
        <ul className="-mx-1.5 flex flex-col">
          {runs.data.map((entry) => {
            const Icon = STATUS_ICON[entry.status];
            const Mode = entry.mode === 'visual' ? Blocks : SquareTerminal;
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => void openQuery(entry)}
                  className="flex w-full items-center gap-2.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Icon
                    aria-label={STATUS_LABEL[entry.status]}
                    className={cn('size-3.5 shrink-0', STATUS_CLASS[entry.status])}
                  />
                  <Mode className="size-3 shrink-0 text-fg-subtle" />
                  <span className="min-w-0 flex-1 truncate font-mono text-fg">
                    {sqlSummary(entry)}
                  </span>
                  <span
                    className={cn(
                      'max-w-56 shrink-0 truncate text-2xs',
                      entry.status === 'error' ? 'text-danger' : 'text-fg-subtle',
                    )}
                  >
                    {outcomeText(entry)}
                  </span>
                  <span className="w-28 shrink-0 text-right text-2xs text-fg-subtle tabular-nums">
                    {formatMs(entry.durationMs)} · {formatRelativeTime(Date.parse(entry.startedAt))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const ROW_NOTE = {
  mysql: 'Row counts are InnoDB estimates',
  postgres: 'Row counts are planner estimates (updated by ANALYZE)',
  cassandra: 'Cassandra keeps no row counts',
  clickhouse: 'Row counts from table metadata',
  elasticsearch: 'Document counts include replicas’ primaries only',
} as const;

function TablesTable({ schema }: { schema: DatabaseSchema }) {
  const engine = useActiveEngine() ?? 'mysql';
  const objectsTitle = engine === 'elasticsearch' ? 'Indices and aliases' : 'Tables and views';
  const def = getEngine(engine);
  const relational = def.workspaces.includes('relationships');
  return (
    <section
      aria-label={objectsTitle}
      className="overflow-hidden rounded-lg border border-border bg-surface shadow-raised"
    >
      <header className="flex h-9 items-center justify-between border-b border-border px-3.5">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold">
          <Server className="size-3.5 text-fg-subtle" /> {objectsTitle}
        </h2>
        <span className="text-2xs text-fg-subtle">{ROW_NOTE[engine]}</span>
      </header>
      {schema.tables.length === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-fg-muted">
          This {getEngine(engine).databaseNoun} has no {objectsTitle.toLowerCase()}.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border text-2xs tracking-wide text-fg-subtle uppercase">
                <th scope="col" className="px-4 py-2 font-medium">
                  Name
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  {engine === 'elasticsearch' ? 'Document key' : 'Primary key'}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {capitalize(def.columnNounPlural)}
                </th>
                {relational && (
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Foreign keys
                  </th>
                )}
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {capitalize(def.rowNounPlural)}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Size
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Engine
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {schema.tables.map((table) => (
                <TableRow
                  key={table.name}
                  table={table}
                  relational={relational}
                  viewLabel={engine === 'elasticsearch' ? 'Alias' : 'View'}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function TableRow({
  table,
  relational,
  viewLabel,
}: {
  table: TableInfo;
  relational: boolean;
  viewLabel: string;
}) {
  const isView = table.type === 'view';
  const Icon = isView ? Eye : Table2;
  const size = tableBytes(table);
  return (
    <tr className="transition-colors hover:bg-surface-hover">
      <th scope="row" className="px-4 py-2 font-normal">
        <span className="flex items-center gap-2">
          <Icon className="size-3.5 shrink-0 text-fg-subtle" />
          <span className="font-mono text-fg">{table.name}</span>
          {isView && <Badge>{viewLabel}</Badge>}
        </span>
      </th>
      <td className="px-3 py-2">
        {table.primaryKey.length > 0 ? (
          <span className="flex items-center gap-1.5 font-mono text-fg-muted">
            <KeyRound className="size-3 shrink-0 text-warning" />
            {table.primaryKey.join(', ')}
          </span>
        ) : (
          <span className="text-fg-subtle">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-right font-mono text-fg-muted tabular-nums">
        {table.columns.length}
      </td>
      {relational && (
        <td className="px-3 py-2 text-right font-mono tabular-nums">
          {table.foreignKeys.length > 0 ? (
            <span className="inline-flex items-center gap-1 text-accent">
              <Link2 className="size-3" />
              {table.foreignKeys.length}
            </span>
          ) : (
            <span className="text-fg-subtle">—</span>
          )}
        </td>
      )}
      <td className="px-3 py-2 text-right font-mono text-fg-muted tabular-nums">
        {table.rowEstimate === null ? (
          <span className="text-fg-subtle">—</span>
        ) : (
          `≈ ${formatCount(table.rowEstimate)}`
        )}
      </td>
      <td className="px-3 py-2 text-right font-mono text-fg-muted tabular-nums">
        {size === null ? <span className="text-fg-subtle">—</span> : formatBytes(size)}
      </td>
      <td className="px-4 py-2 text-fg-muted">
        {table.engine ?? <span className="text-fg-subtle">—</span>}
      </td>
    </tr>
  );
}

/** `number_of_data_nodes` → "Number of data nodes"; `MemoryTracking` → "Memory tracking". */
function humanize(name: string): string {
  const spaced = name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
