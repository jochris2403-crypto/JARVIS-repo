import { describe, expect, it } from 'vitest';
import {
  cqlManageOperationSchema,
  type CassandraClusterInfo,
  type CqlColumnInfo,
  type CqlKeyspaceObjects,
  type CqlManageOperation,
  type CqlTableInfo,
  type ManagedKeyspace,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { planCqlChange, replicationCql, type CqlPlanContext } from './cql-ddl.js';

const cluster: CassandraClusterInfo = {
  releaseVersion: '5.0.9',
  dataCenters: [
    { name: 'dc1', nodes: 3 },
    { name: 'dc2', nodes: 1 },
  ],
  materializedViewsEnabled: true,
  userDefinedFunctionsEnabled: false,
  saiAvailable: true,
};

const keyspace = (name: string, overrides: Partial<ManagedKeyspace> = {}): ManagedKeyspace => ({
  name,
  replication: { strategy: 'SimpleStrategy', replicationFactor: 1, dataCenters: {} },
  durableWrites: true,
  system: false,
  tables: 2,
  views: 0,
  types: 1,
  functions: 0,
  aggregates: 0,
  ...overrides,
});

const col = (
  name: string,
  type: string,
  kind: CqlColumnInfo['kind'] = 'regular',
  position = -1,
  order: CqlColumnInfo['order'] = null,
): CqlColumnInfo => ({ name, type, kind, position, order });

const table = (name: string, columns: CqlColumnInfo[]): CqlTableInfo => ({
  name,
  comment: '',
  columns,
  defaultTimeToLive: 0,
  gcGraceSeconds: 864000,
  compaction: 'SizeTieredCompactionStrategy',
  compression: true,
});

const readings = table('readings', [
  col('suit', 'text', 'partition_key', 0),
  col('day', 'date', 'partition_key', 1),
  col('ts', 'timestamp', 'clustering', 0, 'DESC'),
  col('owner', 'text', 'static'),
  col('power', 'int'),
  col('tags', 'set<text>'),
  col('attrs', 'map<text, int>'),
  col('frozen_list', 'frozen<list<int>>'),
]);
const heroes = table('heroes', [
  col('id', 'uuid', 'partition_key', 0),
  col('alias', 'text'),
  col('home', 'frozen<address>'),
]);
const hits = table('hits', [col('page', 'text', 'partition_key', 0), col('n', 'counter')]);

const objects: CqlKeyspaceObjects = {
  keyspace: 'ks',
  system: false,
  tables: [heroes, hits, readings],
  views: [
    {
      ...table('heroes_by_alias', [
        col('alias', 'text', 'partition_key', 0),
        col('id', 'uuid', 'clustering', 0, 'ASC'),
      ]),
      baseTable: 'heroes',
      whereClause: 'alias IS NOT NULL AND id IS NOT NULL',
      includeAllColumns: false,
    },
  ],
  indexes: [
    {
      name: 'readings_power_idx',
      table: 'readings',
      column: 'power',
      target: 'value',
      className: null,
    },
  ],
  types: [{ name: 'address', fields: [{ name: 'street', type: 'text' }] }],
  functions: [
    { name: 'twice', argumentTypes: ['int'], returnType: 'int', language: 'java' },
    { name: 'twice', argumentTypes: ['text'], returnType: 'text', language: 'java' },
  ],
  aggregates: [],
};

const ctx = (overrides: Partial<CqlPlanContext> = {}): CqlPlanContext => ({
  cluster,
  keyspaces: [
    keyspace('ks'),
    keyspace('system', {
      system: true,
      replication: { strategy: 'LocalStrategy', replicationFactor: null, dataCenters: {} },
    }),
    keyspace('multi', {
      replication: {
        strategy: 'NetworkTopologyStrategy',
        replicationFactor: null,
        dataCenters: { dc1: 1 },
      },
    }),
  ],
  objects,
  ...overrides,
});

const planOf = (op: CqlManageOperation, context = ctx()) =>
  planCqlChange(cqlManageOperationSchema.parse(op), context);

function refusal(op: CqlManageOperation, context = ctx()): AppError {
  try {
    planOf(op, context);
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('keyspaces', () => {
  it('writes replication maps with quoted literals', () => {
    expect(replicationCql({ strategy: 'SimpleStrategy', replicationFactor: 3 })).toBe(
      "{'class': 'SimpleStrategy', 'replication_factor': '3'}",
    );
    expect(
      replicationCql({ strategy: 'NetworkTopologyStrategy', dataCenters: { dc2: 1, dc1: 3 } }),
    ).toBe("{'class': 'NetworkTopologyStrategy', 'dc1': '3', 'dc2': '1'}");
  });

  it('creates a keyspace and quotes its name', () => {
    const plan = planOf({
      action: 'createKeyspace',
      name: 'Stark_X',
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 3 } },
      durableWrites: true,
      ifNotExists: true,
    });
    expect(plan.statements).toEqual([
      `CREATE KEYSPACE IF NOT EXISTS "Stark_X"\n  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': '3'}\n  AND durable_writes = true`,
    ]);
    expect(plan.risk).toBe('safe');
    expect(plan.consequences.join(' ')).toMatch(/capital letters/);
    expect(plan.database).toBe('Stark_X');
  });

  it('warns when a replication factor exceeds the nodes of a data centre', () => {
    const plan = planOf({
      action: 'createKeyspace',
      name: 'k2',
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 3, dc2: 2 } },
    });
    expect(plan.risk).toBe('caution');
    expect(plan.consequences[0]).toMatch(/dc2 has 1 node but replication factor 2.*QUORUM.*fail/);
    const simple = planOf({
      action: 'createKeyspace',
      name: 'k3',
      replication: { strategy: 'SimpleStrategy', replicationFactor: 5 },
    });
    expect(simple.consequences.join(' ')).toMatch(/more than the 4 nodes/);
    expect(simple.consequences.join(' ')).toMatch(/SimpleStrategy ignores data centres/);
  });

  it('refuses unknown data centres, existing and reserved names', () => {
    expect(
      refusal({
        action: 'createKeyspace',
        name: 'k4',
        replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { nowhere: 1 } },
      }).message,
    ).toMatch(/No node reports a data centre named "nowhere".*dc1, dc2/);
    expect(
      refusal({
        action: 'createKeyspace',
        name: 'ks',
        replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
      }).code,
    ).toBe('CONFLICT');
    expect(
      refusal({
        action: 'createKeyspace',
        name: 'system_auth',
        replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
      }).message,
    ).toMatch(/reserves/);
  });

  it('alters replication and says repair is needed after raising it', () => {
    const plan = planOf({
      action: 'alterKeyspace',
      name: 'multi',
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 3 } },
      durableWrites: false,
    });
    expect(plan.statements[0]).toBe(
      `ALTER KEYSPACE "multi"\n  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': '3'}\n  AND durable_writes = false`,
    );
    expect(plan.risk).toBe('caution');
    expect(plan.consequences.join(' ')).toMatch(/nodetool repair -full multi/);
    expect(plan.consequences.join(' ')).not.toMatch(/cleanup/);
    const lower = planOf({
      action: 'alterKeyspace',
      name: 'multi',
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 0, dc2: 1 } },
    });
    expect(lower.consequences.join(' ')).toMatch(/nodetool cleanup multi/);
    expect(
      refusal({
        action: 'alterKeyspace',
        name: 'multi',
        replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 1 } },
      }).message,
    ).toMatch(/Nothing to change/);
    expect(refusal({ action: 'alterKeyspace', name: 'system', durableWrites: false }).code).toBe(
      'FORBIDDEN',
    );
  });

  it('drops a keyspace only with its name typed, never a system one', () => {
    const plan = planOf({ action: 'dropKeyspace', name: 'ks' });
    expect(plan.statements).toEqual(['DROP KEYSPACE "ks"']);
    expect(plan.risk).toBe('destructive');
    expect(plan.typedConfirmation).toBe('ks');
    expect(plan.consequences[0]).toMatch(/2 tables, 1 type/);
    expect(refusal({ action: 'dropKeyspace', name: 'system_schema' }).code).toBe('FORBIDDEN');
    expect(refusal({ action: 'dropKeyspace', name: 'KS' }).message).toMatch(/Did you mean ks/);
  });
});

