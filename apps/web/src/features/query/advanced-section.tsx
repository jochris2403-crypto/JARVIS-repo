import {
  QUERY_MAX_CTES,
  QUERY_MAX_UNION_PARTS,
  featureRequirement,
  serverSupports,
  type DatabaseSchema,
} from '@jarvis/shared';
import { ArrowLeft, ChevronRight, Link2, Plus, SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ComputedRow } from './computed-editor';
import { useQueryDialect } from './engine';
import {
  ADVANCED_OPERATOR_LABEL,
  COMPUTED_KIND_LABEL,
  addComputed,
  addCte,
  addUnion,
  decodeOperand,
  encodeOperand,
  findCondition,
  newCorrelation,
  outputColumns,
  removeCte,
  removeUnion,
  renameCte,
  scopeChain,
  suggestCorrelations,
  updateSubquery,
  type BuilderState,
  type ComputedKind,
  type CorrelationPair,
  type ScopePath,
} from './model';
import { Hint, OperandSelect, RemoveButton, Section } from './parts';
import { useBuilderScope, useScopeNavigation } from './scope';

const KIND_ORDER: ComputedKind[] = ['function', 'arithmetic', 'case', 'json', 'window', 'cast'];

/** What a nested query reads, in one line: “from orders · 2 columns”. */
function querySummary(query: BuilderState, schema: DatabaseSchema): string {
  if (query.tables.length === 0) return 'no table yet';
  const n = outputColumns(query, schema).length;
  return `from ${query.tables.map((t) => t.alias).join(', ')} · ${n} column${n === 1 ? '' : 's'}`;
}

/**
 * Step 6 (5 in a nested query): computed columns and, for the main query, WITH
 * queries and UNION. Collapsed until used, so the basic builder stays short.
 */
