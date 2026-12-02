import { describe, expect, it } from 'vitest';
import { classifySql, maskSql, trimSqlStatement } from './sql.js';

const kind = (sql: string) => classifySql(sql).kind;

describe('classifySql', () => {
  it.each([
    'SELECT * FROM t',
    '  select 1',
    '(SELECT 1) UNION (SELECT 2)',
    '/* note */ SELECT 1',
    '-- note\nSELECT 1',
    '# note\nSELECT 1',
    'SHOW TABLES',
    'DESCRIBE t',
    'desc t',
    'EXPLAIN SELECT * FROM t',
    'TABLE t',
    'VALUES ROW(1, 2)',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    "SELECT 'DELETE FROM t' AS s",
    'SELECT `update` FROM t',
    'SELECT 1 INTO @x',
  ])('treats %j as a read', (sql) => {
    expect(kind(sql)).toBe('read');
  });

  it.each([
    'UPDATE t SET a = 1 WHERE id = 2',
    'insert into t values (1)',
    'DELETE FROM t WHERE id = 1',
    'REPLACE INTO t VALUES (1)',
    'CREATE TABLE x (id int)',
    'DROP TABLE x',
    'ALTER TABLE x ADD c int',
    'TRUNCATE x',
    'CALL do_things()',
    'DO SLEEP(1)',
    'LOAD DATA INFILE "f" INTO TABLE t',
    'GRANT SELECT ON *.* TO u',
    'WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)',
    'EXPLAIN ANALYZE UPDATE t SET a = 1',
    "SELECT * FROM t INTO OUTFILE '/tmp/x'",
    'SET GLOBAL max_connections = 10',
    '/*!80000 DROP TABLE x */',
    '/* SELECT */ DELETE FROM t',
    'OPTIMIZE TABLE t',
    'something_unknown',
  ])('treats %j as a write', (sql) => {
    expect(kind(sql)).toBe('write');
  });

  it.each([
    'BEGIN',
    'START TRANSACTION',
    'COMMIT',
    'rollback',
    'LOCK TABLES t WRITE',
    'SET autocommit = 0',
    'SET @x = 1',
    'SET SESSION TRANSACTION READ WRITE',
    'USE other',
    'DELIMITER //',
  ])('refuses %j', (sql) => {
    const c = classifySql(sql);
    expect(c.kind).toBe('unsupported');
    expect(c.reason).toBeTruthy();
  });

  it('reports empty input', () => {
    expect(kind('  -- just a comment\n ')).toBe('empty');
  });

  it('names the statement and flags schema changes', () => {
    expect(classifySql('update t set a = 1 where id = 1')).toMatchObject({
      statement: 'UPDATE',
      changesSchema: false,
    });
    expect(classifySql('create view v as select 1').changesSchema).toBe(true);
    expect(classifySql('WITH x AS (SELECT 1) DELETE FROM t').statement).toBe('DELETE');
  });

  it('warns about UPDATE and DELETE without WHERE, and DROP', () => {
    expect(classifySql('DELETE FROM t').warnings[0]).toMatch(/every row/);
    expect(classifySql('UPDATE t SET a = 1').warnings[0]).toMatch(/every row/);
    expect(classifySql("UPDATE t SET a = 'where'").warnings).toHaveLength(1);
    expect(classifySql('UPDATE t SET a = 1 WHERE id = 1').warnings).toEqual([]);
    expect(classifySql('DROP TABLE t').warnings[0]).toMatch(/permanently/);
  });
});

describe('maskSql', () => {
  it('detects a second statement after a semicolon', () => {
    expect(maskSql('SELECT 1; SELECT 2').multiple).toBe(true);
    expect(maskSql('SELECT 1;  -- done').multiple).toBe(false);
    expect(maskSql("SELECT ';' AS s").multiple).toBe(false);
  });

  it('handles escaped and doubled quotes', () => {
    expect(maskSql("SELECT 'it''s', 'a\\'b' FROM t").code).not.toContain('it');
  });
});

describe('trimSqlStatement', () => {
  it('drops trailing semicolons and whitespace', () => {
    expect(trimSqlStatement('  SELECT 1 ;; \n')).toBe('SELECT 1');
  });
});
