import {
  CQL_OPERATOR_TEXT,
  cqlQueryIssues,
  cqlQueryTable,
  cqlRelationValueType,
  type ColumnRef,
  type CompiledQuery,
  type ConditionGroup,
  type CqlIndexDescription,
  type CqlQueryShape,
  type CqlQueryTable,
  type CqlRelation,
  type DatabaseSchema,
  type QuerySpec,
  type Scalar,
} from '@jarvis/shared';
import { cqlLiteral, cqlQuote, toCqlValue } from '../db/cassandra.js';
import { invalid, unsupported } from './compiler.js';

/*
 * QuerySpec → CQL for the visual query builder on Cassandra. A CQL SELECT reads one
 * table or materialized view, and can only restrict what its primary key and indexes
 * find; the rules are shared with the web builder (cql-query.ts), so a spec the
 * builder allows compiles and anything else is refused with the reason. Identifiers
 * are resolved against the introspected keyspace and quoted; values are bound as
 * `?`, typed per column (prepared statements).
 */

export interface CompiledCql extends CompiledQuery {
  /** The bound values, typed for the driver (Long, Uuid, LocalDate…), in `?` order. */
  values: unknown[];
  /** Rows per page: the spec's limit. Further pages continue from pageState. */
  pageSize: number;
}

const GENERIC_OPERATORS: Partial<Record<string, CqlRelation['operator']>> = {
  eq: 'eq',
  gt: 'gt',
  gte: 'gte',
  lt: 'lt',
  lte: 'lte',
  in: 'in',
};

/**
 * A plain WHERE group as CQL relations. CQL has only ANDed relations between a
 * column and values, so anything else is refused with what CQL lacks.
 */
function relationsFromWhere(group: ConditionGroup, column: (ref: ColumnRef) => string) {
  const out: CqlRelation[] = [];
  const walk = (g: ConditionGroup) => {
    if (g.op === 'or' && g.items.length > 1) unsupported('CQL has no OR: conditions are ANDed.');
    for (const item of g.items) {
      if (item.kind === 'group') {
        walk(item);
        continue;
      }
      if (item.kind === 'exists') unsupported('CQL has no subqueries (EXISTS).');
      if (item.kind === 'jsonContains') unsupported('CQL has no JSON functions.');
      if (item.left.kind !== 'column') {
        unsupported('CQL conditions compare a column (or token()) with values.');
      }
      if (item.subquery) unsupported('CQL has no subqueries (IN subquery).');
      if (item.right?.kind === 'column') {
        unsupported('CQL compares columns with values only, not with other columns.');
      }
      const name = column(item.left.column);
      if (item.operator === 'between') {
        const [low, high] = item.range!;
        out.push({ column: name, operator: 'gte', value: low });
        out.push({ column: name, operator: 'lte', value: high });
        continue;
      }
      const operator = GENERIC_OPERATORS[item.operator];
      if (!operator) {
        unsupported(
          [
            'like',
            'notLike',
            'regexp',
            'contains',
            'notContains',
            'startsWith',
            'endsWith',
          ].includes(item.operator)
            ? 'CQL has no LIKE or text matching. Compare whole values, or CONTAINS on a collection.'
            : item.operator === 'isNull' || item.operator === 'isNotNull'
              ? 'CQL cannot filter on IS NULL or IS NOT NULL.'
              : 'CQL has no NOT, != or NOT IN in SELECT conditions.',
        );
      }
      out.push(
        operator === 'in'
          ? { column: name, operator, values: item.values! }
          : { column: name, operator, value: (item.right as { value: Scalar }).value },
      );
    }
  };
  walk(group);
  return out;
}