export function AdvancedSection({
  schema,
  step,
  hasIssue,
}: {
  schema: DatabaseSchema;
  step: number;
  hasIssue: boolean;
}) {
  const { state, update, kind } = useBuilderScope();
  const { open } = useScopeNavigation();
  const { engine, serverVersion: reported } = useQueryDialect();
  // MySQL reports a bare number (8.0.45); PostgreSQL's version already names it.
  const serverVersion = engine === 'mysql' && reported ? `MySQL ${reported}` : reported;
  const main = kind === 'main';
  const usesWindows = state.computed.some((c) => c.expr.kind === 'window');
  const lacks = (used: boolean, feature: 'window' | 'cte') =>
    used && serverSupports(reported, feature, engine) === false;

  const summary = [
    state.computed.length > 0 && `${state.computed.length} computed`,
    main && state.ctes.length > 0 && `${state.ctes.length} WITH`,
    main && state.unions.length > 0 && `${state.unions.length} UNION`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Section
      step={step}
      title="Advanced"
      summary={summary || 'functions, CASE, JSON, window functions, WITH, UNION'}
      hasIssue={hasIssue}
      defaultOpen={summary !== ''}
    >
      <div className="flex flex-col gap-1.5">
        <h3 className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">
          Computed columns
        </h3>
        {state.computed.map((pick, index) => (
          <ComputedRow key={pick.id} pick={pick} index={index} schema={schema} />
        ))}
        <Select
          aria-label="Add computed column"
          value=""
          onChange={(e) =>
            e.target.value && update((b) => addComputed(b, e.target.value as ComputedKind))
          }
          className="w-56"
        >
          <option value="">Add a computed column…</option>
          {KIND_ORDER.map((k) => (
            <option key={k} value={k}>
              {COMPUTED_KIND_LABEL[k]}
            </option>
          ))}
        </Select>
        {state.computed.length > 0 && (
          <Hint>
            Computed columns can be filtered on and sorted by, and used by the ones below them.
            Untick “In results” to use one only for that.
          </Hint>
        )}
        {lacks(usesWindows, 'window') && (
          <Hint tone="warning">
            This server runs {serverVersion}; window functions need {featureRequirement(engine)}.
          </Hint>
        )}
      </div>

      {main && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">
            WITH queries (CTEs)
          </h3>
          {state.ctes.map((cte, index) => (
            <div
              key={cte.id}
              role="group"
              aria-label={`WITH query ${cte.name || index + 1}`}
              className="flex flex-wrap items-center gap-1.5 rounded-md bg-bg p-1.5"
            >
              <span className="font-mono text-2xs text-fg-subtle">WITH</span>
              <Input
                aria-label={`Name of WITH query ${index + 1}`}
                value={cte.name}
                onChange={(e) => update((b) => renameCte(b, cte.id, e.target.value))}
                spellCheck={false}
                maxLength={64}
                className="h-7 w-32 font-mono text-xs"
              />
              <span className="min-w-0 flex-1 truncate text-2xs text-fg-muted">
                {querySummary(cte.query, schema)}
              </span>
              <Button size="xs" onClick={() => open({ kind: 'cte', id: cte.id })}>
                <SquarePen /> Edit
              </Button>
              <RemoveButton
                label={`Remove WITH query ${cte.name}`}
                onClick={() => update((b) => removeCte(b, cte.id))}
              />
            </div>
          ))}
          <div>
            <Button
              size="xs"
              disabled={state.ctes.length >= QUERY_MAX_CTES}
              onClick={() => update((b) => addCte(b, schema))}
            >
              <Plus /> Add WITH query
            </Button>
          </div>
          <Hint>
            A named query the main query (and later WITH queries) can use like a table — add it in
            Tables and joins. Non-recursive only.
          </Hint>
          {lacks(state.ctes.length > 0, 'cte') && (
            <Hint tone="warning">
              This server runs {serverVersion}; WITH queries need {featureRequirement(engine)}.
            </Hint>
          )}
        </div>
      )}

      {main && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">
            Combine results (UNION)
          </h3>
          {state.unions.map((part, index) => (
            <div
              key={part.id}
              role="group"
              aria-label={`UNION query ${index + 2}`}
              className="flex flex-wrap items-center gap-1.5 rounded-md bg-bg p-1.5"
            >
              <Select
                aria-label={`How to combine UNION query ${index + 2}`}
                value={part.all ? 'all' : 'distinct'}
                onChange={(e) =>
                  update((b) => ({
                    ...b,
                    unions: b.unions.map((u) =>
                      u.id === part.id ? { ...u, all: e.target.value === 'all' } : u,
                    ),
                  }))
                }
                className="w-48"
              >
                <option value="all">UNION ALL — keep duplicates</option>
                <option value="distinct">UNION — remove duplicates</option>
              </Select>
              <span className="min-w-0 flex-1 truncate text-2xs text-fg-muted">
                {querySummary(part.query, schema)}
              </span>
              <Button size="xs" onClick={() => open({ kind: 'union', id: part.id })}>
                <SquarePen /> Edit
              </Button>
              <RemoveButton
                label={`Remove UNION query ${index + 2}`}
                onClick={() => update((b) => removeUnion(b, part.id))}
              />
            </div>
          ))}
          <div>
            <Button
              size="xs"
              disabled={state.unions.length >= QUERY_MAX_UNION_PARTS}
              onClick={() => update(addUnion)}
            >
              <Plus /> Add UNION query
            </Button>
          </div>
          {state.unions.length > 0 && (
            <Hint>
              Each part must return {outputColumns(state, schema).length} column
              {outputColumns(state, schema).length === 1 ? '' : 's'}, like this query. Sort and
              limit apply to the combined result.
            </Hint>
          )}
        </div>
      )}

      <Hint>
        For subqueries, choose IN subquery, NOT IN subquery, EXISTS or NOT EXISTS as the operator of
        a row filter; JSON contains is there too.
      </Hint>
    </Section>
  );
}

function stepLabel(chain: BuilderState[], path: ScopePath, index: number): string {
  const step = path[index]!;
  const parent = chain[index]!;
  if (step.kind === 'cte') {
    return `WITH ${parent.ctes.find((c) => c.id === step.id)?.name || 'query'}`;
  }
  if (step.kind === 'union') {
    return `UNION query ${parent.unions.findIndex((u) => u.id === step.id) + 2}`;
  }
  const condition = findCondition(parent.where, step.id);
  const op = condition?.operator;
  return `${op && op in ADVANCED_OPERATOR_LABEL ? ADVANCED_OPERATOR_LABEL[op as keyof typeof ADVANCED_OPERATOR_LABEL] : 'Subquery'} subquery`;
}

const NESTED_HINT = {
  cte: 'Build the query that this WITH name stands for. Name every column the main query will use.',
  union:
    'Build a query whose rows are added to the main query’s. It must return the same number of columns.',
  subquery:
    'Build the subquery that the filter tests. Link it to the outer query to check rows per outer row.',
} as const;

