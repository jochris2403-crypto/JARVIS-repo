import type {
  ColumnInfo,
  DatabaseSchema,
  QuerySpec,
  SelectCore,
  SubquerySpec,
  TableInfo,
} from '@jarvis/shared';
import { querySpecSchema } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { compileQuery } from './compiler.js';

function column(name: string, dataType = 'varchar'): ColumnInfo {
  return {
    name,
    position: 1,
    dataType,
    columnType: dataType,
    nullable: true,
    defaultValue: null,
    isPrimaryKey: false,
    autoIncrement: false,
    generated: false,
    extra: '',
    comment: '',
    charMaxLength: null,
    numericPrecision: null,
    numericScale: null,
  };
}

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return {
    name,
    type: 'table',
    engine: 'InnoDB',
    rowEstimate: 0,
    dataBytes: 0,
    indexBytes: 0,
    collation: null,
    comment: '',
    createdAt: null,
    updatedAt: null,
    autoIncrement: null,
    columns,
    primaryKey: [],
    indexes: [],
    foreignKeys: [],
    checks: [],
  };
}

const schema: DatabaseSchema = {
  database: 'crm',
  tables: [
    table('ContactDetails', [
      column('contact_id', 'int'),
      column('first_name'),
      column('status'),
      column('age', 'int'),
      column('balance', 'decimal'),
    ]),
    table('ContactPhones', [
      column('phone_id', 'int'),
      column('contact_id', 'int'),
      column('country_code'),
    ]),
    table('ContactEmails', [
      column('email_id', 'int'),
      column('contact_id', 'int'),
      column('email_address'),
    ]),
    table('odd`name', [column('we`ird'), column('question?')]),
    table('Profiles', [
      column('contact_id', 'int'),
      column('settings', 'json'),
      column('born', 'date'),
    ]),
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

const col = (table: string, name: string) => ({ table, column: name });
const colOp = (table: string, name: string) => ({
  kind: 'column' as const,
  column: col(table, name),
});

function spec(overrides: Partial<QuerySpec> = {}): QuerySpec {
  return querySpecSchema.parse({
    distinct: false,
    from: { table: 'ContactDetails', alias: 'ContactDetails' },
    joins: [],
    select: [],
    where: null,
    groupBy: [],
    having: null,
    orderBy: [],
    limit: 100,
    offset: 0,
    ...overrides,
  });
}

const compile = (overrides: Partial<QuerySpec> = {}) => compileQuery(spec(overrides), schema);

describe('compileQuery', () => {
  it('compiles the simplest query', () => {
    expect(compile()).toEqual({
      sql: 'SELECT\n  *\nFROM `crm`.`ContactDetails`\nLIMIT 100',
      params: [],
      displaySql: 'SELECT\n  *\nFROM `crm`.`ContactDetails`\nLIMIT 100',
    });
  });

  it('selects columns with aliases, DISTINCT, ordering and paging', () => {
    const { sql } = compile({
      distinct: true,
      select: [
        { kind: 'column', column: col('ContactDetails', 'first_name'), alias: 'First name' },
        { kind: 'column', column: col('ContactDetails', 'status') },
      ],
      orderBy: [
        { expr: colOp('ContactDetails', 'first_name'), direction: 'asc' },
        { expr: colOp('ContactDetails', 'age'), direction: 'desc' },
      ],
      limit: 25,
      offset: 50,
    });
    expect(sql).toBe(
      [
        'SELECT DISTINCT',
        '  `ContactDetails`.`first_name` AS `First name`,',
        '  `ContactDetails`.`status`',
        'FROM `crm`.`ContactDetails`',
        'ORDER BY `ContactDetails`.`first_name` ASC, `ContactDetails`.`age` DESC',
        'LIMIT 25 OFFSET 50',
      ].join('\n'),
    );
  });

  it('compiles every join type, composite conditions and self joins', () => {
    const { sql } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      joins: [
        {
          type: 'inner',
          table: 'ContactPhones',
          alias: 'p',
          on: [
            { left: col('c', 'contact_id'), operator: 'eq', right: col('p', 'contact_id') },
            { left: col('c', 'age'), operator: 'gte', right: col('p', 'phone_id') },
          ],
        },
        {
          type: 'left',
          table: 'ContactEmails',
          alias: 'e',
          on: [{ left: col('c', 'contact_id'), operator: 'eq', right: col('e', 'contact_id') }],
        },
        {
          type: 'right',
          table: 'ContactDetails',
          alias: 'manager',
          on: [{ left: col('c', 'age'), operator: 'lt', right: col('manager', 'age') }],
        },
        { type: 'cross', table: 'ContactPhones', alias: 'p2', on: [] },
      ],
    });
    expect(sql).toContain('FROM `crm`.`ContactDetails` AS `c`');
    expect(sql).toContain(
      '  INNER JOIN `crm`.`ContactPhones` AS `p` ON `c`.`contact_id` = `p`.`contact_id` AND `c`.`age` >= `p`.`phone_id`',
    );
    expect(sql).toContain(
      '  LEFT JOIN `crm`.`ContactEmails` AS `e` ON `c`.`contact_id` = `e`.`contact_id`',
    );
    expect(sql).toContain(
      '  RIGHT JOIN `crm`.`ContactDetails` AS `manager` ON `c`.`age` < `manager`.`age`',
    );
    expect(sql).toContain('  CROSS JOIN `crm`.`ContactPhones` AS `p2`');
  });

  it('compiles the nested condition example from the specification', () => {
    const result = compile({
      joins: [
        {
          type: 'left',
          table: 'ContactPhones',
          alias: 'ContactPhones',
          on: [
            {
              left: col('ContactDetails', 'contact_id'),
              operator: 'eq',
              right: col('ContactPhones', 'contact_id'),
            },
          ],
        },
        {
          type: 'left',
          table: 'ContactEmails',
          alias: 'ContactEmails',
          on: [
            {
              left: col('ContactDetails', 'contact_id'),
              operator: 'eq',
              right: col('ContactEmails', 'contact_id'),
            },
          ],
        },
      ],
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'status'),
            operator: 'eq',
            right: { kind: 'value', value: 'ACTIVE' },
          },
          {
            kind: 'group',
            op: 'or',
            items: [
              {
                kind: 'condition',
                left: colOp('ContactPhones', 'country_code'),
                operator: 'eq',
                right: { kind: 'value', value: '+91' },
              },
              {
                kind: 'condition',
                left: colOp('ContactEmails', 'email_address'),
                operator: 'like',
                right: { kind: 'value', value: '%@gmail.com' },
              },
            ],
          },
        ],
      },
    });
    expect(result.sql).toContain(
      'WHERE `ContactDetails`.`status` = ?\n  AND (`ContactPhones`.`country_code` = ? OR `ContactEmails`.`email_address` LIKE ?)',
    );
    expect(result.params).toEqual(['ACTIVE', '+91', '%@gmail.com']);
    expect(result.displaySql).toContain(
      "WHERE `ContactDetails`.`status` = 'ACTIVE'\n  AND (`ContactPhones`.`country_code` = '+91' OR `ContactEmails`.`email_address` LIKE '%@gmail.com')",
    );
  });

  it('compiles every operator', () => {
    const cond = (operator: string, extra: object) => ({
      kind: 'condition' as const,
      left: colOp('ContactDetails', 'first_name'),
      operator,
      ...extra,
    });
    const v = (value: string) => ({ right: { kind: 'value', value } });
    const { sql, params } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          cond('eq', v('a')),
          cond('neq', v('b')),
          cond('gt', v('c')),
          cond('gte', v('d')),
          cond('lt', v('e')),
          cond('lte', v('f')),
          cond('like', v('g%')),
          cond('notLike', v('h%')),
          cond('regexp', v('^i')),
          cond('in', { values: ['j', 'k'] }),
          cond('notIn', { values: ['l'] }),
          cond('between', { range: ['m', 'n'] }),
          cond('notBetween', { range: ['o', 'p'] }),
          cond('isNull', {}),
          cond('isNotNull', {}),
          cond('eq', { right: { kind: 'column', column: col('ContactDetails', 'status') } }),
        ],
      } as QuerySpec['where'],
    });
    const c = '`ContactDetails`.`first_name`';
    expect(sql.split('WHERE ')[1]!.split('\nLIMIT')[0]!.split('\n  AND ')).toEqual([
      `${c} = ?`,
      `${c} <> ?`,
      `${c} > ?`,
      `${c} >= ?`,
      `${c} < ?`,
      `${c} <= ?`,
      `${c} LIKE ?`,
      `${c} NOT LIKE ?`,
      `${c} REGEXP ?`,
      `${c} IN (?, ?)`,
      `${c} NOT IN (?)`,
      `${c} BETWEEN ? AND ?`,
      `${c} NOT BETWEEN ? AND ?`,
      `${c} IS NULL`,
      `${c} IS NOT NULL`,
      `${c} = \`ContactDetails\`.\`status\``,
    ]);
    expect(params).toEqual(
      'abcdefghijklmnop'
        .split('')
        .map((ch, i) => (i === 6 || i === 7 ? `${ch}%` : i === 8 ? `^${ch}` : ch)),
    );
  });

  it('sends numeric text as numbers for numeric columns only', () => {
    const { params, displaySql } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'age'),
            operator: 'gt',
            right: { kind: 'value', value: '30' },
          },
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'balance'),
            operator: 'between',
            range: ['1.5', '99999999999999999999'],
          },
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'first_name'),
            operator: 'eq',
            right: { kind: 'value', value: '42' },
          },
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'age'),
            operator: 'like',
            right: { kind: 'value', value: '3' },
          },
        ],
      },
    });
    // The 20-digit value stays text so no precision is lost; the LIKE pattern stays text.
    expect(params).toEqual([30, 1.5, '99999999999999999999', '42', '3']);
    expect(displaySql).toContain('`ContactDetails`.`age` > 30');
    expect(displaySql).toContain("`ContactDetails`.`first_name` = '42'");
  });

  it('compiles aggregates, GROUP BY, HAVING and ordering by an aggregate', () => {
    const count = { fn: 'COUNT' as const, column: null, distinct: false };
    const { sql, params } = compile({
      select: [
        { kind: 'column', column: col('ContactDetails', 'status') },
        { kind: 'aggregate', aggregate: count, alias: 'contacts' },
        {
          kind: 'aggregate',
          aggregate: { fn: 'COUNT', column: col('ContactDetails', 'first_name'), distinct: true },
          alias: 'names',
        },
        {
          kind: 'aggregate',
          aggregate: { fn: 'AVG', column: col('ContactDetails', 'age'), distinct: false },
        },
        {
          kind: 'aggregate',
          aggregate: {
            fn: 'GROUP_CONCAT',
            column: col('ContactDetails', 'first_name'),
            distinct: false,
            separator: ' | ',
          },
        },
      ],
      groupBy: [col('ContactDetails', 'status')],
      having: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: { kind: 'aggregate', aggregate: count },
            operator: 'gte',
            right: { kind: 'value', value: '2' },
          },
        ],
      },
      orderBy: [{ expr: { kind: 'aggregate', aggregate: count }, direction: 'desc' }],
    });
    expect(sql).toBe(
      [
        'SELECT',
        '  `ContactDetails`.`status`,',
        '  COUNT(*) AS `contacts`,',
        '  COUNT(DISTINCT `ContactDetails`.`first_name`) AS `names`,',
        '  AVG(`ContactDetails`.`age`),',
        "  GROUP_CONCAT(`ContactDetails`.`first_name` SEPARATOR ' | ')",
        'FROM `crm`.`ContactDetails`',
        'GROUP BY `ContactDetails`.`status`',
        'HAVING COUNT(*) >= ?',
        'ORDER BY COUNT(*) DESC',
        'LIMIT 100',
      ].join('\n'),
    );
    expect(params).toEqual([2]);
  });

  it('omits empty condition groups', () => {
    const { sql } = compile({
      where: { kind: 'group', op: 'and', items: [{ kind: 'group', op: 'or', items: [] }] },
    });
    expect(sql).not.toContain('WHERE');
  });
});