describe('tables', () => {
  it('creates a table with a composite partition key, clustering order, static column and options', () => {
    const plan = planOf({
      action: 'createCqlTable',
      database: 'ks',
      name: 'events',
      columns: [
        { name: 'tenant', type: 'text' },
        { name: 'day', type: 'date' },
        { name: 'at', type: 'timeuuid' },
        { name: 'label', type: 'text', static: true },
        { name: 'payload', type: 'map<text, frozen<list<int>>>' },
        { name: 'home', type: 'frozen<address>' },
      ],
      partitionKey: ['tenant', 'day'],
      clustering: [{ column: 'at', order: 'DESC' }],
      options: {
        comment: "it's here",
        defaultTimeToLive: 3600,
        gcGraceSeconds: 86400,
        compaction: 'TimeWindowCompactionStrategy',
        compression: false,
      },
    });
    expect(plan.statements[0]).toBe(
      [
        'CREATE TABLE "ks"."events" (',
        '  "tenant" text,',
        '  "day" date,',
        '  "at" timeuuid,',
        '  "label" text STATIC,',
        '  "payload" map<text, frozen<list<int>>>,',
        '  "home" frozen<"address">,',
        '  PRIMARY KEY (("tenant", "day"), "at")',
        ')',
        'WITH CLUSTERING ORDER BY ("at" DESC)',
        "  AND comment = 'it''s here'",
        '  AND default_time_to_live = 3600',
        '  AND gc_grace_seconds = 86400',
        "  AND compaction = {'class': 'TimeWindowCompactionStrategy'}",
        "  AND compression = {'enabled': 'false'}",
      ].join('\n'),
    );
    expect(plan.risk).toBe('safe');
  });

  it('enforces primary-key, static, counter and type rules', () => {
    const base = { action: 'createCqlTable' as const, database: 'ks', name: 't' };
    const msg = (op: Partial<Extract<CqlManageOperation, { action: 'createCqlTable' }>>) =>
      refusal({ ...base, columns: [{ name: 'a', type: 'int' }], partitionKey: ['a'], ...op })
        .message;
    expect(msg({ partitionKey: ['nope'] })).toMatch(/not one of the table's columns/);
    expect(msg({ columns: [{ name: 'a', type: 'list<int>' }] })).toMatch(/non-frozen collection/);
    expect(
      msg({
        columns: [
          { name: 'a', type: 'int' },
          { name: 'b', type: 'int', static: true },
        ],
      }),
    ).toMatch(/static columns need clustering/);
    expect(
      msg({
        columns: [
          { name: 'a', type: 'int' },
          { name: 'n', type: 'counter' },
          { name: 'x', type: 'text' },
        ],
      }),
    ).toMatch(/only counters/);
    expect(
      msg({
        columns: [
          { name: 'a', type: 'int' },
          { name: 'n', type: 'counter' },
        ],
        options: { defaultTimeToLive: 10 },
      }),
    ).toMatch(/default time to live/);
    expect(
      msg({
        columns: [
          { name: 'a', type: 'int' },
          { name: 'A', type: 'int' },
        ],
      }),
    ).toMatch(/differ only in case/);
    expect(
      msg({
        columns: [
          { name: 'a', type: 'int' },
          { name: 'b', type: 'frozen<nope>' },
        ],
      }),
    ).toMatch(/no type named "nope"/);
    expect(msg({ name: 'heroes' })).toMatch(/already exists/);
  });

  it('refuses UnifiedCompactionStrategy before Cassandra 5', () => {
    const old = ctx({ cluster: { ...cluster, releaseVersion: '4.1.5', saiAvailable: false } });
    expect(
      refusal(
        {
          action: 'createCqlTable',
          database: 'ks',
          name: 't',
          columns: [{ name: 'a', type: 'int' }],
          partitionKey: ['a'],
          options: { compaction: 'UnifiedCompactionStrategy' },
        },
        old,
      ).message,
    ).toMatch(/Cassandra 5/);
  });

  it('adds columns one statement each, refusing counters in normal tables', () => {
    const plan = planOf({
      action: 'addCqlColumns',
      database: 'ks',
      table: 'readings',
      columns: [
        { name: 'note', type: 'text' },
        { name: 'site', type: 'text', static: true },
      ],
    });
    expect(plan.statements).toEqual([
      'ALTER TABLE "ks"."readings" ADD "note" text',
      'ALTER TABLE "ks"."readings" ADD "site" text STATIC',
    ]);
    const add = (table: string, type: string, extra = {}) =>
      refusal({
        action: 'addCqlColumns',
        database: 'ks',
        table,
        columns: [{ name: 'z', type, ...extra }],
      }).message;
    expect(add('readings', 'counter')).toMatch(/not a counter table/);
    expect(add('hits', 'int')).toMatch(/must be counters/);
    expect(add('heroes', 'int', { static: true })).toMatch(/no clustering/);
    expect(
      refusal({
        action: 'addCqlColumns',
        database: 'ks',
        table: 'readings',
        columns: [{ name: 'Power', type: 'int' }],
      }).message,
    ).toMatch(/only in case/);
    expect(
      refusal({
        action: 'addCqlColumns',
        database: 'ks',
        table: 'heroes_by_alias',
        columns: [{ name: 'q', type: 'int' }],
      }).message,
    ).toMatch(/materialized view/);
  });

  it('drops regular columns but never key, indexed or view-backed ones', () => {
    const plan = planOf({
      action: 'dropCqlColumns',
      database: 'ks',
      table: 'readings',
      columns: ['tags', 'attrs'],
    });
    expect(plan.statements).toEqual(['ALTER TABLE "ks"."readings" DROP ("tags", "attrs")']);
    expect(plan.risk).toBe('destructive');
    const drop = (tableName: string, column: string) =>
      refusal({ action: 'dropCqlColumns', database: 'ks', table: tableName, columns: [column] })
        .message;
    expect(drop('readings', 'ts')).toMatch(/primary key/);
    expect(drop('readings', 'power')).toMatch(/readings_power_idx/);
    expect(drop('heroes', 'alias')).toMatch(/materialized views \(heroes_by_alias\)/);
  });

  it('renames only primary-key columns', () => {
    const plan = planOf({
      action: 'renameCqlColumn',
      database: 'ks',
      table: 'readings',
      column: 'ts',
      newName: 'at',
    });
    expect(plan.statements).toEqual(['ALTER TABLE "ks"."readings" RENAME "ts" TO "at"']);
    expect(plan.risk).toBe('caution');
    expect(
      refusal({
        action: 'renameCqlColumn',
        database: 'ks',
        table: 'readings',
        column: 'power',
        newName: 'p',
      }).message,
    ).toMatch(/renames only primary-key columns/);
    expect(
      refusal({
        action: 'renameCqlColumn',
        database: 'ks',
        table: 'readings',
        column: 'ts',
        newName: 'day',
      }).code,
    ).toBe('CONFLICT');
  });

  it('changes only the options that differ, and explains them', () => {
    const plan = planOf({
      action: 'alterCqlTableOptions',
      database: 'ks',
      table: 'readings',
      options: {
        gcGraceSeconds: 3600,
        compaction: 'SizeTieredCompactionStrategy',
        compression: true,
        comment: 'x',
      },
    });
    expect(plan.statements).toEqual([
      `ALTER TABLE "ks"."readings"\n  WITH comment = 'x'\n  AND gc_grace_seconds = 3600`,
    ]);
    expect(plan.risk).toBe('caution');
    expect(plan.consequences[0]).toMatch(/1 hour instead of 10 days/);
    expect(
      refusal({
        action: 'alterCqlTableOptions',
        database: 'ks',
        table: 'readings',
        options: { compression: true },
      }).message,
    ).toMatch(/Nothing to change/);
    expect(
      refusal({
        action: 'alterCqlTableOptions',
        database: 'ks',
        table: 'hits',
        options: { defaultTimeToLive: 5 },
      }).message,
    ).toMatch(/counter/);
  });

  it('drops and truncates with the table name typed', () => {
    const drop = planOf({ action: 'dropCqlTable', database: 'ks', table: 'readings' });
    expect(drop.statements).toEqual(['DROP TABLE "ks"."readings"']);
    expect(drop.typedConfirmation).toBe('readings');
    expect(drop.consequences.join(' ')).toMatch(/readings_power_idx/);
    expect(refusal({ action: 'dropCqlTable', database: 'ks', table: 'heroes' }).message).toMatch(
      /heroes_by_alias/,
    );
    const truncate = planOf({ action: 'truncateCqlTable', database: 'ks', table: 'heroes' });
    expect(truncate.statements).toEqual(['TRUNCATE TABLE "ks"."heroes"']);
    expect(truncate.typedConfirmation).toBe('heroes');
    expect(truncate.consequences.join(' ')).toMatch(/views are emptied too: heroes_by_alias/);
  });

  it('refuses system keyspaces and unknown tables', () => {
    expect(refusal({ action: 'truncateCqlTable', database: 'system', table: 'local' }).code).toBe(
      'FORBIDDEN',
    );
    expect(refusal({ action: 'truncateCqlTable', database: 'ks', table: 'Heroes' }).code).toBe(
      'NOT_FOUND',
    );
  });
});

describe('indexes', () => {
  const index = (column: string, extra: Record<string, unknown> = {}) =>
    ({
      action: 'createIndex',
      database: 'ks',
      table: 'readings',
      column,
      ...extra,
    }) as CqlManageOperation;

  it('picks the target from the column type', () => {
    expect(planOf(index('owner')).statements[0]).toBe('CREATE INDEX ON "ks"."readings" ("owner")');
    expect(planOf(index('tags')).statements[0]).toBe(
      'CREATE INDEX ON "ks"."readings" (VALUES("tags"))',
    );
    expect(planOf(index('attrs', { target: 'keys', name: 'by_key' })).statements[0]).toBe(
      'CREATE INDEX "by_key" ON "ks"."readings" (KEYS("attrs"))',
    );
    expect(planOf(index('frozen_list')).statements[0]).toBe(
      'CREATE INDEX ON "ks"."readings" (FULL("frozen_list"))',
    );
    expect(planOf(index('day', { using: 'sai', ifNotExists: true })).statements[0]).toBe(
      `CREATE INDEX IF NOT EXISTS ON "ks"."readings" ("day") USING 'sai'`,
    );
    expect(planOf(index('owner')).name).toBe('readings_owner_idx');
  });

  it('refuses targets the type does not have, and impossible indexes', () => {
    expect(refusal(index('tags', { target: 'keys' })).message).toMatch(/index its values/);
    expect(refusal(index('attrs', { target: 'full' })).message).toMatch(/not frozen/);
    expect(refusal(index('frozen_list', { target: 'values' })).message).toMatch(/full/);
    expect(refusal(index('owner', { target: 'keys' })).message).toMatch(/not a collection/);
    expect(refusal(index('power')).code).toBe('CONFLICT'); // readings_power_idx exists
    expect(
      refusal({ action: 'createIndex', database: 'ks', table: 'heroes', column: 'id' }).message,
    ).toMatch(/whole partition key/);
    expect(
      refusal({ action: 'createIndex', database: 'ks', table: 'hits', column: 'n' }).message,
    ).toMatch(/Counter/);
    const old = ctx({ cluster: { ...cluster, saiAvailable: false } });
    expect(refusal(index('owner', { using: 'sai' }), old).message).toMatch(/Cassandra 5/);
  });

  it('drops an index by its keyspace-wide name', () => {
    const plan = planOf({ action: 'dropIndex', database: 'ks', name: 'readings_power_idx' });
    expect(plan.statements).toEqual(['DROP INDEX "ks"."readings_power_idx"']);
    expect(refusal({ action: 'dropIndex', database: 'ks', name: 'nope' }).code).toBe('NOT_FOUND');
  });
});

describe('materialized views', () => {
  const view = (extra: Record<string, unknown>) =>
    ({
      action: 'createMaterializedView',
      database: 'ks',
      name: 'by_power',
      baseTable: 'readings',
      ...extra,
    }) as CqlManageOperation;

  it('selects the key plus chosen columns and requires IS NOT NULL on every key column', () => {
    const plan = planOf(
      view({
        partitionKey: ['power'],
        clustering: [
          { column: 'suit', order: 'ASC' },
          { column: 'day', order: 'ASC' },
          { column: 'ts', order: 'DESC' },
        ],
        columns: ['tags'],
      }),
    );
    expect(plan.statements[0]).toBe(
      [
        'CREATE MATERIALIZED VIEW "ks"."by_power" AS',
        '  SELECT "suit", "day", "ts", "power", "tags" FROM "ks"."readings"',
        '  WHERE "power" IS NOT NULL AND "suit" IS NOT NULL AND "day" IS NOT NULL AND "ts" IS NOT NULL',
        '  PRIMARY KEY ("power", "suit", "day", "ts")',
        '  WITH CLUSTERING ORDER BY ("suit" ASC, "day" ASC, "ts" DESC)',
      ].join('\n'),
    );
    expect(plan.risk).toBe('caution');
  });

  it("enforces Cassandra's view key rules", () => {
    expect(
      refusal(view({ partitionKey: ['power'], clustering: [{ column: 'suit' }] })).message,
    ).toMatch(/add day, ts/);
    expect(
      refusal(
        view({
          partitionKey: ['power', 'tags'],
          clustering: [{ column: 'suit' }, { column: 'day' }, { column: 'ts' }],
        }),
      ).message,
    ).toMatch(/at most one column/);
    expect(
      refusal(
        view({
          partitionKey: ['suit', 'day'],
          clustering: [{ column: 'ts' }],
          includeAllColumns: true,
        }),
      ).message,
    ).toMatch(/static columns/);
    expect(refusal(view({ baseTable: 'hits', partitionKey: ['page'] })).message).toMatch(/counter/);
  });

  it('says up front when the server has views disabled', () => {
    const disabled = ctx({ cluster: { ...cluster, materializedViewsEnabled: false } });
    const plan = planOf(
      view({ partitionKey: ['suit', 'day'], clustering: [{ column: 'ts', order: 'DESC' }] }),
      disabled,
    );
    expect(plan.consequences[0]).toMatch(/disabled on this server/);
  });

  it('drops a view', () => {
    expect(
      planOf({ action: 'dropMaterializedView', database: 'ks', name: 'heroes_by_alias' })
        .statements,
    ).toEqual(['DROP MATERIALIZED VIEW "ks"."heroes_by_alias"']);
  });
});

describe('types and functions', () => {
  it('creates, alters and drops user-defined types', () => {
    expect(
      planOf({
        action: 'createType',
        database: 'ks',
        name: 'point',
        fields: [
          { name: 'x', type: 'double' },
          { name: 'where', type: 'frozen<address>' },
        ],
      }).statements[0],
    ).toBe('CREATE TYPE "ks"."point" (\n  "x" double,\n  "where" frozen<"address">\n)');
    expect(
      refusal({
        action: 'createType',
        database: 'ks',
        name: 'p',
        fields: [{ name: 'a', type: 'address' }],
      }).message,
    ).toMatch(/frozen/);
    expect(
      planOf({
        action: 'alterType',
        database: 'ks',
        name: 'address',
        change: { kind: 'addField', field: { name: 'zip', type: 'text' } },
      }).statements,
    ).toEqual(['ALTER TYPE "ks"."address" ADD "zip" text']);
    expect(
      planOf({
        action: 'alterType',
        database: 'ks',
        name: 'address',
        change: { kind: 'renameField', field: 'street', newName: 'line1' },
      }).statements,
    ).toEqual(['ALTER TYPE "ks"."address" RENAME "street" TO "line1"']);
    expect(refusal({ action: 'dropType', database: 'ks', name: 'address' }).message).toMatch(
      /in use by heroes.home/,
    );
  });

  it('drops a function by its signature and asks which overload', () => {
    expect(refusal({ action: 'dropFunction', database: 'ks', name: 'twice' }).message).toMatch(
      /2 overloads: \(int\), \(text\)/,
    );
    expect(
      planOf({ action: 'dropFunction', database: 'ks', name: 'twice', argumentTypes: ['TEXT'] })
        .statements,
    ).toEqual(['DROP FUNCTION "ks"."twice"(text)']);
    expect(refusal({ action: 'dropAggregate', database: 'ks', name: 'twice' }).code).toBe(
      'NOT_FOUND',
    );
  });
});