/** Breadcrumb shown while a nested query is open. */
export function NestedHeader() {
  const { root, path, kind } = useBuilderScope();
  const { back } = useScopeNavigation();
  if (kind === 'main') return null;
  const chain = scopeChain(root, path);
  return (
    <div
      aria-label="Nested query"
      className="flex flex-col gap-1.5 rounded-lg border border-accent/40 bg-accent-muted px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" variant="ghost" onClick={() => back(path.length - 1)}>
          <ArrowLeft /> Back
        </Button>
        <nav aria-label="Query path" className="flex flex-wrap items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => back(0)}
            className="rounded-sm text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Main query
          </button>
          {path.map((_, i) => (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight className="size-3 text-fg-subtle" />
              {i === path.length - 1 ? (
                <span className="font-medium text-fg">{stepLabel(chain, path, i)}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => back(i + 1)}
                  className="rounded-sm text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {stepLabel(chain, path, i)}
                </button>
              )}
            </span>
          ))}
        </nav>
      </div>
      <Hint>{NESTED_HINT[kind]}</Hint>
    </div>
  );
}

/** For a subquery: the column pairs that tie it to the outer query's current row. */
export function CorrelationCard({ schema }: { schema: DatabaseSchema }) {
  const { state, parent, updateParent, path } = useBuilderScope();
  const conditionId = path.at(-1)?.id ?? '';
  const condition = parent ? findCondition(parent.where, conditionId) : null;
  if (!parent || !condition?.subquery) return null;
  const pairs = condition.subquery.correlate;
  const change = (fn: (pairs: CorrelationPair[]) => CorrelationPair[]) =>
    updateParent((p) =>
      updateSubquery(p, conditionId, (node) => ({ ...node, correlate: fn(node.correlate) })),
    );
  const patch = (id: string, changes: Partial<CorrelationPair>) =>
    change((list) => list.map((p) => (p.id === id ? { ...p, ...changes } : p)));
  const linked = new Set(
    pairs.map((p) => `${p.innerTableId}:${p.innerColumn}:${p.outerTableId}:${p.outerColumn}`),
  );
  const suggestions = suggestCorrelations(parent.tables, state.tables, schema).filter(
    (s) =>
      !s.pairs.every((p) =>
        linked.has(`${p.innerTableId}:${p.innerColumn}:${p.outerTableId}:${p.outerColumn}`),
      ),
  );

  return (
    <section
      aria-label="Link to the outer query"
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3 shadow-raised"
    >
      <h2 className="text-xs font-semibold">Link to the outer query</h2>
      {pairs.map((pair, i) => (
        <div key={pair.id} className="flex items-center gap-1.5">
          <span className="w-9 shrink-0 text-right text-2xs text-fg-subtle">
            {i === 0 ? 'WHERE' : 'AND'}
          </span>
          <OperandSelect
            aria-label={`Subquery column of link ${i + 1}`}
            value={
              pair.innerTableId
                ? encodeOperand({ tableId: pair.innerTableId, column: pair.innerColumn })
                : ''
            }
            onChange={(encoded) => {
              const ref = decodeOperand(encoded);
              patch(pair.id, {
                innerTableId: ref?.kind === 'column' ? ref.tableId : '',
                innerColumn: ref?.kind === 'column' ? ref.column : '',
              });
            }}
            tables={state.tables}
            schema={schema}
            state={state}
            placeholder="Subquery column…"
            className="min-w-0 flex-1"
          />
          <span className="text-xs text-fg-subtle">=</span>
          <OperandSelect
            aria-label={`Outer column of link ${i + 1}`}
            value={
              pair.outerTableId
                ? encodeOperand({ tableId: pair.outerTableId, column: pair.outerColumn })
                : ''
            }
            onChange={(encoded) => {
              const ref = decodeOperand(encoded);
              patch(pair.id, {
                outerTableId: ref?.kind === 'column' ? ref.tableId : '',
                outerColumn: ref?.kind === 'column' ? ref.column : '',
              });
            }}
            tables={parent.tables}
            schema={schema}
            state={parent}
            placeholder="Outer column…"
            className="min-w-0 flex-1"
          />
          <RemoveButton
            label={`Remove link ${i + 1}`}
            onClick={() => change((list) => list.filter((p) => p.id !== pair.id))}
          />
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => change((list) => [...list, newCorrelation()])}
        >
          <Plus /> Link columns
        </Button>
        {suggestions.map((s) => (
          <Button
            key={s.label}
            size="xs"
            variant="ghost"
            title="Link on a foreign key"
            onClick={() => change((list) => [...list, ...s.pairs.map((p) => newCorrelation(p))])}
          >
            <Link2 /> {s.label}
          </Button>
        ))}
      </div>
      <Hint>
        {pairs.length === 0
          ? 'Not linked: the subquery is evaluated once for the whole query. Link a column to test it per outer row (a correlated subquery).'
          : 'Correlated: the subquery is tested for each row of the outer query.'}
      </Hint>
    </section>
  );
}