describe('compileQuery — safety', () => {
  const hostile = "'; DROP TABLE ContactDetails; --";

  it('never places values in the SQL text', () => {
    const { sql, params } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'first_name'),
            operator: 'eq',
            right: { kind: 'value', value: hostile },
          },
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'status'),
            operator: 'in',
            values: [hostile, '`'],
          },
        ],
      },
    });
    expect(sql).not.toContain('DROP');
    expect(params).toEqual([hostile, hostile, '`']);
  });

  it('escapes values in the display SQL', () => {
    const { displaySql } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('ContactDetails', 'first_name'),
            operator: 'eq',
            right: { kind: 'value', value: "O'Brien" },
          },
        ],
      },
    });
    expect(displaySql).toContain("= 'O\\'Brien'");
  });

  it('rejects tables and columns that are not in the schema', () => {
    expect(() => compile({ from: { table: 'mysql.user', alias: 'u' } })).toThrow(/does not exist/);
    expect(() => compile({ from: { table: 'ContactDetails` WHERE 1=1; --', alias: 'x' } })).toThrow(
      /does not exist/,
    );
    expect(() =>
      compile({
        select: [
          { kind: 'column', column: col('ContactDetails', 'password` FROM mysql.user; --') },
        ],
      }),
    ).toThrow(/does not exist/);
    expect(() =>
      compile({ select: [{ kind: 'column', column: col('Other', 'first_name') }] }),
    ).toThrow(/not a table in this query/);
  });

  it('quotes identifiers that contain backticks or question marks', () => {
    const { sql, displaySql, params } = compile({
      from: { table: 'odd`name', alias: 't' },
      select: [{ kind: 'column', column: col('t', 'we`ird'), alias: 'a`b' }],
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('t', 'question?'),
            operator: 'eq',
            right: { kind: 'value', value: 'x' },
          },
        ],
      },
    });
    expect(sql).toContain('`t`.`we``ird` AS `a``b`');
    expect(sql).toContain('FROM `crm`.`odd``name` AS `t`');
    // The `?` inside the identifier is not mistaken for a placeholder.
    expect(displaySql).toContain("`t`.`question?` = 'x'");
    expect(params).toEqual(['x']);
  });

  it('rejects malformed specs at the schema boundary', () => {
    const base = spec();
    const bad = (patch: object) => querySpecSchema.safeParse({ ...base, ...patch }).success;
    expect(bad({ from: { table: 'ContactDetails', alias: 'a b; DROP' } })).toBe(false);
    expect(bad({ limit: 100000 })).toBe(false);
    expect(bad({ limit: '10; DROP TABLE x' })).toBe(false);
    expect(bad({ offset: -1 })).toBe(false);
    expect(
      bad({ orderBy: [{ expr: colOp('ContactDetails', 'age'), direction: 'asc; DROP' }] }),
    ).toBe(false);
    expect(
      bad({
        select: [{ kind: 'aggregate', aggregate: { fn: 'SLEEP', column: null, distinct: false } }],
      }),
    ).toBe(false);
    expect(
      bad({
        select: [
          {
            kind: 'aggregate',
            aggregate: {
              fn: 'GROUP_CONCAT',
              column: col('ContactDetails', 'age'),
              distinct: false,
              separator: "' , (SELECT 1) '",
            },
          },
        ],
      }),
    ).toBe(false);
    expect(
      bad({
        select: [{ kind: 'aggregate', aggregate: { fn: 'SUM', column: null, distinct: false } }],
      }),
    ).toBe(false);
  });

  it('rejects structurally invalid queries', () => {
    const on = [
      {
        left: col('ContactDetails', 'contact_id'),
        operator: 'eq' as const,
        right: col('p', 'contact_id'),
      },
    ];
    expect(() =>
      compile({ joins: [{ type: 'inner', table: 'ContactPhones', alias: 'p', on: [] }] }),
    ).toThrow(/needs at least one condition/);
    expect(() =>
      compile({ joins: [{ type: 'cross', table: 'ContactPhones', alias: 'p', on }] }),
    ).toThrow(/cannot have conditions/);
    expect(() =>
      compile({
        joins: [{ type: 'cross', table: 'ContactPhones', alias: 'contactdetails', on: [] }],
      }),
    ).toThrow(/used more than once/);
    expect(() =>
      compile({
        where: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: {
                kind: 'aggregate',
                aggregate: { fn: 'COUNT', column: null, distinct: false },
              },
              operator: 'gt',
              right: { kind: 'value', value: 1 },
            },
          ],
        },
      }),
    ).toThrow(/use HAVING/);
  });

  it('matches text literally: %, _ and the escape character are escaped, in any SQL mode', () => {
    const where = (
      operator: 'contains' | 'notContains' | 'startsWith' | 'endsWith',
      value: string,
    ) =>
      compile({
        where: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: colOp('ContactDetails', 'first_name'),
              operator,
              right: { kind: 'value', value },
            },
          ],
        },
      });
    const contains = where('contains', 'user_id 50%!');
    expect(contains.sql).toContain("`ContactDetails`.`first_name` LIKE ? ESCAPE '!'");
    expect(contains.params).toEqual(['%user!_id 50!%!!%']);
    expect(where('startsWith', 'ab').params).toEqual(['ab%']);
    expect(where('endsWith', 'ab').params).toEqual(['%ab']);
    expect(where('notContains', 'x').sql).toContain("NOT LIKE ? ESCAPE '!'");
  });

  it('text matching needs a value, not a column', () => {
    expect(() =>
      compile({
        where: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: colOp('ContactDetails', 'first_name'),
              operator: 'contains',
              right: { kind: 'column', column: col('ContactDetails', 'status') },
            },
          ],
        },
      }),
    ).toThrow();
  });
});

