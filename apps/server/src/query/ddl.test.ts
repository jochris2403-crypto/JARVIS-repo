import { describe, expect, it } from 'vitest';
import {
  structureChangeSchema,
  type ColumnInfo,
  type DatabaseSchema,
  type StructureChangeInput,
  type TableInfo,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { planStructureChange } from './ddl.js';

function column(name: string, columnType: string, over: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name,
    position: 1,
    dataType: columnType.replace(/[ (].*/, ''),
    columnType,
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
    ...over,
  };
}

function table(name: string, over: Partial<TableInfo> = {}): TableInfo {
  return {
    name,
    type: 'table',
    engine: 'InnoDB',
    rowEstimate: 100,
    dataBytes: null,
    indexBytes: null,
    collation: 'utf8mb4_0900_ai_ci',
    comment: '',
    createdAt: null,
    updatedAt: null,
    autoIncrement: null,
    columns: [],
    primaryKey: [],
    indexes: [],
    foreignKeys: [],
    checks: [],
    ...over,
  };
}

const id = column('id', 'int unsigned', {
  nullable: false,
  isPrimaryKey: true,
  autoIncrement: true,
  extra: 'auto_increment',
});
const primary = {
  name: 'PRIMARY',
  unique: true,
  primary: true,
  type: 'BTREE',
  columns: [{ name: 'id', subPart: null }],
};

const SCHEMA: DatabaseSchema = {
  database: 'shop',
  tables: [
    table('customers', {
      columns: [id, column('name', 'varchar(80)', { nullable: false }), column('notes', 'text')],
      primaryKey: ['id'],
      indexes: [primary],
    }),
    table('orders', {
      columns: [id, column('customer_id', 'int unsigned'), column('total', 'decimal(10,2)')],
      primaryKey: ['id'],
      indexes: [
        primary,
        {
          name: 'fk_order_customer',
          unique: false,
          primary: false,
          type: 'BTREE',
          columns: [{ name: 'customer_id', subPart: null }],
        },
      ],
      foreignKeys: [
        {
          name: 'fk_order_customer',
          columns: ['customer_id'],
          referencedSchema: 'shop',
          referencedTable: 'customers',
          referencedColumns: ['id'],
          onUpdate: 'RESTRICT',
          onDelete: 'CASCADE',
        },
      ],
      checks: [{ name: 'chk_total', clause: '(`total` >= 0)', enforced: true }],
    }),
    table('recent', { type: 'view', columns: [column('id', 'int')] }),
  ],
  relationships: [],
  routines: [],
  triggers: [
    {
      name: 'trg_audit',
      table: 'orders',
      timing: 'AFTER',
      event: 'INSERT',
      actionOrder: 1,
      definer: 'x@y',
      createdAt: null,
    },
  ],
  loadedAt: '',
};

const plan = (change: StructureChangeInput, context = {}) =>
  planStructureChange(structureChangeSchema.parse(change), SCHEMA, context);

const failure = (change: StructureChangeInput): AppError => {
  try {
    plan(change);
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected the change to be refused');
};

describe('planStructureChange', () => {
  it('creates a table with escaped values and a primary key', () => {
    const result = plan({
      kind: 'createTable',
      table: 'items',
      columns: [
        {
          name: 'id',
          type: { name: 'BIGINT', unsigned: true },
          nullable: true,
          autoIncrement: true,
        },
        {
          name: 'state',
          type: { name: 'ENUM', values: ["it's", 'a\\b'] },
          nullable: false,
          default: { kind: 'value', value: "it's" },
          comment: "x'); DROP TABLE t; --",
        },
        {
          name: 'created',
          type: { name: 'DATETIME', length: 3 },
          nullable: false,
          default: { kind: 'expression', expression: 'CURRENT_TIMESTAMP' },
          onUpdateCurrentTimestamp: true,
        },
        {
          name: 'qty',
          type: { name: 'INT' },
          nullable: false,
          default: { kind: 'value', value: '-5' },
        },
      ],
      primaryKey: ['id'],
      engine: 'InnoDB',
      collation: 'utf8mb4_bin',
      comment: 'Stock',
    });
    expect(result.statements).toEqual([
      [
        'CREATE TABLE `shop`.`items` (',
        '  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,',
        "  `state` ENUM('it\\'s','a\\\\b') NOT NULL DEFAULT 'it\\'s' COMMENT 'x\\'); DROP TABLE t; --',",
        '  `created` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),',
        '  `qty` INT NOT NULL DEFAULT -5,',
        '  PRIMARY KEY (`id`)',
        ") ENGINE=InnoDB COLLATE=utf8mb4_bin COMMENT='Stock'",
      ].join('\n'),
    ]);
    expect(result.risk).toBe('safe');
    expect(result.table).toBe('items');
  });

  it('quotes identifiers with backticks in them', () => {
    const result = plan({ kind: 'renameTable', table: 'customers', newName: 'a`b' });
    expect(result.statements[0]).toBe('RENAME TABLE `shop`.`customers` TO `shop`.`a``b`');
    expect(result.risk).toBe('caution');
    expect(result.table).toBe('a`b');
  });

  it('refuses unknown names, views and clashes', () => {
    expect(failure({ kind: 'dropTable', table: 'nope' }).code).toBe('NOT_FOUND');
    expect(failure({ kind: 'dropTable', table: 'recent' }).message).toMatch(/is a view/);
    expect(failure({ kind: 'renameTable', table: 'orders', newName: 'CUSTOMERS' }).code).toBe(
      'CONFLICT',
    );
    expect(
      failure({
        kind: 'addColumn',
        table: 'orders',
        column: { name: 'Total', type: { name: 'INT' }, nullable: true },
      }).code,
    ).toBe('CONFLICT');
  });

  it('resolves existing names case-insensitively to their real spelling', () => {
    const result = plan({ kind: 'dropColumn', table: 'ORDERS', column: 'TOTAL' });
    expect(result.statements[0]).toBe('ALTER TABLE `shop`.`orders` DROP COLUMN `total`');
  });

  it('explains dropping a table: data loss, triggers and incoming foreign keys', () => {
    const drop = plan({ kind: 'dropTable', table: 'orders' });
    expect(drop.risk).toBe('destructive');
    expect(drop.explanations.join(' ')).toMatch(/about 100 rows/);
    expect(drop.explanations.join(' ')).toMatch(/trg_audit/);
    expect(drop.table).toBeNull();
    const parent = plan({ kind: 'dropTable', table: 'customers' });
    expect(parent.explanations.join(' ')).toMatch(/orders \(fk_order_customer\)/);
  });

  it('explains dropping a column used by a foreign key and a CHECK', () => {
    const result = plan({ kind: 'dropColumn', table: 'orders', column: 'customer_id' });
    expect(result.risk).toBe('destructive');
    expect(result.explanations.join(' ')).toMatch(/refuse while foreign keys use this column/);
    expect(
      plan({ kind: 'dropColumn', table: 'orders', column: 'total' }).explanations.join(' '),
    ).toMatch(/chk_total/);
  });

  it('adds a column at a position', () => {
    const result = plan({
      kind: 'addColumn',
      table: 'orders',
      column: { name: 'paid', type: { name: 'TINYINT', length: 1 }, nullable: false },
      position: { kind: 'after', column: 'total' },
    });
    expect(result.statements[0]).toBe(
      'ALTER TABLE `shop`.`orders` ADD COLUMN `paid` TINYINT(1) NOT NULL AFTER `total`',
    );
    expect(result.explanations.join(' ')).toMatch(/implicit default/);
  });

  it('modifies a column, keeping its collation and flagging narrowing as destructive', () => {
    const result = plan(
      {
        kind: 'modifyColumn',
        table: 'customers',
        column: 'name',
        definition: { name: 'name', type: { name: 'VARCHAR', length: 20 }, nullable: false },
      },
      { columnCollations: { name: { charset: 'latin1', collation: 'latin1_bin' } } },
    );
    expect(result.statements[0]).toBe(
      'ALTER TABLE `shop`.`customers` MODIFY COLUMN `name` VARCHAR(20) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL',
    );
    expect(result.risk).toBe('destructive');
    expect(result.explanations.join(' ')).toMatch(/at most 20 characters/);
  });

  it('warns when a column becomes NOT NULL, and uses CHANGE for a rename', () => {
    const result = plan({
      kind: 'modifyColumn',
      table: 'orders',
      column: 'total',
      definition: {
        name: 'amount',
        type: { name: 'DECIMAL', length: 12, scale: 2 },
        nullable: false,
      },
      position: { kind: 'first' },
    });
    expect(result.statements[0]).toBe(
      'ALTER TABLE `shop`.`orders` CHANGE COLUMN `total` `amount` DECIMAL(12,2) NOT NULL FIRST',
    );
    expect(result.risk).toBe('caution');
    const text = result.explanations.join(' ');
    expect(text).toMatch(/NOT NULL/);
    expect(text).toMatch(/Widens/);
    expect(text).toMatch(/triggers \(trg_audit\)/);
  });

  it('refuses invalid defaults and types', () => {
    const add = (over: object) =>
      failure({
        kind: 'addColumn',
        table: 'orders',
        column: { name: 'x', type: { name: 'INT' }, nullable: true, ...over },
      });
    expect(add({ default: { kind: 'value', value: '1; DROP TABLE x' } }).message).toMatch(/number/);
    expect(add({ type: { name: 'TEXT' }, default: { kind: 'value', value: 'a' } }).message).toMatch(
      /literal default/,
    );
    expect(add({ nullable: false, default: { kind: 'null' } }).message).toMatch(
      /cannot default to NULL/,
    );
    expect(add({ type: { name: 'VARCHAR' } }).message).toMatch(/needs a length/);
    expect(add({ type: { name: 'DATE' }, onUpdateCurrentTimestamp: true }).message).toMatch(
      /DATETIME and TIMESTAMP/,
    );
  });

  it('builds indexes with prefixes and checks what can be indexed', () => {
    expect(
      plan({
        kind: 'addIndex',
        table: 'customers',
        name: 'idx_name',
        indexKind: 'unique',
        columns: [{ column: 'name', length: 10 }, { column: 'id' }],
      }).statements[0],
    ).toBe('ALTER TABLE `shop`.`customers` ADD UNIQUE INDEX `idx_name` (`name`(10), `id`)');
    expect(
      failure({
        kind: 'addIndex',
        table: 'customers',
        indexKind: 'index',
        columns: [{ column: 'notes' }],
      }).message,
    ).toMatch(/prefix length/);
    expect(
      failure({
        kind: 'addIndex',
        table: 'customers',
        indexKind: 'fulltext',
        columns: [{ column: 'id' }],
      }).message,
    ).toMatch(/FULLTEXT/);
  });

  it('warns that an index backing a foreign key cannot be dropped', () => {
    const result = plan({ kind: 'dropIndex', table: 'orders', name: 'fk_order_customer' });
    expect(result.explanations.join(' ')).toMatch(/needed by foreign key fk_order_customer/);
    // The parent's primary key backs the child's foreign key too.
    const key = plan({ kind: 'dropPrimaryKey', table: 'customers' });
    expect(key.explanations.join(' ')).toMatch(/fk_order_customer \(from orders\)/);
    expect(key.explanations.join(' ')).toMatch(/AUTO_INCREMENT/);
  });

  it('replaces a primary key in one statement', () => {
    const result = plan({
      kind: 'setPrimaryKey',
      table: 'orders',
      columns: [{ column: 'id' }, { column: 'customer_id' }],
    });
    expect(result.statements[0]).toBe(
      'ALTER TABLE `shop`.`orders` DROP PRIMARY KEY, ADD PRIMARY KEY (`id`, `customer_id`)',
    );
    expect(result.explanations.join(' ')).toMatch(/customer_id will become NOT NULL/);
  });

  it('adds a foreign key and checks the referenced side', () => {
    const result = plan({
      kind: 'addForeignKey',
      table: 'orders',
      name: 'fk_x',
      columns: ['customer_id'],
      referencedTable: 'customers',
      referencedColumns: ['id'],
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
    expect(result.statements[0]).toBe(
      'ALTER TABLE `shop`.`orders` ADD CONSTRAINT `fk_x` FOREIGN KEY (`customer_id`) REFERENCES `shop`.`customers` (`id`) ON DELETE SET NULL ON UPDATE CASCADE',
    );
    expect(
      failure({
        kind: 'addForeignKey',
        table: 'orders',
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['name'],
      }).message,
    ).toMatch(/no index/);
    expect(
      failure({
        kind: 'addForeignKey',
        table: 'orders',
        name: 'FK_ORDER_CUSTOMER',
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
      }).code,
    ).toBe('CONFLICT');
  });

  it('drops foreign keys and checks by their resolved names', () => {
    expect(
      plan({ kind: 'dropForeignKey', table: 'orders', name: 'FK_ORDER_CUSTOMER' }).statements[0],
    ).toBe('ALTER TABLE `shop`.`orders` DROP FOREIGN KEY `fk_order_customer`');
    expect(plan({ kind: 'dropCheck', table: 'orders', name: 'chk_total' }).statements[0]).toBe(
      'ALTER TABLE `shop`.`orders` DROP CHECK `chk_total`',
    );
    expect(failure({ kind: 'dropCheck', table: 'orders', name: 'nope' }).code).toBe('NOT_FOUND');
  });

  it('refuses an AUTO_INCREMENT column that does not lead the primary key', () => {
    expect(
      failure({
        kind: 'createTable',
        table: 't',
        columns: [
          { name: 'a', type: { name: 'INT' }, nullable: false },
          { name: 'b', type: { name: 'INT' }, nullable: false, autoIncrement: true },
        ],
        primaryKey: ['a', 'b'],
      }).message,
    ).toMatch(/first column of the primary key/);
  });
});