/** Compiles a builder spec for Cassandra. `indexes` come from system_schema.indexes. */
export function compileCqlQuery(
  spec: QuerySpec,
  schema: DatabaseSchema,
  indexes: readonly CqlIndexDescription[],
): CompiledCql {
  if (spec.joins.length > 0) unsupported('Cassandra reads one table per query: CQL has no joins.');
  if (spec.with?.length) unsupported('CQL has no WITH queries.');
  if (spec.union?.length) unsupported('CQL has no UNION.');
  if (spec.having) unsupported('CQL has no HAVING. Filter rows with WHERE instead.');
  if (spec.offset > 0) {
    unsupported('Cassandra cannot skip rows: page forward with pageState instead of OFFSET.');
  }

  const info = schema.tables.find((t) => t.name === spec.from.table);
  if (!info) invalid(`Unknown table: ${spec.from.table}`);
  const table: CqlQueryTable = cqlQueryTable(info, indexes);
  const alias = spec.from.alias;
  const column = (ref: ColumnRef): string => {
    if (ref.table !== alias) invalid(`Unknown table alias: ${ref.table}`);
    if (!table.columns.some((c) => c.name === ref.column)) {
      invalid(`Unknown column: ${table.name}.${ref.column}`);
    }
    return ref.column;
  };

  const cql = spec.cql ?? {};
  const relations: CqlRelation[] = [
    ...(spec.where ? relationsFromWhere(spec.where, column) : []),
    ...(cql.where ?? []),
  ];
  const plain: { name: string; alias?: string }[] = [];
  const aggregates: { fn: string; column: string | null; distinct: boolean; alias?: string }[] = [];
  const order: ('plain' | 'aggregate')[] = [];
  for (const item of spec.select) {
    if (item.kind === 'column') {
      plain.push({ name: column(item.column), alias: item.alias });
      order.push('plain');
    } else if (item.kind === 'aggregate') {
      aggregates.push({
        fn: item.aggregate.fn,
        column: item.aggregate.column ? column(item.aggregate.column) : null,
        distinct: item.aggregate.distinct,
        alias: item.alias,
      });
      order.push('aggregate');
    } else {
      unsupported(
        'CQL has no computed expressions. Use WRITETIME, TTL, token or CAST (cql.selectors).',
      );
    }
  }
  const orderBy = spec.orderBy.map((o) => {
    if (o.expr.kind !== 'column') unsupported('CQL sorts by clustering columns only.');
    return { column: column(o.expr.column), direction: o.direction };
  });
  const shape: CqlQueryShape = {
    relations,
    allowFiltering: cql.allowFiltering ?? false,
    distinct: spec.distinct,
    columns: plain.map((p) => p.name),
    aggregates,
    selectors: cql.selectors ?? [],
    groupBy: spec.groupBy.map(column),
    orderBy,
    perPartitionLimit: cql.perPartitionLimit,
  };
  const issues = cqlQueryIssues(table, shape);
  if (issues.length > 0) unsupported(issues[0]!.message);

  const q = cqlQuote;
  const as = (text: string, name?: string) => (name ? `${text} AS ${q(name)}` : text);
  const selectList: string[] = [];
  let p = 0;
  let a = 0;
  for (const kind of order) {
    if (kind === 'plain') {
      const item = plain[p++]!;
      selectList.push(as(q(item.name), item.alias));
    } else {
      const item = aggregates[a++]!;
      selectList.push(as(`${item.fn}(${item.column ? q(item.column) : '*'})`, item.alias));
    }
  }
  const tokenOf = () => `token(${table.partitionKey.map((c) => q(c.name)).join(', ')})`;
  for (const s of shape.selectors) {
    if (s.fn === 'token') selectList.push(as(tokenOf(), s.alias));
    else if (s.fn === 'cast') selectList.push(as(`CAST(${q(s.column)} AS ${s.as})`, s.alias));
    else selectList.push(as(`${s.fn.toUpperCase()}(${q(s.column)})`, s.alias));
  }

  // Each relation twice: with `?` for Cassandra, with literals for reading and cqlsh.
  const params: Scalar[] = [];
  const values: unknown[] = [];
  const bound: string[] = [];
  const shown: string[] = [];
  for (const r of relations) {
    const c = r.column === null ? null : table.columns.find((x) => x.name === r.column)!;
    const left = c ? q(c.name) : tokenOf();
    // token() of the default Murmur3 partitioner is a bigint.
    const type = c ? cqlRelationValueType(c, r.operator) : 'bigint';
    if (!type) unsupported(`${r.column}: the builder cannot type a value for this column.`);
    const label = c ? c.name : 'token()';
    const bind = (raw: Scalar) => {
      const value = toCqlValue(type, raw, label);
      params.push(raw);
      values.push(value);
      return cqlLiteral(type, value);
    };
    const op = CQL_OPERATOR_TEXT[r.operator];
    if (r.operator === 'in') {
      const literals = r.values!.map(bind);
      bound.push(`${left} IN (${literals.map(() => '?').join(', ')})`);
      shown.push(`${left} IN (${literals.join(', ')})`);
    } else {
      const literal = bind(r.value!);
      bound.push(`${left} ${op} ?`);
      shown.push(`${left} ${op} ${literal}`);
    }
  }

  const statement = (where: string[]) => {
    const lines = [
      spec.distinct ? 'SELECT DISTINCT' : 'SELECT',
      (selectList.length > 0 ? selectList : ['*']).map((s) => `  ${s}`).join(',\n'),
      `FROM ${q(schema.database)}.${q(table.name)}`,
    ];
    if (where.length > 0) lines.push(`WHERE ${where.join('\n  AND ')}`);
    if (shape.groupBy.length > 0) lines.push(`GROUP BY ${shape.groupBy.map(q).join(', ')}`);
    if (orderBy.length > 0) {
      lines.push(
        `ORDER BY ${orderBy.map((o) => `${q(o.column)} ${o.direction.toUpperCase()}`).join(', ')}`,
      );
    }
    if (cql.perPartitionLimit !== undefined) {
      lines.push(`PER PARTITION LIMIT ${cql.perPartitionLimit}`);
    }
    if (cql.limit !== undefined) lines.push(`LIMIT ${cql.limit}`);
    if (shape.allowFiltering) lines.push('ALLOW FILTERING');
    return lines.join('\n');
  };

  return {
    sql: statement(bound),
    params,
    displaySql: statement(shown),
    values,
    pageSize: spec.limit,
  };
}