const where = (...items: unknown[]) => ({ kind: 'group', op: 'and', items }) as QuerySpec['where'];
const value = (v: string | number) => ({ kind: 'value' as const, value: v });
const colExpr = (t: string, c: string) => ({ kind: 'column' as const, column: col(t, c) });

describe('compileQuery — computed columns and functions', () => {
  it('compiles whitelisted functions and arithmetic with bound values', () => {
    const { sql, params, displaySql } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      select: [
        {
          kind: 'expression',
          alias: 'label',
          expr: {
            kind: 'function',
            fn: 'CONCAT',
            args: [
              { kind: 'function', fn: 'UPPER', args: [colExpr('c', 'first_name')] },
              value(' – '),
              colExpr('c', 'status'),
            ],
          },
        },
        {
          kind: 'expression',
          alias: 'with tax',
          expr: {
            kind: 'function',
            fn: 'ROUND',
            args: [
              {
                kind: 'arithmetic',
                op: 'multiply',
                left: colExpr('c', 'balance'),
                right: value('1.2'),
              },
              value('2'),
            ],
          },
        },
      ],
      where: where({
        kind: 'condition',
        left: {
          kind: 'expression',
          expr: { kind: 'function', fn: 'LOWER', args: [colExpr('c', 'status')] },
        },
        operator: 'eq',
        right: { kind: 'value', value: 'active' },
      }),
    });
    expect(sql).toBe(
      [
        'SELECT',
        '  CONCAT(UPPER(`c`.`first_name`), ?, `c`.`status`) AS `label`,',
        '  ROUND((`c`.`balance` * ?), ?) AS `with tax`',
        'FROM `crm`.`ContactDetails` AS `c`',
        'WHERE LOWER(`c`.`status`) = ?',
        'LIMIT 100',
      ].join('\n'),
    );
    // Numeric positions get numbers; text stays text.
    expect(params).toEqual([' – ', 1.2, 2, 'active']);
    expect(displaySql).toContain("CONCAT(UPPER(`c`.`first_name`), ' – ', `c`.`status`)");
  });

  it('compiles CASE, CAST and date functions', () => {
    const { sql, params } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      select: [
        {
          kind: 'expression',
          alias: 'band',
          expr: {
            kind: 'case',
            branches: [
              {
                when: where({
                  kind: 'condition',
                  left: colOp('c', 'age'),
                  operator: 'lt',
                  right: { kind: 'value', value: '18' },
                })!,
                then: value('minor'),
              },
            ],
            else: value('adult'),
          },
        },
        {
          kind: 'expression',
          alias: 'n',
          expr: { kind: 'cast', expr: colExpr('c', 'status'), as: 'decimal', scale: 3 },
        },
        {
          kind: 'expression',
          alias: 'born',
          expr: {
            kind: 'function',
            fn: 'DATE_FORMAT',
            args: [colExpr('c', 'first_name'), value('%d/%m/%Y')],
          },
        },
        { kind: 'expression', alias: 'today', expr: { kind: 'function', fn: 'CURDATE', args: [] } },
      ],
    });
    expect(sql).toContain('  CASE WHEN `c`.`age` < ? THEN ? ELSE ? END AS `band`,');
    expect(sql).toContain('  CAST(`c`.`status` AS DECIMAL(65, 3)) AS `n`,');
    expect(sql).toContain('  DATE_FORMAT(`c`.`first_name`, ?) AS `born`,');
    expect(sql).toContain('  CURDATE() AS `today`');
    expect(params).toEqual([18, 'minor', 'adult', '%d/%m/%Y']);
  });

  it('rejects wrong arity, unsafe date formats and unknown functions', () => {
    const select = (expr: unknown) =>
      ({ select: [{ kind: 'expression', alias: 'x', expr }] }) as Partial<QuerySpec>;
    expect(() => compile(select({ kind: 'function', fn: 'UPPER', args: [] }))).toThrow(
      /UPPER takes 1 argument/,
    );
    expect(() =>
      compile(
        select({
          kind: 'function',
          fn: 'DATE_FORMAT',
          args: [colExpr('ContactDetails', 'status'), value("%Y'); DROP TABLE x; --")],
        }),
      ),
    ).toThrow(/DATE_FORMAT needs a format/);
    expect(() =>
      compile(
        select({
          kind: 'function',
          fn: 'DATE_FORMAT',
          args: [colExpr('ContactDetails', 'status'), colExpr('ContactDetails', 'status')],
        }),
      ),
    ).toThrow(/DATE_FORMAT needs a format/);
    const bad = (expr: unknown) =>
      querySpecSchema.safeParse({ ...spec(), select: [{ kind: 'expression', alias: 'x', expr }] })
        .success;
    expect(bad({ kind: 'function', fn: 'SLEEP', args: [value(5)] })).toBe(false);
    expect(bad({ kind: 'function', fn: 'LOAD_FILE', args: [value('/etc/passwd')] })).toBe(false);
    expect(bad({ kind: 'cast', expr: value(1), as: 'BINARY) UNION SELECT 1 --' })).toBe(false);
    expect(bad({ kind: 'cast', expr: value(1), as: 'decimal', scale: 99 })).toBe(false);
    expect(bad({ kind: 'arithmetic', op: '||', left: value(1), right: value(2) })).toBe(false);
    // A computed column must be named.
    expect(
      querySpecSchema.safeParse({ ...spec(), select: [{ kind: 'expression', expr: value(1) }] })
        .success,
    ).toBe(false);
  });

  it('keeps aggregates out of WHERE and lets HAVING use computed expressions', () => {
    const ratio = {
      kind: 'arithmetic' as const,
      op: 'divide' as const,
      left: {
        kind: 'aggregate' as const,
        aggregate: { fn: 'SUM' as const, column: col('c', 'balance'), distinct: false },
      },
      right: {
        kind: 'aggregate' as const,
        aggregate: { fn: 'COUNT' as const, column: null, distinct: false },
      },
    };
    const condition = {
      kind: 'condition',
      left: { kind: 'expression', expr: ratio },
      operator: 'gt',
      right: { kind: 'value', value: '10' },
    };
    expect(() =>
      compile({ from: { table: 'ContactDetails', alias: 'c' }, where: where(condition) }),
    ).toThrow(/use HAVING/);
    const { sql, params } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      groupBy: [col('c', 'status')],
      having: where(condition),
    });
    expect(sql).toContain('HAVING (SUM(`c`.`balance`) / COUNT(*)) > ?');
    expect(params).toEqual([10]);
  });
});

