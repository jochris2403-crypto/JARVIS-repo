import type { DatabaseSchema } from '@jarvis/shared';
import { getEngine } from '@jarvis/shared';
import { Database, KeyRound } from 'lucide-react';
import { constraintCount } from '@/features/explorer/tree-model';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { formatBytes, formatCount } from '@/lib/utils';

/**
 * The top of Schematics before an object is chosen: the database (schema, keyspace)
 * and its totals at a glance. The objects themselves are listed below it.
 */
export function DatabaseSummary({ schema }: { schema: DatabaseSchema }) {
  const engine = getEngine(useActiveEngine());
  const tables = schema.tables.filter((t) => t.type === 'table');
  const totalBytes = schema.tables.reduce(
    (sum, t) => sum + (t.dataBytes === null ? 0 : t.dataBytes + (t.indexBytes ?? 0)),
    0,
  );
  const withoutPrimaryKey = tables.filter((t) => t.primaryKey.length === 0);
  const cassandra = engine.id === 'cassandra';
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const rows = schema.tables.reduce(
    (n, t) => n + (t.type === 'table' ? (t.rowEstimate ?? 0) : 0),
    0,
  );
  const stats: [string, string][] = !engine.ddlTools
    ? [
        [cap(engine.tableNounPlural), formatCount(tables.length)],
        [
          engine.id === 'elasticsearch' ? 'Aliases' : 'Views',
          formatCount(schema.tables.length - tables.length),
        ],
        [
          cap(engine.columnNounPlural),
          formatCount(schema.tables.reduce((n, t) => n + t.columns.length, 0)),
        ],
        [cap(engine.rowNounPlural), formatCount(rows)],
        ['Size', formatBytes(totalBytes)],
      ]
    : cassandra
      ? [
          ['Tables', formatCount(tables.length)],
          ['Materialized views', formatCount(schema.tables.length - tables.length)],
          ['Columns', formatCount(schema.tables.reduce((n, t) => n + t.columns.length, 0))],
        ]
      : [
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

  return (
    <div className="shrink-0">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <div className="flex size-8 items-center justify-center rounded-md border border-border-strong bg-surface-raised text-accent">
          <Database className="size-4" />
        </div>
        <div className="min-w-0">
          <h2 className="truncate font-mono text-sm font-semibold">{schema.database}</h2>
          <p className="text-xs text-fg-muted">
            {engine.ddlTools
              ? 'Choose an object to see and change its structure, or create one with Create.'
              : `Choose ${engine.tableNoun === 'index' ? 'an' : 'a'} ${engine.tableNoun} to see its ${engine.columnNounPlural}${engine.id === 'elasticsearch' ? ', mappings and settings' : ', keys and definition'}.`}
          </p>
        </div>
      </header>

      <dl
        aria-label={`${engine.databaseNoun[0]!.toUpperCase()}${engine.databaseNoun.slice(1)} totals`}
        className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-px border-b border-border bg-border"
      >
        {stats.map(([label, value]) => (
          <div key={label} className="bg-surface px-4 py-2.5">
            <dt className="text-2xs tracking-wide text-fg-subtle uppercase">{label}</dt>
            <dd className="mt-0.5 font-mono text-base text-fg tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {engine.ddlTools && !cassandra && withoutPrimaryKey.length > 0 && (
        <p className="flex items-center gap-1.5 border-b border-border px-4 py-2 text-xs text-warning">
          <KeyRound className="size-3.5" />
          {withoutPrimaryKey.length === 1
            ? `1 table has no primary key: ${withoutPrimaryKey[0]!.name}`
            : `${withoutPrimaryKey.length} tables have no primary key`}
        </p>
      )}
    </div>
  );
}
