import { describe, expect, it } from 'vitest';
import {
  pgManageOperationSchema,
  type PgManageOperation,
  type PgSchemaObjects,
  type PgTableInfo,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import {
  dollarQuote,
  maskPgSql,
  pgIdent,
  pgLiteral,
  planPgChange,
  validatePgExpression,
  validatePgSelect,
  type PgPlanContext,
} from './pg-ddl.js';

const column = (
  name: string,
  type: string,
  extra: Partial<PgTableInfo['columns'][number]> = {},
): PgTableInfo['columns'][number] => ({
  name,
  position: 1,
  type,
  nullable: true,
  default: null,
  identity: null,
  generated: false,
  comment: '',
  ...extra,
});

const table = (name: string, extra: Partial<PgTableInfo> = {}): PgTableInfo => ({
  name,
  kind: 'table',
  owner: 'stark',
  comment: '',
  rowEstimate: 10,
  totalBytes: 8192,
  columns: [],
  constraints: [],
  indexes: [],
  triggers: [],
  referencedBy: [],
  ...extra,
});

const objects: PgSchemaObjects = {
  schema: 'shop',
  system: false,
  owner: 'stark',
  tables: [
    table('customers', {
      columns: [
        column('id', 'integer', { nullable: false, identity: 'ALWAYS' }),
        column('email', 'text'),
        column('status', 'status'),
      ],
      constraints: [
        {
          name: 'customers_pkey',
          kind: 'primary',
          columns: ['id'],
          definition: 'PRIMARY KEY (id)',
          referencedSchema: null,
          referencedTable: null,
          referencedColumns: [],
          onDelete: null,
          onUpdate: null,
          deferrable: false,
          deferred: false,
        },
      ],
      indexes: [
        {
          name: 'customers_pkey',
          unique: true,
          primary: true,
          constraint: 'customers_pkey',
          method: 'btree',
          columns: ['id'],
          partial: false,
          valid: true,
          definition: 'CREATE UNIQUE INDEX customers_pkey ON shop.customers USING btree (id)',
          bytes: 8192,
        },
      ],
      referencedBy: ['shop.orders'],
    }),
    table('orders', {
      columns: [
        column('id', 'bigint', {
          nullable: false,
          default: "nextval('shop.orders_id_seq'::regclass)",
        }),
        column('customer_id', 'integer'),
        column('total', 'numeric(10,2)', { nullable: false }),
        column('meta', 'jsonb'),
        column('placed_at', 'timestamp with time zone', { default: 'now()' }),
        column('total_cents', 'bigint', { generated: true }),
      ],
      triggers: [
        {
          name: 'orders_touch',
          timing: 'BEFORE',
          events: ['UPDATE'],
          forEach: 'ROW',
          function: 'touch',
          enabled: true,
          definition: '',
        },
      ],
    }),
  ],
  views: [
    {
      name: 'big_orders',
      materialized: true,
      definition: 'SELECT …',
      comment: '',
      populated: true,
      hasUniqueIndex: false,
      columns: [{ name: 'id', type: 'bigint' }],
      indexes: [],
    },
  ],
  functions: [
    {
      name: 'touch',
      kind: 'function',
      identityArguments: '',
      arguments: '',
      returns: 'trigger',
      language: 'plpgsql',
      volatility: 'VOLATILE',
      security: 'INVOKER',
      owner: 'stark',
    },
    {
      name: 'add',
      kind: 'function',
      identityArguments: 'a integer, b integer',
      arguments: 'a integer, b integer',
      returns: 'integer',
      language: 'sql',
      volatility: 'IMMUTABLE',
      security: 'INVOKER',
      owner: 'stark',
    },
  ],
  sequences: [
    {
      name: 'orders_id_seq',
      dataType: 'bigint',
      start: '1',
      increment: '1',
      minValue: '1',
      maxValue: '9223372036854775807',
      cache: '1',
      cycle: false,
      ownedBy: 'orders.id',
      identity: false,
    },
  ],
  enums: [{ name: 'status', values: ['new', 'active'] }],
  domains: [],
};

const ctx: PgPlanContext = {
  database: 'stark_demo',
  currentUser: 'stark',
  serverVersion: 170002,
  schemas: [
    {
      name: 'shop',
      owner: 'stark',
      system: false,
      tables: 2,
      views: 0,
      materializedViews: 1,
      functions: 2,
      sequences: 1,
      types: 1,
      totalBytes: 1000,
    },
    {
      name: 'empty',
      owner: 'stark',
      system: false,
      tables: 0,
      views: 0,
      materializedViews: 0,
      functions: 0,
      sequences: 0,
      types: 0,
      totalBytes: null,
    },
    {
      name: 'pg_catalog',
      owner: 'postgres',
      system: true,
      tables: 60,
      views: 0,
      materializedViews: 0,
      functions: 3000,
      sequences: 0,
      types: 0,
      totalBytes: null,
    },
  ],
  roles: ['stark', 'reporter'],
  objects,
};

const planOf = (op: PgManageOperation, c: PgPlanContext = ctx) =>
  planPgChange(pgManageOperationSchema.parse(op), c);

const refusal = (op: PgManageOperation, c: PgPlanContext = ctx): AppError => {
  try {
    planOf(op, c);
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('Expected the plan to be refused');
};

describe('quoting', () => {
  it('doubles quotes in identifiers and literals', () => {
    expect(pgIdent('we"ird')).toBe('"we""ird"');
    expect(pgLiteral("it's")).toBe("'it''s'");
    expect(() => pgLiteral('a\0b')).toThrow(/NUL/);
  });

  it('refuses names over 63 bytes, counting UTF-8 bytes', () => {
    const ok = pgManageOperationSchema.safeParse({ action: 'createSchema', name: 'a'.repeat(63) });
    expect(ok.success).toBe(true);
    const long = pgManageOperationSchema.safeParse({
      action: 'createSchema',
      name: 'a'.repeat(64),
    });
    expect(long.success).toBe(false);
    // 32 two-byte characters are 64 bytes.
    const wide = pgManageOperationSchema.safeParse({
      action: 'createSchema',
      name: 'é'.repeat(32),
    });
    expect(wide.success).toBe(false);
  });
});

describe('dollarQuote', () => {
  it('uses $body$ when the body does not contain it', () => {
    expect(dollarQuote('BEGIN RETURN 1; END')).toBe('$body$BEGIN RETURN 1; END$body$');
  });

  it('picks another tag when the body contains $body$', () => {
    expect(dollarQuote('x := $body$y$body$;')).toBe('$body_1$x := $body$y$body$;$body_1$');
  });

  it('picks another tag when the body ends in a prefix of the closing tag', () => {
    const quoted = dollarQuote('SELECT 1 AS $body');
    expect(quoted.startsWith('$body_1$')).toBe(true);
    expect(quoted.indexOf('$body_1$', 1)).toBe(quoted.length - '$body_1$'.length);
  });
});

describe('maskPgSql and validatePgSelect', () => {
  it('reads PostgreSQL strings, not MySQL ones', () => {
    // A backslash is an ordinary character in a standard string: this is two statements.
    expect(maskPgSql("SELECT '\\'; DROP TABLE x; --'").multiple).toBe(true);
    expect(() => validatePgSelect("SELECT '\\'; DROP TABLE x; --'")).toThrow(/exactly one/);
    // In an E'' string it escapes the quote: one statement.
    expect(maskPgSql("SELECT E'\\'; DROP TABLE x; --'").multiple).toBe(false);
  });

  it('treats # as an operator and skips dollar quotes and nested comments', () => {
    expect(validatePgSelect('SELECT 5 # 3')).toBe('SELECT 5 # 3');
    expect(maskPgSql('SELECT $$a;b$$, /* x /* y */ ; */ 1').multiple).toBe(false);
    expect(maskPgSql("SELECT 'a").error).toMatch(/not closed/);
  });

  it('accepts read-only queries and refuses writes', () => {
    expect(validatePgSelect('SELECT * FROM shop.orders;')).toBe('SELECT * FROM shop.orders');
    expect(validatePgSelect('WITH t AS (SELECT 1) SELECT * FROM t')).toMatch(/^WITH/);
    expect(validatePgSelect('VALUES (1), (2)')).toMatch(/^VALUES/);
    expect(() => validatePgSelect('DELETE FROM shop.orders')).toThrow(/not DELETE/);
    expect(() => validatePgSelect('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d')).toThrow(
      /DELETE is not allowed/,
    );
    expect(() => validatePgSelect('SELECT * INTO copy FROM t')).toThrow(/INTO/);
    expect(validatePgSelect('SELECT "into" FROM t')).toBe('SELECT "into" FROM t');
  });
});

describe('validatePgExpression', () => {
  it('accepts expressions with strings, names and parentheses', () => {
    expect(validatePgExpression("(price > 0) AND status <> 'it''s'", 'x')).toBe(
      "(price > 0) AND status <> 'it''s'",
    );
    expect(validatePgExpression('"Weird)Name" > 0', 'x')).toBe('"Weird)Name" > 0');
  });

  it('refuses anything that could leave the surrounding parentheses', () => {
    expect(() => validatePgExpression('a > 0), DROP COLUMN b, ADD CHECK (true', 'x')).toThrow(
      /\) without/,
    );
    expect(() => validatePgExpression('a > 0; DROP TABLE t', 'x')).toThrow(/semicolon/);
    expect(() => validatePgExpression('a > 0 --', 'x')).toThrow(/comment/);
    expect(() => validatePgExpression('a > 0 /* x */', 'x')).toThrow(/comment/);
    expect(() => validatePgExpression("a = E'\\''", 'x')).toThrow(/plain/);
    expect(() => validatePgExpression('a = $$x$$', 'x')).toThrow(/\$/);
    expect(() => validatePgExpression('(a > 0', 'x')).toThrow(/\( without/);
    expect(() => validatePgExpression("a = 'open", 'x')).toThrow(/not closed/);
  });
});

describe('schemas', () => {
  it('creates a schema owned by a role', () => {
    const plan = planOf({ action: 'createSchema', name: 'stark_new', owner: 'reporter' });
    expect(plan.statements).toEqual(['CREATE SCHEMA "stark_new" AUTHORIZATION "reporter"']);
    expect(plan.risk).toBe('safe');
    expect(refusal({ action: 'createSchema', name: 'x', owner: 'nobody' }).code).toBe('NOT_FOUND');
    expect(refusal({ action: 'createSchema', name: 'pg_mine' }).message).toMatch(/reserved/);
    expect(refusal({ action: 'createSchema', name: 'shop' }).code).toBe('CONFLICT');
  });

  it('protects system schemas', () => {
    expect(refusal({ action: 'dropSchema', name: 'pg_catalog', cascade: true }).code).toBe(
      'FORBIDDEN',
    );
    expect(refusal({ action: 'renameSchema', name: 'pg_catalog', newName: 'x' }).code).toBe(
      'FORBIDDEN',
    );
    expect(
      refusal({ action: 'pgTruncateTable', database: 'information_schema', table: 'tables' }).code,
    ).toBe('FORBIDDEN');
  });

  it('drops with RESTRICT only when empty, CASCADE with typed confirmation', () => {
    expect(refusal({ action: 'dropSchema', name: 'shop' }).message).toMatch(/not empty/);
    const plan = planOf({ action: 'dropSchema', name: 'shop', cascade: true });
    expect(plan.statements).toEqual(['DROP SCHEMA "shop" CASCADE']);
    expect(plan.risk).toBe('destructive');
    expect(plan.typedConfirmation).toBe('shop');
    expect(plan.consequences[0]).toMatch(/2 tables, 1 materialized view, 2 functions/);
    expect(planOf({ action: 'dropSchema', name: 'empty' }).statements).toEqual([
      'DROP SCHEMA "empty" RESTRICT',
    ]);
  });
});

describe('tables', () => {
  it('creates a table with identity, defaults, arrays, enums and comments', () => {
    const plan = planOf({
      action: 'pgCreateTable',
      database: 'shop',
      table: 'Items',
      columns: [
        {
          name: 'id',
          type: { name: 'bigint' },
          nullable: false,
          identity: 'BY DEFAULT',
        },
        { name: 'sku', type: { name: 'varchar', length: 40 }, nullable: false, comment: "it's" },
        {
          name: 'price',
          type: { name: 'numeric', length: 10, scale: 2 },
          default: { kind: 'value', value: '0' },
        },
        { name: 'tags', type: { name: 'text', array: true } },
        {
          name: 'state',
          type: { name: 'status', custom: true },
          default: { kind: 'value', value: 'new' },
        },
        {
          name: 'ref',
          type: { name: 'uuid' },
          default: { kind: 'expression', expression: 'gen_random_uuid()' },
        },
        {
          name: 'seen',
          type: { name: 'timestamptz', length: 3 },
          default: { kind: 'expression', expression: 'now()' },
        },
      ],
      primaryKey: ['id'],
      comment: 'Stock items',
    });
    expect(plan.statements[0]).toBe(
      [
        'CREATE TABLE "shop"."Items" (',
        '  "id" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,',
        '  "sku" varchar(40) NOT NULL,',
        `  "price" numeric(10,2) DEFAULT '0',`,
        '  "tags" text[],',
        `  "state" "shop"."status" DEFAULT 'new',`,
        '  "ref" uuid DEFAULT gen_random_uuid(),',
        '  "seen" timestamptz(3) DEFAULT now(),',
        '  PRIMARY KEY ("id")',
        ')',
      ].join('\n'),
    );
    expect(plan.statements.slice(1)).toEqual([
      `COMMENT ON TABLE "shop"."Items" IS 'Stock items'`,
      `COMMENT ON COLUMN "shop"."Items"."sku" IS 'it''s'`,
    ]);
    expect(plan.transactional).toBe(true);
  });

  it('refuses invalid column definitions', () => {
    const create = (col: object) =>
      refusal({ action: 'pgCreateTable', database: 'shop', table: 't', columns: [col as never] });
    expect(create({ name: 'a', type: { name: 'text' }, identity: 'ALWAYS' }).message).toMatch(
      /smallint, integer or bigint/,
    );
    expect(
      create({ name: 'a', type: { name: 'serial' }, default: { kind: 'value', value: '1' } })
        .message,
    ).toMatch(/own sequence/);
    expect(
      create({
        name: 'a',
        type: { name: 'integer' },
        default: { kind: 'expression', expression: 'now()' },
      }).message,
    ).toMatch(/does not fit/);
    expect(create({ name: 'a', type: { name: 'mood', custom: true } }).code).toBe('NOT_FOUND');
    expect(create({ name: 'a', type: { name: 'varchar', length: 0 } }).message).toMatch(/between/);
    expect(
      refusal({
        action: 'pgCreateTable',
        database: 'shop',
        table: 'orders',
        columns: [{ name: 'a', type: { name: 'text' } }],
      }).code,
    ).toBe('CONFLICT');
  });

  it('truncates with options and refuses without CASCADE when referenced', () => {
    expect(
      refusal({ action: 'pgTruncateTable', database: 'shop', table: 'customers' }).message,
    ).toMatch(/shop\.orders has a foreign key/);
    const plan = planOf({
      action: 'pgTruncateTable',
      database: 'shop',
      table: 'customers',
      restartIdentity: true,
      cascade: true,
    });
    expect(plan.statements).toEqual(['TRUNCATE TABLE "shop"."customers" RESTART IDENTITY CASCADE']);
    expect(plan.typedConfirmation).toBe('customers');
    expect(plan.risk).toBe('destructive');
  });

  it('copies a table with data, skipping generated columns and moving identity sequences', () => {
    const plan = planOf({
      action: 'pgCopyTable',
      database: 'shop',
      table: 'customers',
      newName: 'customers_copy',
      withData: true,
    });
    expect(plan.statements).toEqual([
      'CREATE TABLE "shop"."customers_copy" (LIKE "shop"."customers" INCLUDING ALL)',
      'INSERT INTO "shop"."customers_copy" ("id", "email", "status") OVERRIDING SYSTEM VALUE\nSELECT "id", "email", "status" FROM "shop"."customers"',
      `SELECT setval(pg_get_serial_sequence('"shop"."customers_copy"', 'id'), COALESCE(max("id"), 0) + 1, false) FROM "shop"."customers_copy"`,
    ]);
    const orders = planOf({
      action: 'pgCopyTable',
      database: 'shop',
      table: 'orders',
      newName: 'o2',
      withData: true,
    });
    expect(orders.statements[1]).not.toContain('total_cents');
    expect(orders.consequences.join(' ')).toMatch(/same sequence/);
  });

  it('drops tables with typed confirmation and CASCADE', () => {
    const plan = planOf({
      action: 'pgDropTable',
      database: 'shop',
      table: 'customers',
      cascade: true,
    });
    expect(plan.statements).toEqual(['DROP TABLE "shop"."customers" CASCADE']);
    expect(plan.typedConfirmation).toBe('customers');
    expect(
      refusal({ action: 'pgDropTable', database: 'shop', table: 'big_orders' }).message,
    ).toMatch(/materialized view, not a table/);
    expect(refusal({ action: 'pgDropTable', database: 'shop', table: 'Customers' }).code).toBe(
      'NOT_FOUND',
    );
  });
});

describe('columns', () => {
  it('changes a type with USING and explains the rewrite', () => {
    const plan = planOf({
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'orders',
      column: 'total',
      type: { name: 'numeric', length: 12, scale: 2 },
    });
    expect(plan.statements).toEqual([
      'ALTER TABLE "shop"."orders" ALTER COLUMN "total" TYPE numeric(12,2) USING "total"::numeric(12,2)',
    ]);
    expect(plan.risk).toBe('caution');
    expect(plan.consequences.join(' ')).toMatch(/cannot be converted, the whole change fails/);
  });

  it('runs several parts in order, renaming last, in one transaction', () => {
    const plan = planOf({
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'orders',
      column: 'placed_at',
      newName: 'placed',
      type: { name: 'timestamp' },
      nullable: false,
      default: { kind: 'expression', expression: 'LOCALTIMESTAMP' },
      comment: 'When',
    });
    const t = 'ALTER TABLE "shop"."orders"';
    expect(plan.statements).toEqual([
      `${t} ALTER COLUMN "placed_at" DROP DEFAULT`,
      `${t} ALTER COLUMN "placed_at" TYPE timestamp USING "placed_at"::timestamp`,
      `${t} ALTER COLUMN "placed_at" SET NOT NULL`,
      `${t} ALTER COLUMN "placed_at" SET DEFAULT LOCALTIMESTAMP`,
      `COMMENT ON COLUMN "shop"."orders"."placed_at" IS 'When'`,
      `${t} RENAME COLUMN "placed_at" TO "placed"`,
    ]);
    expect(plan.consequences.join(' ')).toMatch(/one transaction/);
  });

  it('adds an identity and moves its sequence past existing values', () => {
    const plan = planOf({
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'orders',
      column: 'customer_id',
      identity: 'BY DEFAULT',
    });
    expect(plan.statements).toEqual([
      'ALTER TABLE "shop"."orders" ALTER COLUMN "customer_id" SET NOT NULL',
      'ALTER TABLE "shop"."orders" ALTER COLUMN "customer_id" ADD GENERATED BY DEFAULT AS IDENTITY',
      `SELECT setval(pg_get_serial_sequence('"shop"."orders"', 'customer_id'), COALESCE(max("customer_id"), 0) + 1, false) FROM "shop"."orders"`,
    ]);
    // A serial column must lose its default in the same change.
    expect(
      refusal({
        action: 'pgAlterColumn',
        database: 'shop',
        table: 'orders',
        column: 'id',
        identity: 'ALWAYS',
      }).message,
    ).toMatch(/has a default/);
    const converted = planOf({
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'orders',
      column: 'id',
      identity: 'ALWAYS',
      default: { kind: 'none' },
    });
    expect(converted.statements[0]).toBe(
      'ALTER TABLE "shop"."orders" ALTER COLUMN "id" DROP DEFAULT',
    );
  });

  it('changes and drops identities, and refuses defaults on them', () => {
    const base = {
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'customers',
      column: 'id',
    } as const;
    expect(planOf({ ...base, identity: 'BY DEFAULT' }).statements).toEqual([
      'ALTER TABLE "shop"."customers" ALTER COLUMN "id" SET GENERATED BY DEFAULT',
    ]);
    expect(planOf({ ...base, identity: null }).statements).toEqual([
      'ALTER TABLE "shop"."customers" ALTER COLUMN "id" DROP IDENTITY',
    ]);
    expect(refusal({ ...base, default: { kind: 'value', value: '1' } }).message).toMatch(
      /Identity/,
    );
    expect(refusal({ ...base, nullable: true }).message).toMatch(/primary key/);
    expect(refusal({ ...base, type: { name: 'serial' } }).message).toMatch(
      /only creates new columns/,
    );
    expect(refusal({ ...base }).message).toMatch(/Nothing to change/);
  });

  it('sets a sequence default with a qualified regclass literal', () => {
    const plan = planOf({
      action: 'pgAlterColumn',
      database: 'shop',
      table: 'orders',
      column: 'customer_id',
      default: { kind: 'sequence', sequence: 'orders_id_seq' },
    });
    expect(plan.statements).toEqual([
      `ALTER TABLE "shop"."orders" ALTER COLUMN "customer_id" SET DEFAULT nextval('"shop"."orders_id_seq"'::regclass)`,
    ]);
  });

  it('drops a column as a destructive change', () => {
    const plan = planOf({
      action: 'pgDropColumn',
      database: 'shop',
      table: 'orders',
      column: 'meta',
      cascade: true,
    });
    expect(plan.statements).toEqual(['ALTER TABLE "shop"."orders" DROP COLUMN "meta" CASCADE']);
    expect(plan.risk).toBe('destructive');
  });
});

describe('constraints', () => {
  it('replaces the primary key using the catalog name', () => {
    const plan = planOf({
      action: 'pgSetPrimaryKey',
      database: 'shop',
      table: 'customers',
      columns: ['id', 'email'],
    });
    expect(plan.statements).toEqual([
      'ALTER TABLE "shop"."customers" DROP CONSTRAINT "customers_pkey"',
      'ALTER TABLE "shop"."customers" ADD PRIMARY KEY ("id", "email")',
    ]);
    expect(plan.risk).toBe('destructive');
    expect(plan.consequences.join(' ')).toMatch(/shop\.orders has a foreign key/);
  });

  it('adds unique and check constraints', () => {
    expect(
      planOf({
        action: 'pgAddUnique',
        database: 'shop',
        table: 'customers',
        name: 'email_uq',
        columns: ['email'],
      }).statements,
    ).toEqual(['ALTER TABLE "shop"."customers" ADD CONSTRAINT "email_uq" UNIQUE ("email")']);
    expect(
      planOf({ action: 'pgAddCheck', database: 'shop', table: 'orders', expression: 'total >= 0' })
        .statements,
    ).toEqual(['ALTER TABLE "shop"."orders" ADD CHECK (total >= 0)']);
    expect(
      refusal({
        action: 'pgAddCheck',
        database: 'shop',
        table: 'orders',
        expression: 'true), DROP COLUMN meta, ADD CHECK (true',
      }).code,
    ).toBe('VALIDATION_FAILED');
    expect(
      refusal({
        action: 'pgAddUnique',
        database: 'shop',
        table: 'customers',
        name: 'customers_pkey',
        columns: ['email'],
      }).code,
    ).toBe('CONFLICT');
  });

  it('adds foreign keys with actions and DEFERRABLE, checking the referenced key', () => {
    const plan = planOf({
      action: 'pgAddForeignKey',
      database: 'shop',
      table: 'orders',
      name: 'orders_customer_fk',
      columns: ['customer_id'],
      referencedTable: 'customers',
      referencedColumns: ['id'],
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
      deferrable: 'deferred',
    });
    expect(plan.statements).toEqual([
      'ALTER TABLE "shop"."orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("customer_id") REFERENCES "shop"."customers" ("id") ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED',
    ]);
    expect(
      refusal({
        action: 'pgAddForeignKey',
        database: 'shop',
        table: 'orders',
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['email'],
      }).message,
    ).toMatch(/not its primary key or a unique constraint/);
    expect(
      refusal({
        action: 'pgAddForeignKey',
        database: 'shop',
        table: 'orders',
        columns: ['total'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onDelete: 'SET NULL',
      }).message,
    ).toMatch(/nullable/);
  });
});

describe('indexes', () => {
  it('writes ordering, NULLS, methods, partial conditions and CONCURRENTLY', () => {
    const plan = planOf({
      action: 'pgCreateIndex',
      database: 'shop',
      table: 'orders',
      name: 'orders_recent',
      columns: [{ column: 'placed_at', order: 'DESC', nulls: 'LAST' }, { column: 'id' }],
      where: 'total > 100',
      concurrently: true,
    });
    expect(plan.statements).toEqual([
      'CREATE INDEX CONCURRENTLY "orders_recent" ON "shop"."orders" USING btree ("placed_at" DESC NULLS LAST, "id") WHERE (total > 100)',
    ]);
    expect(plan.transactional).toBe(false);
    expect(plan.consequences[0]).toMatch(/INVALID index/);
    const gin = planOf({
      action: 'pgCreateIndex',
      database: 'shop',
      table: 'orders',
      method: 'gin',
      columns: [{ column: 'meta' }],
    });
    expect(gin.statements).toEqual(['CREATE INDEX ON "shop"."orders" USING gin ("meta")']);
    expect(gin.transactional).toBe(true);
  });

  it('refuses options a method does not have', () => {
    const base = { action: 'pgCreateIndex', database: 'shop', table: 'orders' } as const;
    expect(
      refusal({ ...base, method: 'gin', unique: true, columns: [{ column: 'meta' }] }).message,
    ).toMatch(/Only btree/);
    expect(
      refusal({ ...base, method: 'hash', columns: [{ column: 'id', order: 'DESC' }] }).message,
    ).toMatch(/order/);
    expect(
      refusal({ ...base, method: 'hash', columns: [{ column: 'id' }, { column: 'total' }] })
        .message,
    ).toMatch(/one column/);
    expect(
      refusal({ ...base, columns: [{ column: 'id' }], where: 'true) WITH (fillfactor=10' }).code,
    ).toBe('VALIDATION_FAILED');
  });

  it('refuses dropping an index that backs a constraint', () => {
    expect(
      refusal({ action: 'pgDropIndex', database: 'shop', name: 'customers_pkey' }).message,
    ).toMatch(/drop the constraint/);
  });
});

describe('views, functions, triggers', () => {
  it('creates views and materialized views from a validated SELECT', () => {
    expect(
      planOf({ action: 'pgCreateView', database: 'shop', name: 'v', select: 'SELECT 1;' })
        .statements,
    ).toEqual(['CREATE VIEW "shop"."v" AS\nSELECT 1']);
    expect(
      planOf({
        action: 'pgCreateMaterializedView',
        database: 'shop',
        name: 'm',
        select: 'SELECT 1',
        withData: false,
      }).statements,
    ).toEqual(['CREATE MATERIALIZED VIEW "shop"."m" AS\nSELECT 1\nWITH NO DATA']);
    expect(
      refusal({
        action: 'pgRefreshMaterializedView',
        database: 'shop',
        name: 'big_orders',
        concurrently: true,
      }).message,
    ).toMatch(/unique index/);
    expect(
      planOf({ action: 'pgDropView', database: 'shop', name: 'big_orders' }).statements,
    ).toEqual(['DROP MATERIALIZED VIEW "shop"."big_orders"']);
  });

  it('creates a function with a safe dollar quote and drops one overload by signature', () => {
    const plan = planOf({
      action: 'pgCreateFunction',
      database: 'shop',
      name: 'double_it',
      parameters: [
        { name: 'n', type: 'integer' },
        { name: 'r', mode: 'OUT', type: 'integer' },
      ],
      language: 'plpgsql',
      volatility: 'IMMUTABLE',
      security: 'DEFINER',
      body: 'BEGIN r := n * 2; END',
    });
    expect(plan.statements).toEqual([
      'CREATE FUNCTION "shop"."double_it"("n" integer, OUT "r" integer)\nLANGUAGE plpgsql\nIMMUTABLE\nSECURITY DEFINER\nAS $body$BEGIN r := n * 2; END$body$',
    ]);
    expect(plan.risk).toBe('caution');
    expect(
      planOf({
        action: 'pgDropFunction',
        database: 'shop',
        name: 'add',
        arguments: 'a integer, b integer',
      }).statements,
    ).toEqual(['DROP FUNCTION "shop"."add"(a integer, b integer)']);
    expect(
      refusal({ action: 'pgDropFunction', database: 'shop', name: 'add', arguments: 'integer' })
        .message,
    ).toMatch(/no overload/);
  });

  it('refuses signature types that would add clauses', () => {
    const parsed = pgManageOperationSchema.safeParse({
      action: 'pgCreateFunction',
      database: 'shop',
      name: 'f',
      returns: 'integer SECURITY DEFINER',
      body: 'SELECT 1',
    });
    expect(parsed.success).toBe(false);
    const ok = pgManageOperationSchema.safeParse({
      action: 'pgCreateFunction',
      database: 'shop',
      name: 'f',
      returns: 'timestamp(3) with time zone',
      body: 'SELECT now()',
    });
    expect(ok.success).toBe(true);
  });

  it('creates triggers with a trigger function and a validated WHEN', () => {
    const plan = planOf({
      action: 'pgCreateTrigger',
      database: 'shop',
      name: 'orders_audit',
      table: 'orders',
      timing: 'AFTER',
      events: ['INSERT', 'UPDATE'],
      when: 'NEW.total > 0',
      function: 'touch',
    });
    expect(plan.statements).toEqual([
      'CREATE TRIGGER "orders_audit"\nAFTER INSERT OR UPDATE ON "shop"."orders"\nFOR EACH ROW\nWHEN (NEW.total > 0)\nEXECUTE FUNCTION "shop"."touch"()',
    ]);
    const base = {
      action: 'pgCreateTrigger',
      database: 'shop',
      name: 't',
      table: 'orders',
      events: ['INSERT'] as ('INSERT' | 'TRUNCATE')[],
    } as const;
    expect(refusal({ ...base, timing: 'BEFORE', function: 'add' }).message).toMatch(
      /returning trigger/,
    );
    expect(refusal({ ...base, timing: 'INSTEAD OF', function: 'touch' }).message).toMatch(/views/);
    expect(
      refusal({ ...base, timing: 'BEFORE', events: ['TRUNCATE'], function: 'touch' }).message,
    ).toMatch(/STATEMENT/);
    expect(
      refusal({ ...base, name: 'orders_touch', timing: 'BEFORE', function: 'touch' }).code,
    ).toBe('CONFLICT');
  });
});

describe('sequences and enums', () => {
  it('creates and alters sequences with bigint bounds', () => {
    expect(
      planOf({
        action: 'pgCreateSequence',
        database: 'shop',
        name: 'tickets',
        increment: '5',
        start: '100',
        minValue: '100',
        maxValue: '9223372036854775807',
        cycle: true,
      }).statements,
    ).toEqual([
      'CREATE SEQUENCE "shop"."tickets" INCREMENT BY 5 MINVALUE 100 MAXVALUE 9223372036854775807 START WITH 100 CACHE 1 CYCLE',
    ]);
    expect(
      refusal({
        action: 'pgCreateSequence',
        database: 'shop',
        name: 's',
        maxValue: '9223372036854775808',
      }).message,
    ).toMatch(/bigint range/);
    expect(
      refusal({ action: 'pgCreateSequence', database: 'shop', name: 's', increment: '0' }).message,
    ).toMatch(/cannot be 0/);
    const alter = planOf({
      action: 'pgAlterSequence',
      database: 'shop',
      name: 'orders_id_seq',
      increment: '2',
      maxValue: null,
      restartWith: '1000',
    });
    expect(alter.statements).toEqual([
      'ALTER SEQUENCE "shop"."orders_id_seq" INCREMENT BY 2 NO MAXVALUE RESTART WITH 1000',
    ]);
    expect(alter.risk).toBe('caution');
  });

  it('creates enums, adds and renames values, and drops with CASCADE consequences', () => {
    expect(
      planOf({ action: 'pgCreateEnum', database: 'shop', name: 'mood', values: ['sad', "it's ok"] })
        .statements,
    ).toEqual([`CREATE TYPE "shop"."mood" AS ENUM ('sad', 'it''s ok')`]);
    expect(
      refusal({ action: 'pgCreateEnum', database: 'shop', name: 'orders', values: ['a'] }).code,
    ).toBe('CONFLICT');
    expect(
      planOf({
        action: 'pgAddEnumValue',
        database: 'shop',
        name: 'status',
        value: 'gone',
        after: 'active',
      }).statements,
    ).toEqual([`ALTER TYPE "shop"."status" ADD VALUE 'gone' AFTER 'active'`]);
    expect(
      planOf({
        action: 'pgRenameEnumValue',
        database: 'shop',
        name: 'status',
        value: 'new',
        newValue: 'fresh',
      }).statements,
    ).toEqual([`ALTER TYPE "shop"."status" RENAME VALUE 'new' TO 'fresh'`]);
    const drop = planOf({ action: 'pgDropEnum', database: 'shop', name: 'status', cascade: true });
    expect(drop.risk).toBe('destructive');
    expect(drop.consequences[0]).toMatch(/customers\.status/);
    expect(drop.typedConfirmation).toBe('status');
  });
});