describe('compileQuery — JSON', () => {
  it('extracts a JSON path and filters with JSON_CONTAINS, all as parameters', () => {
    const extract = {
      kind: 'json' as const,
      column: col('p', 'settings'),
      path: '$.theme.colors[0]',
      unquote: true,
    };
    const { sql, params } = compile({
      from: { table: 'Profiles', alias: 'p' },
      select: [{ kind: 'expression', alias: 'colour', expr: extract }],
      where: where(
        {
          kind: 'condition',
          left: { kind: 'expression', expr: extract },
          operator: 'eq',
          right: { kind: 'value', value: 'red' },
        },
        {
          kind: 'jsonContains',
          left: colOp('p', 'settings'),
          candidate: 'true',
          path: '$.newsletter',
          not: false,
        },
        { kind: 'jsonContains', left: colOp('p', 'settings'), candidate: '["x"]', not: true },
      ),
      orderBy: [{ expr: { kind: 'expression', expr: extract }, direction: 'desc' }],
    });
    expect(sql).toContain('  JSON_UNQUOTE(JSON_EXTRACT(`p`.`settings`, ?)) AS `colour`');
    expect(sql).toContain('WHERE JSON_UNQUOTE(JSON_EXTRACT(`p`.`settings`, ?)) = ?');
    expect(sql).toContain('  AND JSON_CONTAINS(`p`.`settings`, ?, ?)');
    expect(sql).toContain('  AND NOT JSON_CONTAINS(`p`.`settings`, ?)');
    expect(sql).toContain('ORDER BY JSON_UNQUOTE(JSON_EXTRACT(`p`.`settings`, ?)) DESC');
    expect(params).toEqual([
      '$.theme.colors[0]',
      '$.theme.colors[0]',
      'red',
      'true',
      '$.newsletter',
      '["x"]',
      '$.theme.colors[0]',
    ]);
  });

  it('validates paths, JSON candidates and the column type', () => {
    const path = (p: string) =>
      querySpecSchema.safeParse({
        ...spec({ from: { table: 'Profiles', alias: 'p' } }),
        select: [
          {
            kind: 'expression',
            alias: 'x',
            expr: { kind: 'json', column: col('p', 'settings'), path: p, unquote: true },
          },
        ],
      }).success;
    expect(path('$')).toBe(true);
    expect(path('$.a.b[0]')).toBe(true);
    expect(path('$.tags[*]')).toBe(true);
    expect(path("$.a') OR 1=1 --")).toBe(false);
    expect(path('a.b')).toBe(false);
    expect(path('$."quoted key"')).toBe(false);
    const contains = (candidate: string, p?: string) =>
      querySpecSchema.safeParse({
        ...spec(),
        where: where({
          kind: 'jsonContains',
          left: colOp('ContactDetails', 'status'),
          candidate,
          path: p,
          not: false,
        }),
      }).success;
    expect(contains('"dark"')).toBe(true);
    expect(contains('dark')).toBe(false);
    expect(contains('1', '$.a[*]')).toBe(false);
    expect(() =>
      compile({
        from: { table: 'ContactDetails', alias: 'c' },
        select: [
          {
            kind: 'expression',
            alias: 'x',
            expr: { kind: 'json', column: col('c', 'age'), path: '$.a', unquote: true },
          },
        ],
      }),
    ).toThrow(/not a JSON or text column/);
  });
});

