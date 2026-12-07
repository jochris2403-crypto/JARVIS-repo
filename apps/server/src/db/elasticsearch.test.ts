import { errors } from '@elastic/elasticsearch';
import { describe, expect, it } from 'vitest';
import { classifyFor } from '../services/sql.service.js';
import {
  consoleRequestReads,
  consoleRows,
  elasticUrl,
  esqlRows,
  flatten,
  hitRows,
  parseConsoleRequest,
  toElasticQueryError,
} from './elasticsearch.js';
import { mappingColumns } from '../introspection/elasticsearch-introspector.js';

const ssl = { enabled: false, rejectUnauthorized: true, ca: undefined };

describe('elasticUrl', () => {
  it('builds the address, or takes a URL as is', () => {
    expect(elasticUrl({ host: 'es', port: 9200, ssl })).toBe('http://es:9200');
    expect(elasticUrl({ host: 'https://x.es.io:443/', port: 9200, ssl })).toBe(
      'https://x.es.io:443',
    );
  });
});

describe('parseConsoleRequest', () => {
  it('reads a method, a path and a JSON body, skipping comments', () => {
    expect(
      parseConsoleRequest('# find them\nGET products/_search\n{ "query": { "match_all": {} } }'),
    ).toEqual({ method: 'GET', path: '/products/_search', body: { query: { match_all: {} } } });
    expect(parseConsoleRequest('delete /old')).toEqual({ method: 'DELETE', path: '/old' });
  });

  it('keeps _bulk bodies as NDJSON and checks every line', () => {
    const bulk = parseConsoleRequest('POST /_bulk\n{"index":{"_index":"a"}}\n{"x":1}\n');
    expect(bulk).toEqual({
      method: 'POST',
      path: '/_bulk',
      body: '{"index":{"_index":"a"}}\n{"x":1}\n',
    });
    expect(() => parseConsoleRequest('POST /_bulk\n{"index":{}}\nnot json')).toThrow(/NDJSON/);
  });

  it('returns null for ES|QL and rejects a broken JSON body', () => {
    expect(parseConsoleRequest('FROM logs | LIMIT 10')).toBeNull();
    expect(() => parseConsoleRequest('POST /a/_search\n{ nope')).toThrow(/not valid JSON/);
  });
});

describe('Elasticsearch classification', () => {
  it('treats reads as reads, even POSTed searches', () => {
    expect(consoleRequestReads({ method: 'GET', path: '/_cat/indices' })).toBe(true);
    expect(consoleRequestReads({ method: 'POST', path: '/logs/_search' })).toBe(true);
    expect(consoleRequestReads({ method: 'POST', path: '/_query' })).toBe(true);
    expect(consoleRequestReads({ method: 'POST', path: '/logs/_doc' })).toBe(false);
    expect(consoleRequestReads({ method: 'POST', path: '/logs/_delete_by_query' })).toBe(false);
    // The query string is not part of the endpoint.
    expect(consoleRequestReads({ method: 'POST', path: '/_bulk?x=/_search' })).toBe(false);
    expect(consoleRequestReads({ method: 'POST', path: '/p/_delete_by_query?x=/_count' })).toBe(
      false,
    );
    expect(consoleRequestReads({ method: 'POST', path: '/logs/_search?size=0' })).toBe(true);
  });

  it('classifies ES|QL, documents and index changes', () => {
    expect(classifyFor('elasticsearch', 'FROM logs | STATS count()')).toMatchObject({
      kind: 'read',
      statement: 'ES|QL',
    });
    expect(classifyFor('elasticsearch', 'PUT /logs/_doc/1\n{"a":1}')).toMatchObject({
      kind: 'write',
      changesSchema: false,
    });
    expect(classifyFor('elasticsearch', 'DELETE /logs/_doc/1')).toMatchObject({
      kind: 'write',
      changesSchema: false,
    });
    expect(classifyFor('elasticsearch', 'DELETE /logs')).toMatchObject({
      kind: 'write',
      changesSchema: true,
      warnings: ['This permanently removes data or objects.'],
    });
    expect(classifyFor('elasticsearch', 'PUT /logs/_mapping\n{}')).toMatchObject({
      changesSchema: true,
    });
    expect(classifyFor('elasticsearch', 'DELETE /idx/_doc/1?x=/_search')).toMatchObject({
      kind: 'write',
      changesSchema: false,
    });
    expect(
      classifyFor('elasticsearch', 'POST /_bulk?pipeline=/_search\n{"index":{}}'),
    ).toMatchObject({
      kind: 'write',
    });
    expect(classifyFor('elasticsearch', 'POST /_bulk\nnope')).toMatchObject({
      kind: 'unsupported',
    });
  });

  it('classifies ClickHouse statements', () => {
    expect(classifyFor('clickhouse', 'SELECT 1')).toMatchObject({ kind: 'read' });
    expect(classifyFor('clickhouse', 'SHOW TABLES')).toMatchObject({ kind: 'read' });
    expect(classifyFor('clickhouse', 'USE other')).toMatchObject({ kind: 'unsupported' });
    expect(classifyFor('clickhouse', 'SET max_threads = 1')).toMatchObject({
      kind: 'unsupported',
    });
    expect(classifyFor('clickhouse', 'CREATE TABLE t (a UInt8) ENGINE = Memory')).toMatchObject({
      kind: 'write',
      changesSchema: true,
    });
    expect(classifyFor('clickhouse', 'INSERT INTO t VALUES (1)')).toMatchObject({
      kind: 'write',
      changesSchema: false,
    });
  });
});

