import type { DatabaseSchema } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { mappingColumns } from '../introspection/elasticsearch-introspector.js';
import type { EngineTextExecutor } from '../query/engine-text-executor.js';
import type { ConnectionService } from './connection.service.js';
import { ElasticBrowseService } from './elastic-browse.service.js';

const schema: DatabaseSchema = {
  database: 'cluster',
  tables: [
    {
      name: 'products',
      type: 'table',
      engine: 'index',
      rowEstimate: 2,
      dataBytes: 10,
      indexBytes: null,
      collation: null,
      comment: '',
      createdAt: null,
      updatedAt: null,
      autoIncrement: null,
      columns: mappingColumns({
        name: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        price: { type: 'double' },
      }),
      primaryKey: ['_id'],
      indexes: [],
      foreignKeys: [],
      checks: [],
    },
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

function service(response: unknown = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const connections = { cachedSchema: async () => schema } as unknown as ConnectionService;
  const executor = {
    executeElastic: async (input: { method: string; path: string; body?: unknown }) => {
      calls.push(input);
      return { response, durationMs: 7 };
    },
  } as unknown as EngineTextExecutor;
  return { browse: new ElasticBrowseService(connections, executor), calls };
}

describe('ElasticBrowseService', () => {
  it('searches one page with the query string, filters and sort, and returns the hits', async () => {
    const { browse, calls } = service({
      took: 3,
      hits: {
        total: { value: 10_500, relation: 'gte' },
        hits: [{ _id: 'a', _index: 'products', _score: 1, _source: { name: 'Mug', price: 4 } }],
      },
    });
    const result = await browse.browse('c', 'cluster', {
      index: 'products',
      query: 'name:mug',
      from: 50,
      size: 25,
      sort: { field: 'price', direction: 'asc' },
      filters: { 'name.keyword': 'Mug' },
    });
    expect(calls).toEqual([
      {
        executionId: expect.any(String),
        connectionId: 'c',
        method: 'POST',
        path: '/products/_search',
        body: {
          from: 50,
          size: 25,
          track_total_hits: true,
          query: {
            bool: {
              must: [
                { query_string: { query: 'name:mug', default_operator: 'AND', lenient: true } },
                { term: { 'name.keyword': 'Mug' } },
              ],
            },
          },
          sort: [{ price: { order: 'asc' } }],
        },
      },
    ]);
    expect(result.columns.map((c) => c.name)).toEqual(['_id', '_index', '_score', 'name', 'price']);
    expect(result.rows).toEqual([['a', 'products', 1, 'Mug', 4]]);
    expect(result.documents).toEqual([{ name: 'Mug', price: 4 }]);
    expect(result).toMatchObject({ total: 10_500, totalRelation: 'gte', tookMs: 3, durationMs: 7 });
    expect(result.request.split('\n')[0]).toBe('POST /products/_search');
  });

  it('reads everything with match_all when there is no search', async () => {
    const { browse, calls } = service({ hits: { total: 0, hits: [] } });
    const result = await browse.browse('c', 'cluster', { index: 'products' });
    expect((calls[0]!.body as { query: unknown }).query).toEqual({ match_all: {} });
    expect(result).toMatchObject({ total: 0, rows: [] });
  });

  it('refuses unknown indices and fields, and paging past the result window', async () => {
    const { browse, calls } = service();
    await expect(browse.browse('c', 'cluster', { index: '_all' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      browse.browse('c', 'cluster', { index: 'products', sort: { field: 'x', direction: 'asc' } }),
    ).rejects.toThrow(/x is not a field/);
    await expect(
      browse.browse('c', 'cluster', { index: 'products', filters: { evil: '1' } }),
    ).rejects.toThrow(/evil is not a field/);
    await expect(
      browse.browse('c', 'cluster', { index: 'products', from: 9_990, size: 50 }),
    ).rejects.toThrow(/first 10,000 documents/);
    expect(calls).toEqual([]);
  });
});