describe('compileQuery — window functions', () => {
  const ranked = {
    kind: 'window' as const,
    fn: 'ROW_NUMBER' as const,
    partitionBy: [colExpr('c', 'status')],
    orderBy: [{ expr: colExpr('c', 'age'), direction: 'desc' as const }],
  };

  it('compiles OVER (PARTITION BY … ORDER BY …) and LAG with an offset', () => {
    const { sql } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      select: [
        { kind: 'expression', alias: 'rank in status', expr: ranked },
        {
          kind: 'expression',
          alias: 'previous',
          expr: {
            kind: 'window',
            fn: 'LAG',
            arg: colExpr('c', 'balance'),
            offset: 2,
            partitionBy: [],
            orderBy: [{ expr: colExpr('c', 'contact_id'), direction: 'asc' }],
          },
        },
        {
          kind: 'expression',
          alias: 'total',
          expr: {
            kind: 'window',
            fn: 'SUM',
            arg: colExpr('c', 'balance'),
            partitionBy: [],
            orderBy: [],
          },
        },
        {
          kind: 'expression',
          alias: 'rows',
          expr: { kind: 'window', fn: 'COUNT', partitionBy: [], orderBy: [] },
        },
      ],
      orderBy: [{ expr: { kind: 'output', name: 'rank in status' }, direction: 'asc' }],
    });
    expect(sql).toContain(
      '  ROW_NUMBER() OVER (PARTITION BY `c`.`status` ORDER BY `c`.`age` DESC) AS `rank in status`,',
    );
    expect(sql).toContain(
      '  LAG(`c`.`balance`, 2) OVER (ORDER BY `c`.`contact_id` ASC) AS `previous`,',
    );
    expect(sql).toContain('  SUM(`c`.`balance`) OVER () AS `total`,');
    expect(sql).toContain('  COUNT(*) OVER () AS `rows`');
    expect(sql).toContain('ORDER BY `rank in status` ASC');
  });

  it('rejects window functions outside SELECT/ORDER BY and on servers older than MySQL 8', () => {
    expect(() =>
      compile({
        from: { table: 'ContactDetails', alias: 'c' },
        where: where({
          kind: 'condition',
          left: { kind: 'expression', expr: ranked },
          operator: 'eq',
          right: { kind: 'value', value: 1 },
        }),
      }),
    ).toThrow(/Window functions can only be used/);
    const withWindow = spec({
      from: { table: 'ContactDetails', alias: 'c' },
      select: [{ kind: 'expression', alias: 'r', expr: ranked }],
    });
    expect(() => compileQuery(withWindow, schema, { serverVersion: '5.7.44-log' })).toThrow(
      'Window functions need MySQL 8.0 or later (or MariaDB 10.2 or later); this server runs 5.7.44-log.',
    );
    expect(() =>
      compileQuery(withWindow, schema, { serverVersion: '5.5.5-10.1.48-MariaDB' }),
    ).toThrow(/need MySQL 8.0/);
    expect(() =>
      compileQuery(withWindow, schema, { serverVersion: '10.6.12-MariaDB' }),
    ).not.toThrow();
    expect(() => compileQuery(withWindow, schema, { serverVersion: '8.0.45' })).not.toThrow();
    expect(() => compileQuery(withWindow, schema, { serverVersion: null })).not.toThrow();
    expect(() =>
      compile({
        select: [
          {
            kind: 'expression',
            alias: 'r',
            expr: { ...ranked, arg: colExpr('ContactDetails', 'age') },
          },
        ],
      }),
    ).toThrow(/takes no value/);
    expect(() =>
      compile({
        select: [
          {
            kind: 'expression',
            alias: 'r',
            expr: { kind: 'window', fn: 'LAG', partitionBy: [], orderBy: [] },
          },
        ],
      }),
    ).toThrow(/LAG needs a value/);
  });
});

