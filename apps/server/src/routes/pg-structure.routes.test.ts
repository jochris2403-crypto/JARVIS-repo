import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyManageOperation, PgTableInfo } from '@jarvis/shared';
import { pgHarness } from '../test/pg-harness.js';
import { testPostgres } from '../test/test-app.js';

const pg = testPostgres();

/*
 * Table structure changes on the dev PostgreSQL, through the pg… manage actions,
 * inside a scratch schema `stark_test_*` dropped afterwards.
 */
describe.skipIf(!pg)('PostgreSQL table structure (live)', () => {
  const h = pgHarness('structure');
  const s = () => h.schema;
  const tableInfo = async (name: string): Promise<PgTableInfo> => {
    const table = (await h.objects()).tables.find((t) => t.name === name);
    expect(table, `table ${name}`).toBeDefined();
    return table!;
  };
  const col = async (table: string, name: string) =>
    (await tableInfo(table)).columns.find((c) => c.name === name);

  beforeAll(async () => {
    await h.setup();
    await h.run({ action: 'pgCreateEnum', database: s(), name: 'state', values: ['new', 'done'] });
  }, 30_000);
  afterAll(() => h.teardown(), 30_000);

  it('creates a table with every common built-in type, arrays, an enum and comments', async () => {
    const types: [string, Record<string, unknown>][] = [
      ['a_smallint', { name: 'smallint' }],
      ['a_bigint', { name: 'bigint' }],
      ['a_serial', { name: 'serial' }],
      ['a_bigserial', { name: 'bigserial' }],
      ['a_numeric', { name: 'numeric', length: 10, scale: 2 }],
      ['a_real', { name: 'real' }],
      ['a_double', { name: 'double precision' }],
      ['a_bool', { name: 'boolean' }],
      ['a_text', { name: 'text' }],
      ['a_varchar', { name: 'varchar', length: 40 }],
      ['a_char', { name: 'char', length: 2 }],
      ['a_bytea', { name: 'bytea' }],
      ['a_date', { name: 'date' }],
      ['a_time', { name: 'time' }],
      ['a_timetz', { name: 'timetz' }],
      ['a_timestamp', { name: 'timestamp', length: 3 }],
      ['a_timestamptz', { name: 'timestamptz' }],
      ['a_interval', { name: 'interval' }],
      ['a_uuid', { name: 'uuid' }],
      ['a_json', { name: 'json' }],
      ['a_jsonb', { name: 'jsonb' }],
      ['a_inet', { name: 'inet' }],
      ['a_cidr', { name: 'cidr' }],
      ['a_macaddr', { name: 'macaddr' }],
      ['a_int_array', { name: 'integer', array: true }],
      ['a_text_array', { name: 'text', array: true }],
      ['a_state', { name: 'state', custom: true }],
    ];
    const { plan } = await h.run({
      action: 'pgCreateTable',
      database: s(),
      table: 'gadgets',
      columns: [
        {
          name: 'id',
          type: { name: 'integer' },
          nullable: false,
          identity: 'BY DEFAULT',
          comment: 'Key',
        },
        ...types.map(([name, type]) => ({ name, type: type as never })),
        {
          name: 'created',
          type: { name: 'timestamptz' },
          default: { kind: 'expression', expression: 'now()' },
        },
        { name: 'label', type: { name: 'text' }, default: { kind: 'value', value: "it's new" } },
      ],
      primaryKey: ['id'],
      comment: 'Test gadgets',
    });
    expect(plan.risk).toBe('safe');
    const table = await tableInfo('gadgets');
    expect(table.comment).toBe('Test gadgets');
    const byName = new Map(table.columns.map((c) => [c.name, c]));
    expect(byName.get('id')).toMatchObject({
      identity: 'BY DEFAULT',
      nullable: false,
      comment: 'Key',
    });
    expect(byName.get('a_numeric')?.type).toBe('numeric(10,2)');
    expect(byName.get('a_varchar')?.type).toBe('character varying(40)');
    expect(byName.get('a_timestamp')?.type).toBe('timestamp(3) without time zone');
    expect(byName.get('a_int_array')?.type).toBe('integer[]');
    expect(byName.get('a_serial')?.default).toMatch(/^nextval\(/);
    expect(byName.get('a_state')?.type).toMatch(/state$/);
    expect(byName.get('label')?.default).toBe("'it''s new'::text");
    expect(table.constraints.find((c) => c.kind === 'primary')?.columns).toEqual(['id']);
  });

  it('adds, renames, retypes and changes nullability, defaults, identity and comments of columns', async () => {
    const t = { database: s(), table: 'gadgets' };
    await h.run({
      action: 'pgAddColumn',
      ...t,
      column: { name: 'qty', type: { name: 'text' }, comment: 'How many' },
    });
    await h.sql(`INSERT INTO gadgets (qty) VALUES ('3'), ('14')`);

    // text → integer with USING.
    const retype = await h.run({
      action: 'pgAlterColumn',
      ...t,
      column: 'qty',
      type: { name: 'integer' },
    });
    expect(retype.plan.statements[0]).toContain('USING "qty"::integer');
    expect(retype.plan.risk).toBe('caution');
    expect((await col('gadgets', 'qty'))?.type).toBe('integer');

    await h.run({
      action: 'pgAlterColumn',
      ...t,
      column: 'qty',
      nullable: false,
      default: { kind: 'value', value: '1' },
    });
    expect(await col('gadgets', 'qty')).toMatchObject({ nullable: false, default: '1' });
    await h.run({
      action: 'pgAlterColumn',
      ...t,
      column: 'qty',
      nullable: true,
      default: { kind: 'none' },
    });
    expect(await col('gadgets', 'qty')).toMatchObject({ nullable: true, default: null });

    // Sequence default from a sequence of the schema.
    await h.run({
      action: 'pgCreateSequence',
      database: s(),
      name: 'gadget_codes',
      start: '1000',
      minValue: '1000',
    });
    await h.run({
      action: 'pgAddColumn',
      ...t,
      column: { name: 'code', type: { name: 'bigint' } },
    });
    await h.run({
      action: 'pgAlterColumn',
      ...t,
      column: 'code',
      default: { kind: 'sequence', sequence: 'gadget_codes' },
    });
    await h.sql(`INSERT INTO gadgets (qty) VALUES (5)`);
    expect((await h.sql(`SELECT code FROM gadgets WHERE qty = 5`)).rows).toEqual([['1000']]);

    // Identity: make qty an identity (it has values), then drop it again.
    await h.sql(`UPDATE gadgets SET qty = id WHERE qty IS NULL`);
    await h.run({ action: 'pgAlterColumn', ...t, column: 'qty', identity: 'ALWAYS' });
    expect((await col('gadgets', 'qty'))?.identity).toBe('ALWAYS');
    await h.sql(`INSERT INTO gadgets (a_text) VALUES ('identity')`);
    const [[max, next]] = (
      await h.sql(
        `SELECT (SELECT max(qty) FROM gadgets WHERE a_text IS DISTINCT FROM 'identity'), qty FROM gadgets WHERE a_text = 'identity'`,
      )
    ).rows as [[number, number]];
    expect(next).toBeGreaterThan(max);
    await h.run({ action: 'pgAlterColumn', ...t, column: 'qty', identity: null });
    expect((await col('gadgets', 'qty'))?.identity).toBeNull();

    // Rename and comment together.
    await h.run({
      action: 'pgAlterColumn',
      ...t,
      column: 'qty',
      newName: 'quantity',
      comment: 'Count',
    });
    expect(await col('gadgets', 'quantity')).toMatchObject({ comment: 'Count' });
  });

  it('rolls back every part of a column change when one statement fails', async () => {
    await h.sql(`UPDATE gadgets SET a_text = 'not a number'`);
    const op: AnyManageOperation = {
      action: 'pgAlterColumn',
      database: s(),
      table: 'gadgets',
      column: 'a_text',
      newName: 'renamed',
      comment: 'Should not stick',
      type: { name: 'integer' },
    };
    const plan = (await h.preview(op).expect(200)).body;
    expect(plan.statements.length).toBeGreaterThan(2);
    const res = await h.apply(op);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/nothing was applied/);
    const after = await tableInfo('gadgets');
    expect(after.columns.map((c) => c.name)).toContain('a_text');
    expect(after.columns.map((c) => c.name)).not.toContain('renamed');
    expect(after.columns.find((c) => c.name === 'a_text')).toMatchObject({
      type: 'text',
      comment: '',
    });
  });

  it('adds, replaces and drops primary keys, unique, check and foreign key constraints', async () => {
    const t = { database: s(), table: 'gadgets' };
    await h.run({
      action: 'pgCreateTable',
      database: s(),
      table: 'makers',
      columns: [
        { name: 'id', type: { name: 'integer' }, nullable: false },
        { name: 'name', type: { name: 'text' }, nullable: false },
      ],
    });
    await h.run({ action: 'pgSetPrimaryKey', database: s(), table: 'makers', columns: ['id'] });
    await h.run({
      action: 'pgAddUnique',
      database: s(),
      table: 'makers',
      name: 'makers_name_key',
      columns: ['name'],
    });
    await h.sql(`INSERT INTO makers VALUES (1, 'Stark'), (2, 'Hammer')`);
    await h.run({
      action: 'pgAddColumn',
      ...t,
      column: { name: 'maker_id', type: { name: 'integer' } },
    });
    await h.run({
      action: 'pgAddForeignKey',
      ...t,
      name: 'gadgets_maker_fk',
      columns: ['maker_id'],
      referencedTable: 'makers',
      referencedColumns: ['id'],
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
      deferrable: 'deferred',
    });
    await h.run({
      action: 'pgAddCheck',
      ...t,
      name: 'gadgets_numeric_pos',
      expression: 'a_numeric IS NULL OR a_numeric >= 0',
    });

    const gadgets = await tableInfo('gadgets');
    const fk = gadgets.constraints.find((c) => c.name === 'gadgets_maker_fk');
    expect(fk).toMatchObject({
      kind: 'foreign',
      referencedTable: 'makers',
      referencedColumns: ['id'],
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
      deferrable: true,
      deferred: true,
    });
    expect(gadgets.constraints.find((c) => c.name === 'gadgets_numeric_pos')?.definition).toMatch(
      /CHECK/,
    );
    expect((await tableInfo('makers')).referencedBy).toEqual([`${s()}.gadgets`]);

    // Existing rows are checked.
    await h.sql(`UPDATE gadgets SET a_numeric = 5`);
    const bad = await h.apply({
      action: 'pgAddCheck',
      ...t,
      expression: 'a_numeric < 0',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/violated|check/i);

    // ON DELETE SET NULL works.
    await h.sql(`UPDATE gadgets SET maker_id = 2`);
    await h.sql(`DELETE FROM makers WHERE id = 2`);
    expect((await h.sql(`SELECT DISTINCT maker_id FROM gadgets`)).rows).toEqual([[null]]);

    // Replacing the referenced primary key is refused while the foreign key uses it.
    const replace = await h.apply({
      action: 'pgSetPrimaryKey',
      database: s(),
      table: 'makers',
      columns: ['id', 'name'],
    });
    expect(replace.status).toBe(400);
    expect(replace.body.error.message).toMatch(/CASCADE|depend/);

    await h.run({ action: 'pgDropConstraint', ...t, name: 'gadgets_maker_fk' });
    await h.run({
      action: 'pgSetPrimaryKey',
      database: s(),
      table: 'makers',
      columns: ['id', 'name'],
    });
    expect(
      (await tableInfo('makers')).constraints.find((c) => c.kind === 'primary')?.columns,
    ).toEqual(['id', 'name']);
    await h.run({ action: 'pgDropConstraint', ...t, name: 'gadgets_numeric_pos' });
    const pk = (await tableInfo('makers')).constraints.find((c) => c.kind === 'primary')!;
    await h.run({ action: 'pgDropConstraint', database: s(), table: 'makers', name: pk.name });
    expect((await tableInfo('makers')).constraints.some((c) => c.kind === 'primary')).toBe(false);
  });

  it('creates btree, partial, GIN and concurrent indexes; renames and drops them', async () => {
    const t = { database: s(), table: 'gadgets' };
    await h.run({
      action: 'pgCreateIndex',
      ...t,
      name: 'gadgets_recent',
      columns: [{ column: 'created', order: 'DESC', nulls: 'LAST' }, { column: 'id' }],
      where: "a_bool IS NOT TRUE AND label <> 'x'",
    });
    await h.run({
      action: 'pgCreateIndex',
      ...t,
      name: 'gadgets_jsonb',
      method: 'gin',
      columns: [{ column: 'a_jsonb' }],
    });
    const concurrent = await h.run({
      action: 'pgCreateIndex',
      ...t,
      name: 'gadgets_uuid',
      unique: true,
      concurrently: true,
      columns: [{ column: 'a_uuid' }],
    });
    expect(concurrent.plan.statements[0]).toMatch(/^CREATE UNIQUE INDEX CONCURRENTLY/);
    await h.run({ action: 'pgCreateIndex', ...t, columns: [{ column: 'a_inet' }], method: 'hash' });

    let indexes = (await tableInfo('gadgets')).indexes;
    expect(indexes.find((i) => i.name === 'gadgets_recent')).toMatchObject({
      partial: true,
      method: 'btree',
    });
    expect(indexes.find((i) => i.name === 'gadgets_recent')?.definition).toMatch(
      /created DESC NULLS LAST/,
    );
    expect(indexes.find((i) => i.name === 'gadgets_jsonb')).toMatchObject({
      method: 'gin',
      columns: ['a_jsonb'],
    });
    expect(indexes.find((i) => i.name === 'gadgets_uuid')).toMatchObject({
      unique: true,
      valid: true,
    });
    expect(indexes.some((i) => i.method === 'hash' && i.columns[0] === 'a_inet')).toBe(true);
    await h.sql(`SELECT 1 FROM gadgets WHERE a_jsonb @> '{"a": 1}'`);

    await h.run({
      action: 'pgRenameIndex',
      database: s(),
      name: 'gadgets_jsonb',
      newName: 'gadgets_meta',
    });
    await h.run({ action: 'pgDropIndex', database: s(), name: 'gadgets_meta' });
    await h.run({ action: 'pgDropIndex', database: s(), name: 'gadgets_uuid', concurrently: true });
    indexes = (await tableInfo('gadgets')).indexes;
    expect(indexes.map((i) => i.name)).not.toContain('gadgets_meta');
    expect(indexes.map((i) => i.name)).not.toContain('gadgets_uuid');

    const pkIndex = indexes.find((i) => i.primary)!;
    const refused = await h.preview({ action: 'pgDropIndex', database: s(), name: pkIndex.name });
    expect(refused.status).toBe(422);
  });

  it('renames and comments a table, drops a column and drops tables', async () => {
    await h.run({ action: 'pgRenameTable', database: s(), table: 'makers', newName: 'Makers' });
    await h.run({
      action: 'pgSetTableComment',
      database: s(),
      table: 'Makers',
      comment: 'Who builds',
    });
    expect((await tableInfo('Makers')).comment).toBe('Who builds');
    const drop = await h.run({
      action: 'pgDropColumn',
      database: s(),
      table: 'gadgets',
      column: 'a_macaddr',
    });
    expect(drop.plan.risk).toBe('destructive');
    expect((await tableInfo('gadgets')).columns.map((c) => c.name)).not.toContain('a_macaddr');
    const dropTable = await h.run({ action: 'pgDropTable', database: s(), table: 'Makers' });
    expect(dropTable.plan.typedConfirmation).toBe('Makers');
    expect((await h.objects()).tables.map((t) => t.name)).toEqual(['gadgets']);
  });
});