describe('Elasticsearch results', () => {
  it('flattens nested objects into dotted paths, keeping arrays whole', () => {
    expect(flatten({ a: { b: 1, c: { d: 'x' } }, tags: ['p', 'q'], e: {} })).toEqual({
      'a.b': 1,
      'a.c.d': 'x',
      tags: ['p', 'q'],
      e: {},
    });
  });

  it('turns hits into rows: metadata first, mapped fields in order, then the rest', () => {
    const { columns, rows } = hitRows(
      [
        { _id: '1', _index: 'p', _score: 1.2, _source: { name: 'a', extra: true, n: { x: 2 } } },
        { _id: '2', _index: 'p', _score: null, _source: { name: 'b', tags: ['t'] } },
      ],
      ['n.x', 'name', 'missing'],
    );
    expect(columns.map((c) => c.name)).toEqual([
      '_id',
      '_index',
      '_score',
      'n.x',
      'name',
      'extra',
      'tags',
    ]);
    expect(rows).toEqual([
      ['1', 'p', 1.2, 2, 'a', true, null],
      ['2', 'p', null, null, 'b', null, '["t"]'],
    ]);
  });

  it('reads ES|QL columns and values', () => {
    const { columns, rows } = esqlRows({
      columns: [
        { name: 'host', type: 'keyword' },
        { name: 'count', type: 'long' },
      ],
      values: [['a', 3]],
    });
    expect(columns.map((c) => [c.name, c.numeric])).toEqual([
      ['host', false],
      ['count', true],
    ]);
    expect(rows).toEqual([['a', 3]]);
  });

  it('shows other console responses as a list or as path and value pairs', () => {
    expect(consoleRows([{ index: 'a', health: 'green' }, { index: 'b' }])).toEqual({
      columns: expect.arrayContaining([expect.objectContaining({ name: 'health' })]),
      rows: [
        ['a', 'green'],
        ['b', null],
      ],
    });
    expect(consoleRows({ acknowledged: true, shards: { total: 2 } }).rows).toEqual([
      ['acknowledged', true],
      ['shards.total', 2],
    ]);
  });
});

describe('mappingColumns', () => {
  it('lists _id first, then fields depth first with multi-fields and details', () => {
    const columns = mappingColumns({
      title: { type: 'text', fields: { keyword: { type: 'keyword' } } },
      user: { properties: { name: { type: 'keyword' }, age: { type: 'integer', index: false } } },
      items: { type: 'nested', properties: { sku: { type: 'keyword' } } },
      created: { type: 'date', format: 'strict_date_optional_time' },
    });
    expect(columns.map((c) => [c.name, c.dataType])).toEqual([
      ['_id', 'keyword'],
      ['title', 'text'],
      ['title.keyword', 'keyword'],
      ['user.name', 'keyword'],
      ['user.age', 'integer'],
      ['items', 'nested'],
      ['items.sku', 'keyword'],
      ['created', 'date'],
    ]);
    expect(columns[0]).toMatchObject({ isPrimaryKey: true, nullable: false });
    expect(columns.find((c) => c.name === 'user.age')?.extra).toBe('not indexed');
    expect(columns.find((c) => c.name === 'items')?.extra).toBe('NESTED');
    expect(columns.find((c) => c.name === 'title.keyword')?.extra).toBe('MULTI-FIELD of title');
    expect(columns.map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('toElasticQueryError', () => {
  it('uses the reason Elasticsearch gave', () => {
    const error = new errors.ResponseError({
      body: {
        error: {
          type: 'index_not_found_exception',
          reason: 'no such index [nope]',
          root_cause: [{ reason: 'no such index [nope]' }],
        },
        status: 404,
      },
      statusCode: 404,
      headers: {},
      warnings: null,
      meta: {} as never,
    });
    const mapped = toElasticQueryError(error);
    expect(mapped.message).toMatch(/no such index \[nope\]/);
  });
});