describe('compileQuery — subqueries', () => {
  const phones = (overrides: object = {}): SubquerySpec => ({
    distinct: false,
    from: { table: 'ContactPhones', alias: 'p' },
    joins: [],
    select: [],
    where: null,
    groupBy: [],
    having: null,
    ...overrides,
  });

  it('compiles IN (subquery) with its own bound values', () => {
    const { sql, params } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      where: where(
        {
          kind: 'condition',
          left: colOp('c', 'status'),
          operator: 'eq',
          right: { kind: 'value', value: 'ACTIVE' },
        },
        {
          kind: 'condition',
          left: colOp('c', 'contact_id'),
          operator: 'notIn',
          subquery: phones({
            select: [{ kind: 'column', column: col('p', 'contact_id') }],
            where: where({
              kind: 'condition',
              left: colOp('p', 'country_code'),
              operator: 'eq',
              right: { kind: 'value', value: '+91' },
            }),
          }),
        },
      ),
    });
    expect(sql).toBe(
      [
        'SELECT',
        '  *',
        'FROM `crm`.`ContactDetails` AS `c`',
        'WHERE `c`.`status` = ?',
        '  AND `c`.`contact_id` NOT IN (',
        '    SELECT',
        '      `p`.`contact_id`',
        '    FROM `crm`.`ContactPhones` AS `p`',
        '    WHERE `p`.`country_code` = ?',
        '  )',
        'LIMIT 100',
      ].join('\n'),
    );
    expect(params).toEqual(['ACTIVE', '+91']);
  });

  it('compiles correlated EXISTS / NOT EXISTS', () => {
    const { sql } = compile({
      from: { table: 'ContactDetails', alias: 'c' },
      where: where({
        kind: 'exists',
        not: true,
        subquery: phones({
          where: {
            kind: 'group',
            op: 'or',
            items: [
              {
                kind: 'condition',
                left: colOp('p', 'country_code'),
                operator: 'eq',
                right: { kind: 'value', value: '+1' },
              },
              { kind: 'condition', left: colOp('p', 'country_code'), operator: 'isNull' },
            ],
          },
          correlate: [{ inner: col('p', 'contact_id'), outer: col('c', 'contact_id') }],
        }),
      }),
    });
    expect(sql).toContain(
      [
        'WHERE NOT EXISTS (',
        '    SELECT',
        '      1',
        '    FROM `crm`.`ContactPhones` AS `p`',
        '    WHERE (`p`.`country_code` = ?',
        '      OR `p`.`country_code` IS NULL)',
        '      AND `p`.`contact_id` = `c`.`contact_id`',
        '  )',
      ].join('\n'),
    );
  });

  it('keeps subquery scopes apart', () => {
    const inSub = (sub: object) =>
      compile({
        from: { table: 'ContactDetails', alias: 'c' },
        where: where({
          kind: 'condition',
          left: colOp('c', 'contact_id'),
          operator: 'in',
          subquery: phones(sub),
        }),
      });
    expect(() => inSub({})).toThrow(/must return exactly one column; it returns 3/);
    // The subquery cannot silently read the outer row except through `correlate`.
    expect(() => inSub({ select: [{ kind: 'column', column: col('c', 'contact_id') }] })).toThrow(
      /not a table in this query/,
    );
    expect(() =>
      inSub({
        from: { table: 'ContactPhones', alias: 'C' },
        select: [{ kind: 'column', column: col('C', 'phone_id') }],
      }),
    ).toThrow(/already used by the outer query/);
    expect(() =>
      inSub({
        select: [{ kind: 'column', column: col('p', 'contact_id') }],
        correlate: [{ inner: col('p', 'contact_id'), outer: col('x', 'contact_id') }],
      }),
    ).toThrow(/"x" is not a table/);
    expect(
      querySpecSchema.safeParse({
        ...spec(),
        where: where({
          kind: 'condition',
          left: colOp('ContactDetails', 'age'),
          operator: 'in',
          values: [1],
          subquery: phones(),
        }),
      }).success,
    ).toBe(false);
    expect(
      querySpecSchema.safeParse({
        ...spec(),
        where: where({
          kind: 'condition',
          left: colOp('ContactDetails', 'age'),
          operator: 'eq',
          right: { kind: 'value', value: 1 },
          subquery: phones(),
        }),
      }).success,
    ).toBe(false);
  });
});

