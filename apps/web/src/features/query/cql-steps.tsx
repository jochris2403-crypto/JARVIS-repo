import {
  CQL_AGGREGATES,
  CQL_CAST_TYPES,
  CQL_OPERATOR_TEXT,
  cqlColumnOperators,
  cqlGroupColumns,
  type AggregateFunction,
  type CqlQueryColumn,
  type CqlQueryTable,
  type CqlRelationOperator,
  type CqlSelectorFunction,
  type DatabaseSchema,
} from '@jarvis/shared';
import { Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { Blocks } from 'lucide-react';
import { useCqlIndexStore } from './cql-indexes';
import {
  TOKEN_COLUMN,
  chooseCqlTable,
  cqlOf,
  cqlTableOf,
  newCqlCondition,
  newCqlSelector,
  updateCql,
  type CqlConditionNode,
  type CqlSelectorPick,
} from './cql-model';
import {
  addAggregate,
  isColumnSelected,
  newId,
  removeAggregate,
  removeTable,
  setTableColumns,
  toggleColumn,
  type BuilderIssue,
  type BuilderSection,
  type BuilderState,
} from './model';
import { Hint, RemoveButton, Section } from './parts';

/*
 * The visual builder's steps on Cassandra. CQL reads one table or materialized view
 * and restricts only what its key and indexes can find, so each step offers what CQL
 * allows for the chosen table and says why the rest is unavailable. The rules come
 * from the shared package; the server applies the same ones.
 */

type Update = (fn: (b: BuilderState) => BuilderState) => void;

const roleBadges = (c: CqlQueryColumn) => {
  const badges: { label: string; tone: 'accent' | 'neutral' | 'success'; title: string }[] = [];
  if (c.role === 'partition')
    badges.push({ label: 'partition key', tone: 'accent', title: 'Part of the partition key' });
  if (c.role === 'clustering')
    badges.push({
      label: `clustering ${c.order}`,
      tone: 'accent',
      title: 'Clustering column: rows of a partition are stored in this order',
    });
  if (c.role === 'static')
    badges.push({ label: 'static', tone: 'neutral', title: 'One value per partition' });
  for (const index of c.indexes) {
    badges.push({
      label: index.kind === 'sai' ? 'SAI' : 'indexed',
      tone: 'success',
      title: `${index.name}: ${index.kind === 'sai' ? 'Storage-Attached Index' : index.kind === 'legacy' ? 'secondary index' : 'custom index'}${index.target === 'value' ? '' : ` on ${index.target}()`}`,
    });
  }
  return badges;
};

/** Operators offered for a column now, and why it is unavailable when none are. */
function offered(c: CqlQueryColumn, allowFiltering: boolean) {
  const ops = cqlColumnOperators(c);
  return { operators: allowFiltering ? ops.filtering : ops.free, note: ops.note };
}
const TOKEN_OPERATORS: CqlRelationOperator[] = ['eq', 'gt', 'gte', 'lt', 'lte'];
const splitValues = (text: string) =>
  text
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');

export function CqlQuerySteps({
  schema,
  issues,
}: {
  schema: DatabaseSchema;
  issues: BuilderIssue[];
}) {
  const state = useQueryStore((s) => s.builder);
  const update = useQueryStore((s) => s.update);
  const revalidate = useQueryStore((s) => s.revalidate);
  const connectionId = useConnectionStore((s) => s.activeId);
  const indexes = useCqlIndexStore((s) => s.indexes);
  const loadIndexes = useCqlIndexStore((s) => s.load);

  useEffect(() => {
    if (!connectionId) return;
    void loadIndexes(connectionId, schema.database, schema.loadedAt).then(revalidate);
  }, [connectionId, schema.database, schema.loadedAt, loadIndexes, revalidate]);

  const table = useMemo(() => cqlTableOf(state, schema, indexes), [state, schema, indexes]);
  const hasIssue = (section: BuilderSection) => issues.some((i) => i.section === section);

  return (
    <>
      <CqlTableSection
        schema={schema}
        state={state}
        update={update}
        hasIssue={hasIssue('tables')}
      />
      {table ? (
        <>
          <CqlColumnsSection
            table={table}
            state={state}
            update={update}
            hasIssue={hasIssue('columns')}
          />
          <CqlFilterSection
            table={table}
            state={state}
            update={update}
            hasIssue={hasIssue('filters')}
          />
          <CqlAggregateSection
            table={table}
            state={state}
            update={update}
            hasIssue={hasIssue('aggregates')}
          />
          <CqlSortSection table={table} state={state} update={update} hasIssue={hasIssue('sort')} />
          <CqlLimitSection state={state} update={update} hasIssue={hasIssue('advanced')} />
        </>
      ) : (
        <EmptyState
          icon={Blocks}
          title="Start with a table"
          description="Choose a table or materialized view above. CQL reads one table per query: there are no joins."
          className="py-10"
        />
      )}
    </>
  );
}

function CqlTableSection({
  schema,
  state,
  update,
  hasIssue,
}: {
  schema: DatabaseSchema;
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const tables = schema.tables.filter((t) => t.type === 'table');
  const views = schema.tables.filter((t) => t.type === 'view');
  const current = state.tables[0];
  return (
    <Section step={1} title="Table" summary={current?.table} hasIssue={hasIssue}>
      <Select
        aria-label="Table or view"
        value={current?.table ?? ''}
        onChange={(e) => {
          if (e.target.value && e.target.value !== current?.table)
            update((b) => chooseCqlTable(b, e.target.value));
        }}
      >
        <option value="">Choose a table or view…</option>
        {tables.length > 0 && (
          <optgroup label="Tables">
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </optgroup>
        )}
        {views.length > 0 && (
          <optgroup label="Materialized views">
            {views.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
      {state.tables.length > 1 && (
        <div className="flex items-center gap-2">
          <Hint tone="warning">
            CQL reads one table per query. This draft also has{' '}
            {state.tables
              .slice(1)
              .map((t) => t.table)
              .join(', ')}
            .
          </Hint>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              update((b) => b.tables.slice(1).reduce((s, t) => removeTable(s, t.id), b))
            }
          >
            Keep only {current?.table}
          </Button>
        </div>
      )}
      <Hint>
        No joins, subqueries or UNION: Cassandra stores each table for the queries it serves.
      </Hint>
    </Section>
  );
}

const SELECTOR_LABEL: Record<CqlSelectorFunction, string> = {
  writetime: 'WRITETIME',
  ttl: 'TTL',
  token: 'token()',
  cast: 'CAST',
};

function CqlColumnsSection({
  table,
  state,
  update,
  hasIssue,
}: {
  table: CqlQueryTable;
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const tableId = state.tables[0]!.id;
  const cql = cqlOf(state);
  const setSelector = (id: string, patch: Partial<CqlSelectorPick>) =>
    update((b) =>
      updateCql(b, (c) => ({
        ...c,
        selectors: c.selectors.map((s) => (s.id === id ? { ...s, ...patch } : s)),
      })),
    );
  const selectorColumns = (fn: CqlSelectorFunction) =>
    table.columns.filter((c) =>
      fn === 'cast'
        ? !c.collection && !c.complex
        : (c.role === 'static' || c.role === 'regular') && !c.collection,
    );

  return (
    <Section
      step={2}
      title="Columns"
      summary={state.columns.length > 0 ? `${state.columns.length} selected` : 'all columns'}
      hasIssue={hasIssue}
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <Label htmlFor="cql-distinct">Distinct partitions only</Label>
          <p className="text-2xs text-fg-muted">
            SELECT DISTINCT returns each partition once: select the partition key, and static
            columns if you like.
          </p>
        </div>
        <Switch
          id="cql-distinct"
          checked={state.distinct}
          onCheckedChange={(distinct) => update((b) => ({ ...b, distinct }))}
        />
      </div>
      <fieldset className="rounded-md border border-border bg-bg">
        <legend className="sr-only">Columns of {table.name}</legend>
        <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5">
          <span className="font-mono text-xs text-fg">{table.name}</span>
          {table.view && <Badge>materialized view</Badge>}
          <div className="ml-auto flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                update((b) =>
                  setTableColumns(
                    b,
                    tableId,
                    table.partitionKey.map((c) => c.name),
                  ),
                )
              }
            >
              Partition key
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => update((b) => setTableColumns(b, tableId, []))}
            >
              None
            </Button>
          </div>
        </div>
        <ul className="flex flex-col p-1.5" aria-label="Table columns">
          {table.columns.map((c) => (
            <li key={c.name}>
              <label className="flex min-h-6 cursor-pointer flex-wrap items-center gap-2 rounded-sm px-1 text-xs hover:bg-surface-hover">
                <Checkbox
                  checked={isColumnSelected(state, tableId, c.name)}
                  onChange={() => update((b) => toggleColumn(b, tableId, c.name))}
                />
                <span className="font-mono">{c.name}</span>
                <span className="font-mono text-2xs text-fg-subtle">{c.type}</span>
                {roleBadges(c).map((b) => (
                  <Badge key={b.label} tone={b.tone} title={b.title}>
                    {b.label}
                  </Badge>
                ))}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-2xs font-medium text-fg-muted">Add</span>
          {(['writetime', 'ttl', 'token', 'cast'] as const).map((fn) => (
            <Button
              key={fn}
              size="xs"
              variant="outline"
              onClick={() =>
                update((b) =>
                  updateCql(b, (c) => ({ ...c, selectors: [...c.selectors, newCqlSelector(fn)] })),
                )
              }
            >
              <Plus /> {SELECTOR_LABEL[fn]}
            </Button>
          ))}
        </div>
        {cql.selectors.map((s) => (
          <div
            key={s.id}
            className="flex items-center gap-1.5"
            role="group"
            aria-label={SELECTOR_LABEL[s.fn]}
          >
            <span className="w-20 shrink-0 font-mono text-2xs text-fg-muted">
              {SELECTOR_LABEL[s.fn]}
            </span>
            {s.fn === 'token' ? (
              <span className="flex-1 font-mono text-2xs text-fg-subtle">
                ({table.partitionKey.map((c) => c.name).join(', ')})
              </span>
            ) : (
              <Select
                aria-label={`${SELECTOR_LABEL[s.fn]} column`}
                className="flex-1"
                value={s.column}
                onChange={(e) => setSelector(s.id, { column: e.target.value })}
              >
                <option value="">Column…</option>
                {selectorColumns(s.fn).map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
            {s.fn === 'cast' && (
              <Select
                aria-label="Convert to"
                className="w-28"
                value={s.as}
                onChange={(e) => setSelector(s.id, { as: e.target.value as CqlSelectorPick['as'] })}
              >
                {CQL_CAST_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            )}
            <Input
              aria-label={`${SELECTOR_LABEL[s.fn]} name`}
              placeholder="name (optional)"
              className="w-32"
              value={s.alias}
              onChange={(e) => setSelector(s.id, { alias: e.target.value })}
            />
            <RemoveButton
              label={`Remove ${SELECTOR_LABEL[s.fn]}`}
              onClick={() =>
                update((b) =>
                  updateCql(b, (c) => ({
                    ...c,
                    selectors: c.selectors.filter((x) => x.id !== s.id),
                  })),
                )
              }
            />
          </div>
        ))}
        <Hint>
          WRITETIME and TTL read when a value was written and when it expires (not for key columns
          or collections). CQL has no other computed columns.
        </Hint>
      </div>
    </Section>
  );
}

function CqlFilterSection({
  table,
  state,
  update,
  hasIssue,
}: {
  table: CqlQueryTable;
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const cql = cqlOf(state);
  const setWhere = (fn: (where: CqlConditionNode[]) => CqlConditionNode[]) =>
    update((b) => updateCql(b, (c) => ({ ...c, where: fn(c.where) })));
  const setNode = (id: string, patch: Partial<CqlConditionNode>) =>
    setWhere((where) => where.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  const operatorsOf = (column: string): CqlRelationOperator[] => {
    if (column === TOKEN_COLUMN) return TOKEN_OPERATORS;
    const c = table.columns.find((x) => x.name === column);
    return c ? offered(c, cql.allowFiltering).operators : [];
  };
  const pk = table.partitionKey.map((c) => c.name).join(', ');

  return (
    <Section
      step={3}
      title="Filter rows"
      summary={
        cql.where.length > 0
          ? `${cql.where.length} condition${cql.where.length === 1 ? '' : 's'}`
          : undefined
      }
      hasIssue={hasIssue}
    >
      <Hint>
        Cassandra finds rows by key: give every partition-key column ({pk}) with = or IN, then
        clustering columns in order. Other columns need an index, or ALLOW FILTERING. Conditions are
        ANDed (CQL has no OR, NOT or LIKE).
      </Hint>
      {cql.where.map((node) => {
        const c = table.columns.find((x) => x.name === node.column);
        const ops = operatorsOf(node.column);
        return (
          <div
            key={node.id}
            className="flex flex-col gap-1"
            role="group"
            aria-label={`Condition on ${node.column || 'a column'}`}
          >
            <div className="flex items-center gap-1.5">
              <Select
                aria-label="Condition column"
                className="flex-1"
                value={node.column}
                onChange={(e) => {
                  const next = operatorsOf(e.target.value);
                  setNode(node.id, {
                    column: e.target.value,
                    operator: next.includes(node.operator) ? node.operator : (next[0] ?? 'eq'),
                  });
                }}
              >
                <option value="">Column…</option>
                <option value={TOKEN_COLUMN}>token({pk})</option>
                {table.columns.map((x) => {
                  const { operators, note } = offered(x, cql.allowFiltering);
                  const disabled = operators.length === 0;
                  return (
                    <option key={x.name} value={x.name} disabled={disabled}>
                      {disabled ? `${x.name} — ${note}` : x.name}
                    </option>
                  );
                })}
              </Select>
              <Select
                aria-label="Operator"
                className="w-32"
                value={node.operator}
                disabled={ops.length === 0}
                onChange={(e) =>
                  setNode(node.id, {
                    operator: e.target.value as CqlRelationOperator,
                    values: splitValues(node.value),
                  })
                }
              >
                {(ops.includes(node.operator) ? ops : [node.operator, ...ops]).map((op) => (
                  <option key={op} value={op}>
                    {CQL_OPERATOR_TEXT[op]}
                  </option>
                ))}
              </Select>
              <Input
                aria-label="Value"
                className="flex-1"
                placeholder={node.operator === 'in' ? 'values, separated by commas' : 'value'}
                value={
                  node.operator === 'in' && node.value === '' ? node.values.join(', ') : node.value
                }
                onChange={(e) =>
                  // IN keeps the text as typed and its values split at commas.
                  setNode(node.id, {
                    value: e.target.value,
                    values: splitValues(e.target.value),
                  })
                }
              />
              <RemoveButton
                label="Remove condition"
                onClick={() => setWhere((where) => where.filter((n) => n.id !== node.id))}
              />
            </div>
            {c && <Hint>{offered(c, cql.allowFiltering).note ?? `${c.type}, indexed.`}</Hint>}
          </div>
        );
      })}
      <div>
        <Button
          size="xs"
          variant="outline"
          onClick={() => setWhere((where) => [...where, newCqlCondition()])}
        >
          <Plus /> Add condition
        </Button>
      </div>
      <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-bg px-2.5 py-2">
        <div>
          <Label htmlFor="cql-allow-filtering">ALLOW FILTERING</Label>
          <p className="text-2xs text-fg-muted">Filter on any column, by scanning.</p>
        </div>
        <Switch
          id="cql-allow-filtering"
          checked={cql.allowFiltering}
          onCheckedChange={(allowFiltering) =>
            update((b) => updateCql(b, (c) => ({ ...c, allowFiltering })))
          }
        />
      </div>
      {cql.allowFiltering && (
        <p role="note" className="flex items-start gap-1.5 text-2xs leading-4 text-warning">
          <TriangleAlert className="mt-px size-3 shrink-0" />
          Cassandra reads and discards rows that do not match. Without a partition key this scans
          every node of the cluster, which is slow on a large table and may time out.
        </p>
      )}
    </Section>
  );
}

function CqlAggregateSection({
  table,
  state,
  update,
  hasIssue,
}: {
  table: CqlQueryTable;
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const tableId = state.tables[0]!.id;
  const key = cqlGroupColumns(table);
  // GROUP BY names a prefix of the primary key that covers the whole partition key.
  const prefixes = key
    .map((_, i) => key.slice(0, i + 1))
    .filter((p) => p.length >= table.partitionKey.length);
  const grouped = state.groupBy.map((g) => g.column);
  const current = prefixes.findIndex(
    (p) => p.length === grouped.length && p.every((c, i) => c.name === grouped[i]),
  );
  const setAggregate = (id: string, patch: Partial<BuilderState['aggregates'][number]>) =>
    update((b) => ({
      ...b,
      aggregates: b.aggregates.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));

  return (
    <Section
      step={4}
      title="Count and group"
      summary={
        state.aggregates.length > 0
          ? `${state.aggregates.length} aggregate${state.aggregates.length === 1 ? '' : 's'}`
          : undefined
      }
      hasIssue={hasIssue}
      defaultOpen={state.aggregates.length > 0 || state.groupBy.length > 0}
    >
      {state.aggregates.map((a) => (
        <div
          key={a.id}
          className="flex items-center gap-1.5"
          role="group"
          aria-label={`Aggregate ${a.fn}`}
        >
          <Select
            aria-label="Aggregate function"
            className="w-24"
            value={a.fn}
            onChange={(e) =>
              setAggregate(a.id, {
                fn: e.target.value as AggregateFunction,
                ...(e.target.value !== 'COUNT' && !a.column ? { tableId, column: '' } : {}),
              })
            }
          >
            {CQL_AGGREGATES.map((fn) => (
              <option key={fn} value={fn}>
                {fn}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Aggregate column"
            className="flex-1"
            value={a.column ? a.column : a.fn === 'COUNT' ? '*' : ''}
            onChange={(e) =>
              setAggregate(
                a.id,
                e.target.value === '*'
                  ? { tableId: '', column: '' }
                  : { tableId, column: e.target.value },
              )
            }
          >
            {a.fn === 'COUNT' ? (
              <option value="*">* (rows)</option>
            ) : (
              <option value="">Column…</option>
            )}
            {table.columns
              .filter((c) => !c.collection && !c.complex)
              .map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
          </Select>
          <Input
            aria-label="Aggregate name"
            placeholder="name (optional)"
            className="w-32"
            value={a.alias}
            onChange={(e) => setAggregate(a.id, { alias: e.target.value })}
          />
          <RemoveButton
            label={`Remove ${a.fn}`}
            onClick={() => update((b) => removeAggregate(b, a.id))}
          />
        </div>
      ))}
      <div>
        <Button size="xs" variant="outline" onClick={() => update(addAggregate)}>
          <Plus /> Add aggregate
        </Button>
      </div>
      <Hint>
        COUNT(*), COUNT, MIN, MAX, SUM and AVG. Counting reads every matching row: without a
        partition key it scans the whole table and may time out on a big one.
      </Hint>
      <div className="flex items-center gap-2">
        <Label htmlFor="cql-group-by" className="shrink-0">
          Group by
        </Label>
        <Select
          id="cql-group-by"
          aria-label="Group by"
          className="flex-1"
          value={current >= 0 ? String(current + 1) : state.groupBy.length > 0 ? 'custom' : ''}
          onChange={(e) => {
            const n = Number(e.target.value);
            update((b) => ({
              ...b,
              groupBy: n > 0 ? prefixes[n - 1]!.map((c) => ({ tableId, column: c.name })) : [],
            }));
          }}
        >
          <option value="">No grouping</option>
          {current < 0 && state.groupBy.length > 0 && (
            <option value="custom" disabled>
              {grouped.join(', ')}
            </option>
          )}
          {prefixes.map((p, i) => (
            <option key={i} value={String(i + 1)}>
              {p.map((c) => c.name).join(', ')}
            </option>
          ))}
        </Select>
      </div>
      <Hint>
        GROUP BY follows the primary key: the whole partition key, then clustering columns in order.
      </Hint>
    </Section>
  );
}

function CqlSortSection({
  table,
  state,
  update,
  hasIssue,
}: {
  table: CqlQueryTable;
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const tableId = state.tables[0]!.id;
  const declared = table.clustering.map((c) => `${c.name} ${c.order}`).join(', ');
  const flip = (o: 'ASC' | 'DESC' | null) => (o === 'DESC' ? 'asc' : 'desc');
  const reversed = table.clustering
    .map((c) => `${c.name} ${flip(c.order).toUpperCase()}`)
    .join(', ');
  return (
    <Section
      step={5}
      title="Sort"
      summary={state.orderBy.length > 0 ? 'reversed' : undefined}
      hasIssue={hasIssue}
      defaultOpen={state.orderBy.length > 0}
    >
      {table.clustering.length === 0 ? (
        <Hint>
          {table.name} has no clustering columns: each partition holds one row, so there is nothing
          to sort.
        </Hint>
      ) : (
        <>
          <Select
            aria-label="Row order"
            value={state.orderBy.length > 0 ? 'reversed' : 'stored'}
            onChange={(e) =>
              update((b) => ({
                ...b,
                orderBy:
                  e.target.value === 'reversed'
                    ? table.clustering.map((c) => ({
                        id: newId('o'),
                        target: { kind: 'column' as const, tableId, column: c.name },
                        direction: flip(c.order),
                      }))
                    : [],
              }))
            }
          >
            <option value="stored">As stored ({declared})</option>
            <option value="reversed">Reversed ({reversed})</option>
          </Select>
          <Hint>
            Only clustering columns sort: Cassandra returns a partition's rows in clustering order
            and can only reverse it, inside partitions fixed with = (not with IN or an index).
          </Hint>
        </>
      )}
    </Section>
  );
}

function CqlLimitSection({
  state,
  update,
  hasIssue,
}: {
  state: BuilderState;
  update: Update;
  hasIssue: boolean;
}) {
  const cql = cqlOf(state);
  return (
    <Section step={6} title="Limits" summary={`${state.limit} per page`} hasIssue={hasIssue}>
      <div className="grid grid-cols-3 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="cql-page-size">Rows per page</Label>
          <Input
            id="cql-page-size"
            inputMode="numeric"
            value={state.limit}
            onChange={(e) => update((b) => ({ ...b, limit: e.target.value }))}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cql-per-partition">Per partition</Label>
          <Input
            id="cql-per-partition"
            inputMode="numeric"
            placeholder="no limit"
            value={cql.perPartitionLimit}
            onChange={(e) =>
              update((b) => updateCql(b, (c) => ({ ...c, perPartitionLimit: e.target.value })))
            }
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cql-limit">Stop after</Label>
          <Input
            id="cql-limit"
            inputMode="numeric"
            placeholder="no limit"
            value={cql.limit}
            onChange={(e) => update((b) => updateCql(b, (c) => ({ ...c, limit: e.target.value })))}
          />
        </div>
      </div>
      <Hint>
        Cassandra pages forward: Next page continues where the last one ended (no jumping to page
        N). PER PARTITION LIMIT caps rows from each partition; Stop after is CQL&apos;s LIMIT.
      </Hint>
    </Section>
  );
}
