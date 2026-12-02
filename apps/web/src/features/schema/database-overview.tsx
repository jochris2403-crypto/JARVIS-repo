import type { DatabaseSchema, TableInfo } from '@jarvis/shared';
import { ArrowDown, ArrowUp, Database, Eye, KeyRound, Table2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { schemaObjectPath } from '@/app/paths';
import { Badge } from '@/components/ui/badge';
import { constraintCount, tableRelationships } from '@/features/explorer/tree-model';
import { cn, formatBytes, formatCount } from '@/lib/utils';

type SortKey =
  'name' | 'type' | 'rows' | 'columns' | 'indexes' | 'relationships' | 'size' | 'engine';

interface Row {
  table: TableInfo;
  relationships: number;
  size: number | null;
}

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: 'name', label: 'Name' },
  { key: 'type', label: 'Type' },
  { key: 'rows', label: 'Rows (est.)', numeric: true },
  { key: 'columns', label: 'Columns', numeric: true },
  { key: 'indexes', label: 'Indexes', numeric: true },
  { key: 'relationships', label: 'Relationships', numeric: true },
  { key: 'size', label: 'Size', numeric: true },
  { key: 'engine', label: 'Engine' },
];

function sortValue(row: Row, key: SortKey): string | number {
  switch (key) {
    case 'name':
      return row.table.name.toLowerCase();
    case 'type':
      return row.table.type;
    case 'rows':
      return row.table.rowEstimate ?? -1;
    case 'columns':
      return row.table.columns.length;
    case 'indexes':
      return row.table.indexes.length;
    case 'relationships':
      return row.relationships;
    case 'size':
      return row.size ?? -1;
    case 'engine':
      return row.table.engine ?? '';
  }
}

/** What the Schema Explorer shows before an object is chosen: the database at a glance. */
export function DatabaseOverview({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: 'name',
    descending: false,
  });

  const rows = useMemo<Row[]>(
    () =>
      schema.tables.map((table) => {
        const { outgoing, incoming } = tableRelationships(schema, table.name);
        return {
          table,
          relationships: outgoing.length + incoming.length,
          size: table.dataBytes === null ? null : table.dataBytes + (table.indexBytes ?? 0),
        };
      }),
    [schema],
  );
  const sorted = useMemo(() => {
    const direction = sort.descending ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      if (x < y) return -direction;
      if (x > y) return direction;
      return a.table.name.localeCompare(b.table.name);
    });
  }, [rows, sort]);

  const tables = schema.tables.filter((t) => t.type === 'table');
  const totalBytes = rows.reduce((sum, r) => sum + (r.size ?? 0), 0);
  const withoutPrimaryKey = tables.filter((t) => t.primaryKey.length === 0);
  const stats: [string, string][] = [
    ['Tables', formatCount(tables.length)],
    ['Views', formatCount(schema.tables.length - tables.length)],
    ['Procedures', formatCount(schema.routines.filter((r) => r.type === 'procedure').length)],
    ['Functions', formatCount(schema.routines.filter((r) => r.type === 'function').length)],
    ['Triggers', formatCount(schema.triggers.length)],
    ['Columns', formatCount(schema.tables.reduce((n, t) => n + t.columns.length, 0))],
    ['Foreign keys', formatCount(schema.relationships.length)],
    ['Constraints', formatCount(tables.reduce((n, t) => n + constraintCount(t), 0))],
    ['Size', formatBytes(totalBytes)],
  ];

  const toggleSort = (key: SortKey) =>
    setSort((s) => ({
      key,
      descending:
        s.key === key ? !s.descending : COLUMNS.find((c) => c.key === key)?.numeric === true,
    }));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
        <div className="flex size-8 items-center justify-center rounded-md border border-border-strong bg-surface-raised text-accent">
          <Database className="size-4" />
        </div>
        <div className="min-w-0">
          <h2 className="truncate font-mono text-sm font-semibold">{schema.database}</h2>
          <p className="text-xs text-fg-muted">
            Choose an object in the tree to see its columns, indexes, constraints, relationships and
            definition.
          </p>
        </div>
      </header>

      <dl
        aria-label="Database totals"
        className="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-px border-b border-border bg-border"
      >
        {stats.map(([label, value]) => (
          <div key={label} className="bg-surface px-4 py-2.5">
            <dt className="text-2xs tracking-wide text-fg-subtle uppercase">{label}</dt>
            <dd className="mt-0.5 font-mono text-base text-fg tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {withoutPrimaryKey.length > 0 && (
        <p className="flex items-center gap-1.5 border-b border-border px-4 py-2 text-xs text-warning">
          <KeyRound className="size-3.5" />
          {withoutPrimaryKey.length === 1
            ? `1 table has no primary key: ${withoutPrimaryKey[0]!.name}`
            : `${withoutPrimaryKey.length} tables have no primary key`}
        </p>
      )}

      {schema.tables.length === 0 ? (
        <p className="px-4 py-8 text-center text-xs text-fg-muted">
          {schema.database} has no tables or views.
        </p>
      ) : (
        <table aria-label="Tables and views" className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-border">
              {COLUMNS.map((column) => {
                const active = sort.key === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                    className={cn(
                      'px-3 py-1.5 font-medium first:pl-4',
                      column.numeric && 'text-right',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-sm text-2xs tracking-wide uppercase hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                        active ? 'text-fg' : 'text-fg-subtle',
                      )}
                    >
                      {column.label}
                      {active &&
                        (sort.descending ? (
                          <ArrowDown className="size-3" />
                        ) : (
                          <ArrowUp className="size-3" />
                        ))}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sorted.map(({ table, relationships, size }) => {
              const Icon = table.type === 'view' ? Eye : Table2;
              return (
                <tr key={table.name} className="hover:bg-surface-hover">
                  <th scope="row" className="px-3 py-1.5 pl-4 font-normal">
                    <button
                      type="button"
                      onClick={() =>
                        void navigate(schemaObjectPath({ kind: table.type, name: table.name }))
                      }
                      className="inline-flex items-center gap-2 rounded-sm font-mono text-fg hover:text-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <Icon className="size-3.5 shrink-0 text-fg-subtle" />
                      {table.name}
                    </button>
                  </th>
                  <td className="px-3 py-1.5">
                    {table.type === 'view' ? (
                      <Badge>View</Badge>
                    ) : (
                      <span className="text-fg-muted">Table</span>
                    )}
                  </td>
                  <Num value={table.rowEstimate} />
                  <Num value={table.columns.length} />
                  <Num value={table.type === 'view' ? null : table.indexes.length} />
                  <Num value={table.type === 'view' ? null : relationships} />
                  <td className="px-3 py-1.5 text-right font-mono text-fg-muted tabular-nums">
                    {size === null ? <span className="text-fg-subtle">—</span> : formatBytes(size)}
                  </td>
                  <td className="px-3 py-1.5 text-fg-muted">
                    {table.engine ?? <span className="text-fg-subtle">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Num({ value }: { value: number | null }) {
  return (
    <td className="px-3 py-1.5 text-right font-mono text-fg-muted tabular-nums">
      {value === null ? <span className="text-fg-subtle">—</span> : formatCount(value)}
    </td>
  );
}