describe('compileQuery — UNION and WITH', () => {
  const core = (
    table: string,
    alias: string,
    columns: string[],
    overrides: object = {},
  ): SelectCore => ({
    distinct: false,
    from: { table, alias },
    joins: [],
    select: columns.map((c) => ({ kind: 'column' as const, column: col(alias, c) })),
    where: null,
    groupBy: [],
    having: null,
    ...overrides,
  });

  it('combines parts with UNION / UNION ALL and sorts the whole result by output name', () => {
    const { sql, params } = compile({
      from: { table: 'ContactEmails', alias: 'e' },
      select: [
        { kind: 'column', column: col('e', 'contact_id') },
        { kind: 'column', column: col('e', 'email_address'), alias: 'contact' },
      ],
      where: where({
        kind: 'condition',
        left: colOp('e', 'email_id'),
        operator: 'gt',
        right: { kind: 'value', value: '1' },
      }),
      union: [
        {
          all: true,
          query: core('ContactPhones', 'p', ['contact_id', 'country_code'], {
            where: where({
              kind: 'condition',
              left: colOp('p', 'phone_id'),
              operator: 'lt',
              right: { kind: 'value', value: '9' },
            }),
          }),
        },
        { all: false, query: core('ContactPhones', 'p', ['contact_id', 'phone_id']) },
      ],
      orderBy: [{ expr: { kind: 'output', name: 'contact' }, direction: 'asc' }],
      limit: 10,
    });
    expect(sql).toBe(
      [
        'SELECT',
        '  `e`.`contact_id`,',
        '  `e`.`email_address` AS `contact`',
        'FROM `crm`.`ContactEmails` AS `e`',
        'WHERE `e`.`email_id` > ?',
        'UNION ALL',
        'SELECT',
        '  `p`.`contact_id`,',
        '  `p`.`country_code`',
        'FROM `crm`.`ContactPhones` AS `p`',
        'WHERE `p`.`phone_id` < ?',
        'UNION',
        'SELECT',
        '  `p`.`contact_id`,',
        '  `p`.`phone_id`',
        'FROM `crm`.`ContactPhones` AS `p`',
        'ORDER BY `contact` ASC',
        'LIMIT 10',
      ].join('\n'),
    );
    expect(params).toEqual([1, 9]);
  });

  it('explains incompatible UNION parts and sort keys', () => {
    const base = {
      from: { table: 'ContactEmails', alias: 'e' },
      select: [{ kind: 'column', column: col('e', 'email_id') }],
    } as Partial<QuerySpec>;
    expect(() =>
      compile({
        ...base,
        union: [{ all: true, query: core('ContactPhones', 'p', ['contact_id', 'phone_id']) }],
      } as Partial<QuerySpec>),
    ).toThrow(
      'UNION query 2 returns 2 columns but the first query returns 1. Every part of a UNION must return the same number of columns.',
    );
    // `*` counts every column of the part's tables.
    expect(() =>
      compile({
        ...base,
        union: [{ all: true, query: core('ContactPhones', 'p', []) }],
      } as Partial<QuerySpec>),
    ).toThrow(/returns 3 columns/);
    const union = [{ all: true, query: core('ContactPhones', 'p', ['phone_id']) }];
    expect(() =>
      compile({
        ...base,
        union,
        orderBy: [{ expr: colOp('e', 'email_id'), direction: 'asc' }],
      } as Partial<QuerySpec>),
    ).toThrow(/only be sorted by its output columns/);
    expect(() =>
      compile({
        ...base,
        union,
        orderBy: [{ expr: { kind: 'output', name: 'nope' }, direction: 'asc' }],
      } as Partial<QuerySpec>),
    ).toThrow(/"nope" is not an output column/);
  });

  it('compiles WITH queries usable as tables, in text order of parameters', () => {
    const { sql, params } = compile({
      with: [
        {
          name: 'active',
          query: core('ContactDetails', 'c', ['contact_id', 'first_name'], {
            where: where({
              kind: 'condition',
              left: colOp('c', 'status'),
              operator: 'eq',
              right: { kind: 'value', value: 'ACTIVE' },
            }),
          }),
        },
        {
          name: 'phone_counts',
          query: core('ContactPhones', 'p', ['contact_id'], {
            select: [
              { kind: 'column', column: col('p', 'contact_id') },
              {
                kind: 'aggregate',
                aggregate: { fn: 'COUNT', column: null, distinct: false },
                alias: 'phones',
              },
            ],
            groupBy: [col('p', 'contact_id')],
          }),
        },
      ],
      from: { table: 'active', alias: 'a' },
      joins: [
        {
          type: 'left',
          table: 'phone_counts',
          alias: 'phone_counts',
          on: [
            {
              left: col('a', 'contact_id'),
              operator: 'eq',
              right: col('phone_counts', 'contact_id'),
            },
          ],
        },
      ],
      select: [
        { kind: 'column', column: col('a', 'first_name') },
        { kind: 'column', column: col('phone_counts', 'phones') },
      ],
      where: where({
        kind: 'condition',
        left: colOp('phone_counts', 'phones'),
        operator: 'gte',
        right: { kind: 'value', value: '2' },
      }),
    });
    expect(sql).toBe(
      [
        'WITH `active` AS (',
        '  SELECT',
        '    `c`.`contact_id`,',
        '    `c`.`first_name`',
        '  FROM `crm`.`ContactDetails` AS `c`',
        '  WHERE `c`.`status` = ?',
        '),',
        '`phone_counts` AS (',
        '  SELECT',
        '    `p`.`contact_id`,',
        '    COUNT(*) AS `phones`',
        '  FROM `crm`.`ContactPhones` AS `p`',
        '  GROUP BY `p`.`contact_id`',
        ')',
        'SELECT',
        '  `a`.`first_name`,',
        '  `phone_counts`.`phones`',
        'FROM `active` AS `a`',
        '  LEFT JOIN `phone_counts` ON `a`.`contact_id` = `phone_counts`.`contact_id`',
        // COUNT(*) is numeric, so the value is bound as a number.
        'WHERE `phone_counts`.`phones` >= ?',
        'LIMIT 100',
      ].join('\n'),
    );
    expect(params).toEqual(['ACTIVE', 2]);
  });

  it('validates WITH names, columns and server support', () => {
    const cte = (name: string, query = core('ContactDetails', 'c', ['contact_id'])) =>
      ({ with: [{ name, query }], from: { table: name, alias: 'x' } }) as Partial<QuerySpec>;
    expect(() =>
      compile({ ...cte('recent'), select: [{ kind: 'column', column: col('x', 'first_name') }] }),
    ).toThrow('Column "first_name" does not exist in recent');
    expect(() => compile(cte('contactdetails'))).toThrow(
      /A table named "contactdetails" already exists/,
    );
    expect(() =>
      compile(
        cte(
          'n',
          core('ContactDetails', 'c', [], {
            select: [
              { kind: 'aggregate', aggregate: { fn: 'COUNT', column: null, distinct: false } },
            ],
          }),
        ),
      ),
    ).toThrow(/Name every aggregate in the WITH query "n"/);
    expect(() =>
      compile(
        cte(
          'dupes',
          core('ContactDetails', 'c', [], {
            joins: [{ type: 'cross', table: 'ContactPhones', alias: 'p', on: [] }],
          }),
        ),
      ),
    ).toThrow(/two columns named "contact_id"/);
    expect(() => compileQuery(spec(cte('recent')), schema, { serverVersion: '5.7.40' })).toThrow(
      /WITH queries \(CTEs\) need MySQL 8.0 or later/,
    );
    expect(
      querySpecSchema.safeParse({
        ...spec(),
        with: [{ name: 'bad name', query: core('ContactDetails', 'c', []) }],
      }).success,
    ).toBe(false);
  });
});
