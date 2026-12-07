import { getEngine } from '@jarvis/shared';
import type {
  CassandraClusterInfo,
  CqlKeyspaceObjects,
  DatabaseSchema,
  RoutineInfo,
  TableInfo,
  TriggerInfo,
} from '@jarvis/shared';
import { useStructureLocked } from './use-structure-locked';
import {
  Braces,
  Code2,
  Eraser,
  Eye,
  TextCursorInput,
  Trash2,
  Columns3,
  Hash,
  KeyRound,
  Network,
  Plus,
  Rows3,
  SquareFunction,
  Table2,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { schemaObjectPath, type SchemaTab } from '@/app/paths';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { CqlTableStructure } from '@/features/structure/cassandra/cql-table-structure';
import { structurePath } from '@/features/structure/paths';
import { TableStructure } from '@/features/structure/table-structure';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useExplorerStore } from '@/features/explorer/explorer-store';
import { ObjectActionsButton } from '@/features/explorer/object-actions';
import {
  columnKeys,
  KIND_LABELS,
  routineSignature,
  type KeyBadge,
  type ObjectRef,
} from '@/features/explorer/tree-model';
import { countRowsExactly, useObjectActions } from '@/features/explorer/use-object-actions';
import { cn, formatBytes, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { DefinitionPanel } from './definition-panel';
import { WorkspaceName } from '@/components/names';

// ── Shared layout ────────────────────────────────────────────────────────────

const KIND_ICON = {
  table: Table2,
  view: Eye,
  procedure: Workflow,
  function: SquareFunction,
  trigger: Zap,
} as const;

interface TabSpec {
  id: SchemaTab;
  label: string;
  icon: LucideIcon;
  count?: number;
  content: ReactNode;
}

function DetailsTabs({
  tabs,
  tab,
  onTabChange,
}: {
  tabs: TabSpec[];
  tab: SchemaTab | null;
  onTabChange: (tab: SchemaTab) => void;
}) {
  const value = tabs.some((t) => t.id === tab) ? tab! : tabs[0]!.id;
  return (
    <Tabs
      value={value}
      onValueChange={(next) => onTabChange(next as SchemaTab)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <TabsList aria-label="Details">
        {tabs.map((t) => (
          <TabsTrigger key={t.id} value={t.id}>
            <t.icon /> {t.label}
            {t.count !== undefined && (
              <span className="font-mono text-2xs text-fg-subtle tabular-nums">{t.count}</span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((t) => (
        <TabsContent key={t.id} value={t.id}>
          {t.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function Header({
  object,
  icon: Icon,
  subtitle,
  children,
}: {
  object: ObjectRef;
  icon: LucideIcon;
  subtitle?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border px-4 py-3">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-raised text-accent">
        <Icon className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="truncate font-mono text-sm font-semibold">{object.name}</h2>
          <Badge>{KIND_LABELS[object.kind].one}</Badge>
        </div>
        {subtitle && <div className="mt-0.5 text-xs text-fg-muted">{subtitle}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {children}
        <ObjectActionsButton object={object} className="size-7" />
      </div>
    </header>
  );
}

/** Label/value facts about an object. Values that MySQL does not report are omitted. */
function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  const shown = items.filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (shown.length === 0) return null;
  return (
    <dl className="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-6 gap-y-2 border-b border-border px-4 py-3">
      {shown.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-2xs tracking-wide text-fg-subtle uppercase">{label}</dt>
          <dd className="mt-0.5 text-xs break-words text-fg">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-xs text-fg-muted">{children}</p>;
}

function DataTable({
  label,
  head,
  children,
}: {
  label: string;
  head: string[];
  children: ReactNode;
}) {
  return (
    <table aria-label={label} className="w-full text-left text-xs">
      <thead className="sticky top-0 z-10 bg-surface">
        <tr className="border-b border-border text-2xs tracking-wide text-fg-subtle uppercase">
          {head.map((h) => (
            <th key={h} scope="col" className="px-3 py-2 font-medium first:pl-4">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-border">{children}</tbody>
    </table>
  );
}

const cell = 'px-3 py-1.5 align-top first:pl-4';
const mono = 'font-mono';
const muted = <span className="text-fg-subtle">—</span>;

const BADGE_TONE: Record<KeyBadge, 'warning' | 'accent' | 'success' | 'neutral'> = {
  PK: 'warning',
  FK: 'accent',
  UQ: 'success',
  IDX: 'neutral',
};

function ObjectLink({
  object,
  tab,
  children,
}: {
  object: ObjectRef;
  /** Open this tab of the target, e.g. to keep following relationships. */
  tab?: SchemaTab;
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => void navigate(schemaObjectPath(object, tab))}
      className="rounded-sm font-mono text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {children ?? object.name}
    </button>
  );
}

// ── Tables and views ────────────────────────────────────────────────────────

function RowCount({ table }: { table: TableInfo }) {
  const contextKey = useConnectionStore((s) => `${s.activeId}:${s.schema?.database}`);
  const exact = useExplorerStore((s) => s.counts[contextKey]?.[table.name]);
  const counting = useExplorerStore((s) => s.counting[`${contextKey}|${table.name}`] === true);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 [&>*]:whitespace-nowrap">
      {exact ? (
        <span title={`Exact count, ${formatCount(exact.durationMs)} ms`}>
          {typeof exact.rows === 'number' ? formatCount(exact.rows) : exact.rows}{' '}
          <span className="text-fg-subtle">exact</span>
        </span>
      ) : table.rowEstimate !== null ? (
        <span title="InnoDB's estimate from table statistics">
          ≈ {formatCount(table.rowEstimate)} <span className="text-fg-subtle">estimate</span>
        </span>
      ) : (
        muted
      )}
      <button
        type="button"
        disabled={counting}
        onClick={() => void countRowsExactly(table.name)}
        className="inline-flex items-center gap-1 rounded-sm text-accent hover:underline disabled:text-fg-subtle disabled:no-underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {counting ? <Spinner className="size-3" label="Counting" /> : <Hash className="size-3" />}
        {counting ? 'Counting…' : exact ? 'Recount' : 'Count exactly'}
      </button>
    </span>
  );
}

function ColumnsTable({ table }: { table: TableInfo }) {
  const keys = columnKeys(table);
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const columns = query
    ? table.columns.filter(
        (c) => c.name.toLowerCase().includes(query) || c.columnType.toLowerCase().includes(query),
      )
    : table.columns;
  return (
    <div>
      {table.columns.length > 8 && (
        <div className="px-4 pt-3">
          <input
            type="search"
            aria-label="Filter columns"
            placeholder="Filter columns by name or type"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 w-64 max-w-full rounded-md border border-border-strong bg-surface-raised px-2.5 text-xs placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />
        </div>
      )}
      <DataTable
        label="Columns"
        head={['#', 'Name', 'Type', 'Null', 'Default', 'Extra', 'Comment']}
      >
        {columns.map((c) => (
          <tr key={c.name} className="hover:bg-surface-hover">
            <td className={cn(cell, mono, 'text-fg-subtle tabular-nums')}>{c.position}</td>
            <th scope="row" className={cn(cell, 'font-normal')}>
              <span className="flex flex-wrap items-center gap-1.5">
                <span className={cn(mono, 'text-fg')}>{c.name}</span>
                {keys.get(c.name)?.map((badge) => (
                  <Badge key={badge} tone={BADGE_TONE[badge]} className="font-mono">
                    {badge}
                  </Badge>
                ))}
              </span>
            </th>
            <td className={cn(cell, mono, 'text-fg-muted')}>{c.columnType}</td>
            <td className={cn(cell, 'text-fg-muted')}>{c.nullable ? 'yes' : 'no'}</td>
            <td
              className={cn(cell, mono, 'max-w-48 truncate text-fg-muted')}
              title={c.defaultValue ?? undefined}
            >
              {c.defaultValue ??
                (c.nullable ? <span className="text-fg-subtle">NULL</span> : muted)}
            </td>
            <td className={cn(cell, 'text-fg-muted')}>{c.extra || muted}</td>
            <td className={cn(cell, 'max-w-64 text-fg-muted')}>{c.comment || muted}</td>
          </tr>
        ))}
      </DataTable>
      {columns.length === 0 && <Empty>No column matches “{filter}”.</Empty>}
    </div>
  );
}

function TriggersTable({ triggers }: { triggers: TriggerInfo[] }) {
  return (
    <DataTable label="Triggers" head={['Name', 'Timing', 'Event', 'Order']}>
      {triggers.map((t) => (
        <tr key={t.name} className="hover:bg-surface-hover">
          <th scope="row" className={cn(cell, 'font-normal')}>
            <ObjectLink object={{ kind: 'trigger', name: t.name }} />
          </th>
          <td className={cn(cell, 'text-fg-muted')}>{t.timing}</td>
          <td className={cn(cell, 'text-fg-muted')}>{t.event}</td>
          <td className={cn(cell, mono, 'text-fg-muted')}>{t.actionOrder ?? '—'}</td>
        </tr>
      ))}
    </DataTable>
  );
}

function TableActions({ object }: { object: ObjectRef }) {
  const navigate = useNavigate();
  const actions = useObjectActions(object);
  const engine = useActiveEngine();
  const readOnly = useStructureLocked();
  const action = (id: string) => actions.find((a) => a.id === id);
  const erd = action('erd');
  const query = action('query');
  const table = object.kind === 'table';
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => action('data')?.run()}>
        <Rows3 /> Browse data
      </Button>
      {erd && (
        <Button size="sm" variant="ghost" onClick={erd.run}>
          <Network /> <WorkspaceName id="relationships" />
        </Button>
      )}
      {query && (
        <Button size="sm" variant="ghost" onClick={query.run}>
          <Plus /> Add to query
        </Button>
      )}
      {table && !readOnly && (
        <>
          <div aria-hidden className="mx-0.5 h-5 w-px bg-border" />
          {engine !== 'cassandra' && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void navigate(structurePath(object.name, 'rename'))}
            >
              <TextCursorInput /> Rename
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="hover:text-danger"
            onClick={() => void navigate(structurePath(object.name, 'truncate'))}
          >
            <Eraser /> Truncate
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="hover:text-danger"
            onClick={() => void navigate(structurePath(object.name, 'drop'))}
          >
            <Trash2 /> Drop
          </Button>
        </>
      )}
    </>
  );
}

interface DetailsProps {
  tab: SchemaTab | null;
  onTabChange: (tab: SchemaTab) => void;
}

/** What the tree's sections open on a table: its structure tab. */
const TABLE_TAB: Partial<Record<SchemaTab, SchemaTab>> = {
  constraints: 'foreign-keys',
  relationships: 'foreign-keys',
};

/** Cassandra keyspace objects for the table views, loaded once by Schematics. */
export interface CqlContext {
  objects: CqlKeyspaceObjects | null;
  cluster: CassandraClusterInfo | null;
  onChanged: () => void;
}

export function TableDetails({
  schema,
  table,
  tab,
  onTabChange,
  cql,
}: DetailsProps & { schema: DatabaseSchema; table: TableInfo; cql?: CqlContext }) {
  const readOnly = useStructureLocked();
  const engine = getEngine(useActiveEngine());
  const object: ObjectRef = { kind: table.type, name: table.name };
  const definition: TabSpec = {
    id: 'definition',
    label: 'Definition',
    icon: Code2,
    content: <DefinitionPanel object={object} />,
  };

  if (table.type === 'view') {
    const columns: TabSpec = {
      id: 'columns',
      label: 'Columns',
      icon: Columns3,
      count: table.columns.length,
      content: <ColumnsTable table={table} />,
    };
    return (
      <>
        <Header object={object} icon={KIND_ICON.view} subtitle={`${table.columns.length} columns`}>
          <TableActions object={object} />
        </Header>
        <DetailsTabs tabs={[columns, definition]} tab={tab} onTabChange={onTabChange} />
      </>
    );
  }

  if (cql) {
    // Cassandra: columns with their key roles, indexes, views and options, all editable.
    const cqlTable = cql.objects?.tables.find((t) => t.name === table.name);
    const structure: TabSpec = {
      id: 'structure',
      label: 'Structure',
      icon: Columns3,
      content: cqlTable ? (
        <CqlTableStructure
          objects={cql.objects!}
          table={cqlTable}
          cluster={cql.cluster}
          readOnly={readOnly}
          onChanged={cql.onChanged}
        />
      ) : (
        <div role="status" className="flex items-center gap-2 px-4 py-6 text-xs text-fg-muted">
          <Spinner label={`Reading ${table.name}`} /> Reading {table.name}…
        </div>
      ),
    };
    return (
      <>
        <Header object={object} icon={KIND_ICON.table} subtitle={table.comment || undefined}>
          <TableActions object={object} />
        </Header>
        <DetailsTabs tabs={[structure, definition]} tab={tab} onTabChange={onTabChange} />
      </>
    );
  }

  if (!engine.ddlTools) {
    return (
      <BrowseOnlyTable table={table} tab={tab} onTabChange={onTabChange} definition={definition} />
    );
  }

  const triggers = schema.triggers.filter((t) => t.table === table.name);
  const size = table.dataBytes === null ? null : table.dataBytes + (table.indexBytes ?? 0);
  return (
    <>
      <Header object={object} icon={KIND_ICON.table} subtitle={table.comment || undefined}>
        <TableActions object={object} />
      </Header>
      <Facts
        items={[
          ['Rows', <RowCount key="rows" table={table} />],
          ['Columns', formatCount(table.columns.length)],
          [
            'Primary key',
            table.primaryKey.length > 0 ? (
              <span className="font-mono">{table.primaryKey.join(', ')}</span>
            ) : (
              <span className="text-warning">none</span>
            ),
          ],
          ['Engine', table.engine],
          [
            'Size',
            size === null
              ? null
              : `${formatBytes(size)} (data ${formatBytes(table.dataBytes ?? 0)}, indexes ${formatBytes(table.indexBytes ?? 0)})`,
          ],
          ['Collation', table.collation],
          [
            'Next auto-increment',
            table.autoIncrement === null ? null : formatCount(table.autoIncrement),
          ],
          ['Created', table.createdAt],
          ['Last updated', table.updatedAt],
        ]}
      />
      <TableStructure
        schema={schema}
        table={table}
        tab={(tab && TABLE_TAB[tab]) ?? tab ?? 'columns'}
        onTabChange={(next) => onTabChange(next as SchemaTab)}
        extraTabs={
          triggers.length > 0
            ? [
                {
                  id: 'triggers',
                  label: 'Triggers',
                  icon: Zap,
                  count: triggers.length,
                  content: <TriggersTable triggers={triggers} />,
                },
              ]
            : []
        }
      />
    </>
  );
}

/**
 * A table of an engine whose structure is changed in the Workshop (ClickHouse, an
 * Elasticsearch index): its facts, columns or fields, skipping indexes, and definition.
 */
function BrowseOnlyTable({
  table,
  tab,
  onTabChange,
  definition,
}: DetailsProps & { table: TableInfo; definition: TabSpec }) {
  const engine = getEngine(useActiveEngine());
  const elastic = engine.id === 'elasticsearch';
  const object: ObjectRef = { kind: table.type, name: table.name };
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const size = table.dataBytes;
  const secondary = table.indexes.filter((i) => !i.primary);
  const tabs: TabSpec[] = [
    {
      id: 'columns',
      label: cap(engine.columnNounPlural),
      icon: Columns3,
      count: table.columns.length,
      content: <ColumnsTable table={table} />,
    },
    ...(secondary.length > 0
      ? [
          {
            id: 'indexes' as SchemaTab,
            label: 'Skipping indexes',
            icon: KeyRound,
            count: secondary.length,
            content: (
              <DataTable label="Skipping indexes" head={['Name', 'Type', 'Expression']}>
                {secondary.map((ix) => (
                  <tr key={ix.name} className="hover:bg-surface-hover">
                    <th scope="row" className={cn(cell, mono, 'font-normal text-fg')}>
                      {ix.name}
                    </th>
                    <td className={cn(cell, mono, 'text-fg-muted')}>{ix.type}</td>
                    <td className={cn(cell, mono, 'text-fg-muted')}>
                      {ix.columns.map((c) => c.name ?? '(expression)').join(', ')}
                    </td>
                  </tr>
                ))}
              </DataTable>
            ),
          },
        ]
      : []),
    { ...definition, label: elastic ? 'Settings & mappings' : 'Definition' },
  ];
  return (
    <>
      <Header object={object} icon={KIND_ICON.table} subtitle={table.comment || undefined}>
        <TableActions object={object} />
      </Header>
      <Facts
        items={[
          [cap(engine.rowNounPlural), <RowCount key="rows" table={table} />],
          [cap(engine.columnNounPlural), formatCount(table.columns.length)],
          [
            elastic ? 'Document key' : 'Sorting key',
            table.primaryKey.length > 0 ? (
              <span className="font-mono">{table.primaryKey.join(', ')}</span>
            ) : (
              'none'
            ),
          ],
          [elastic ? 'Kind' : 'Engine', table.engine],
          ['Size', size === null ? null : formatBytes(size)],
          ['Created', table.createdAt],
          ['Last updated', table.updatedAt],
        ]}
      />
      <DetailsTabs tabs={tabs} tab={tab} onTabChange={onTabChange} />
    </>
  );
}

// ── Routines and triggers ───────────────────────────────────────────────────

export function RoutineDetails({
  routine,
  tab,
  onTabChange,
}: DetailsProps & { routine: RoutineInfo }) {
  const object: ObjectRef = { kind: routine.type, name: routine.name };
  return (
    <>
      <Header
        object={object}
        icon={KIND_ICON[routine.type]}
        subtitle={<span className="font-mono">{routineSignature(routine)}</span>}
      />
      <Facts
        items={[
          [
            'Returns',
            routine.returns ? <span className="font-mono">{routine.returns}</span> : null,
          ],
          ['Deterministic', routine.deterministic ? 'yes' : 'no'],
          ['SQL data access', routine.dataAccess.toLowerCase()],
          ['Security', routine.securityType.toLowerCase()],
          [
            'Definer',
            routine.definer ? <span className="font-mono">{routine.definer}</span> : null,
          ],
          ['Created', routine.createdAt],
          ['Modified', routine.modifiedAt],
          ['Comment', routine.comment],
        ]}
      />
      <DetailsTabs
        tab={tab}
        onTabChange={onTabChange}
        tabs={[
          {
            id: 'parameters',
            label: 'Parameters',
            icon: Braces,
            count: routine.parameters.length,
            content:
              routine.parameters.length === 0 ? (
                <Empty>This {routine.type} takes no parameters.</Empty>
              ) : (
                <DataTable
                  label="Parameters"
                  head={
                    routine.type === 'procedure'
                      ? ['#', 'Name', 'Mode', 'Type']
                      : ['#', 'Name', 'Type']
                  }
                >
                  {routine.parameters.map((p, index) => (
                    <tr key={p.name} className="hover:bg-surface-hover">
                      <td className={cn(cell, mono, 'text-fg-subtle')}>{index + 1}</td>
                      <th scope="row" className={cn(cell, mono, 'font-normal text-fg')}>
                        {p.name}
                      </th>
                      {routine.type === 'procedure' && (
                        <td className={cell}>
                          <Badge tone={p.mode === 'IN' ? 'neutral' : 'accent'}>{p.mode}</Badge>
                        </td>
                      )}
                      <td className={cn(cell, mono, 'text-fg-muted')}>{p.dataType}</td>
                    </tr>
                  ))}
                </DataTable>
              ),
          },
          {
            id: 'definition',
            label: 'Definition',
            icon: Code2,
            content: <DefinitionPanel object={object} />,
          },
        ]}
      />
    </>
  );
}

export function TriggerDetails({
  trigger,
  tab,
  onTabChange,
}: DetailsProps & { trigger: TriggerInfo }) {
  const object: ObjectRef = { kind: 'trigger', name: trigger.name };
  return (
    <>
      <Header
        object={object}
        icon={KIND_ICON.trigger}
        subtitle={
          <>
            {trigger.timing.toLowerCase()} {trigger.event.toLowerCase()} on{' '}
            <ObjectLink object={{ kind: 'table', name: trigger.table }} />
          </>
        }
      />
      <Facts
        items={[
          ['Table', <ObjectLink key="t" object={{ kind: 'table', name: trigger.table }} />],
          ['Timing', trigger.timing],
          ['Event', trigger.event],
          ['Order', trigger.actionOrder === null ? null : String(trigger.actionOrder)],
          [
            'Definer',
            trigger.definer ? <span className="font-mono">{trigger.definer}</span> : null,
          ],
          ['Created', trigger.createdAt],
        ]}
      />
      <DetailsTabs
        tab={tab}
        onTabChange={onTabChange}
        tabs={[
          {
            id: 'definition',
            label: 'Definition',
            icon: Code2,
            content: <DefinitionPanel object={object} />,
          },
        ]}
      />
    </>
  );
}
