import {
  OPERATOR_SQL,
  SCALAR_FUNCTION_INFO,
  aggregateUnsupported,
  castUnsupported,
  dateFormatUnsupported,
  getEngine,
  type ConditionOperator,
  type DatabaseEngine,
  type DatabaseSchema,
  type QueryEngine,
} from '@jarvis/shared';
import { useConnectionStore } from '@/stores/connection-store';
import { cqlIssues } from './cql-model';
import { useCqlIndexStore } from './cql-indexes';
import { forEachQuery, validate, type BuilderIssue, type BuilderState } from './model';

/*
 * What the visual builder offers depends on the engine it compiles for. The rules
 * live in the shared package (query-functions.ts) so the server refuses exactly what
 * the builder disables, with the same reason.
 */

export interface QueryDialect {
  engine: QueryEngine;
  /** "MySQL", "PostgreSQL". */
  label: string;
  serverVersion: string | null;
}

/**
 * The compiler family an engine's queries are built with. Connections saved before
 * engines existed are MySQL; ClickHouse is built like MySQL (the server re-spells it).
 */
export function toQueryEngine(engine: DatabaseEngine | undefined): QueryEngine {
  return engine === 'postgres' || engine === 'cassandra' ? engine : 'mysql';
}

export function dialectOf(
  engine: DatabaseEngine | undefined,
  serverVersion: string | null,
): QueryDialect {
  const id = toQueryEngine(engine);
  // The label is the engine's own ("ClickHouse"), even when it is built like MySQL.
  return { engine: id, label: getEngine(engine ?? id).label, serverVersion };
}

/** The dialect of the active connection, outside React. */
export function activeDialect(): QueryDialect {
  const s = useConnectionStore.getState();
  const profile = s.profiles.find((p) => p.id === s.activeId);
  return dialectOf(profile?.engine, profile?.serverVersion ?? null);
}

/** The dialect of the active connection. */
export function useQueryDialect(): QueryDialect {
  const engine = useConnectionStore((s) => s.profiles.find((p) => p.id === s.activeId)?.engine);
  const serverVersion = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === s.activeId)?.serverVersion ?? null,
  );
  return dialectOf(engine, serverVersion);
}

/** How an operator reads in the condition picker: PostgreSQL matches with ILIKE and ~*. */
export function operatorLabel(operator: ConditionOperator, engine: QueryEngine): string {
  if (engine === 'postgres') {
    if (operator === 'like') return 'ILIKE';
    if (operator === 'notLike') return 'NOT ILIKE';
    if (operator === 'regexp') return '~* (regex)';
  }
  return OPERATOR_SQL[operator];
}

/** How an aggregate reads in the picker, when the engine spells it differently. */
export function aggregateSqlName(fn: string, engine: QueryEngine): string {
  return engine === 'postgres' && fn === 'GROUP_CONCAT' ? 'STRING_AGG' : fn;
}

/**
 * Parts of the draft the engine cannot run (checked on every query of it: WITH, UNION
 * and subqueries too). Shown like any other issue, so the query is not sent until fixed.
 */
export function dialectIssues(state: BuilderState, dialect: QueryDialect): BuilderIssue[] {
  const issues: BuilderIssue[] = [];
  forEachQuery(state, (query) => {
    for (const aggregate of query.aggregates) {
      const reason = aggregateUnsupported(dialect.engine, aggregate.fn, dialect.serverVersion);
      if (reason) issues.push({ section: 'aggregates', message: reason });
    }
    query.computed.forEach((pick, index) => {
      const label = `Computed column ${pick.alias.trim() ? `“${pick.alias.trim()}”` : index + 1}`;
      const e = pick.expr;
      if (e.kind === 'cast') {
        const reason = castUnsupported(dialect.engine, e.as);
        if (reason) issues.push({ section: 'advanced', message: `${label}: ${reason}` });
      } else if (e.kind === 'function') {
        const at = SCALAR_FUNCTION_INFO[e.fn].formatArg;
        const slot = at === undefined ? undefined : e.args[at];
        if (slot?.ref?.kind === 'value') {
          const reason = dateFormatUnsupported(dialect.engine, slot.ref.value);
          if (reason) issues.push({ section: 'advanced', message: `${label}: ${reason}` });
        }
      }
    });
  });
  return issues;
}

/** {@link validate} plus what the active connection's engine cannot run. */
export function validateForEngine(
  state: BuilderState,
  schema: DatabaseSchema,
  dialect: QueryDialect = activeDialect(),
): BuilderIssue[] {
  // Cassandra: CQL's own rules (shared with the server), with the keyspace's indexes.
  if (dialect.engine === 'cassandra') {
    return [
      ...validate(state, schema),
      ...cqlIssues(state, schema, useCqlIndexStore.getState().indexes),
    ];
  }
  return [...validate(state, schema), ...dialectIssues(state, dialect)];
}
