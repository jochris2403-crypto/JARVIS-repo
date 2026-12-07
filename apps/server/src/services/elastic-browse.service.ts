import { randomUUID } from 'node:crypto';
import {
  ELASTIC_WINDOW_MAX,
  elasticBrowseRequestSchema,
  type ElasticBrowseRequest,
  type ElasticBrowseResponse,
} from '@jarvis/shared';
import { hitRows } from '../db/elasticsearch.js';
import { AppError } from '../errors/app-error.js';
import type { EngineTextExecutor } from '../query/engine-text-executor.js';
import type { ConnectionService } from './connection.service.js';

interface SearchResponse {
  took?: number;
  hits?: {
    total?: { value?: number; relation?: 'eq' | 'gte' } | number;
    hits?: {
      _index?: string;
      _id?: string;
      _score?: number | null;
      _source?: Record<string, unknown>;
    }[];
  };
}

/**
 * Discover for Elasticsearch: one page of an index, alias or data stream, searched with
 * a Lucene query string, sorted and paged with from/size. Read-only; the index name is
 * checked against the cluster's introspected indices before it is put in a path.
 */
export class ElasticBrowseService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly executor: EngineTextExecutor,
  ) {}

  async browse(
    connectionId: string,
    cluster: string,
    input: ElasticBrowseRequest,
  ): Promise<ElasticBrowseResponse> {
    const request = elasticBrowseRequestSchema.parse(input);
    const schema = await this.connections.cachedSchema(connectionId, cluster);
    const index = schema.tables.find((t) => t.name === request.index);
    if (!index) throw AppError.notFound(`No index named "${request.index}" in ${cluster}`);
    if (request.from + request.size > ELASTIC_WINDOW_MAX) {
      throw new AppError(
        'BAD_REQUEST',
        `Discover pages through the first ${ELASTIC_WINDOW_MAX.toLocaleString('en')} documents only. Narrow the search to reach the others.`,
      );
    }
    const fields = new Set(index.columns.map((c) => c.name));
    const must: unknown[] = [];
    if (request.query.trim()) {
      must.push({ query_string: { query: request.query, default_operator: 'AND', lenient: true } });
    }
    for (const [field, value] of Object.entries(request.filters ?? {})) {
      if (!fields.has(field))
        throw new AppError('BAD_REQUEST', `${field} is not a field of ${index.name}.`);
      must.push({ term: { [field]: value } });
    }
    if (request.sort && !fields.has(request.sort.field)) {
      throw new AppError('BAD_REQUEST', `${request.sort.field} is not a field of ${index.name}.`);
    }
    const body = {
      from: request.from,
      size: request.size,
      track_total_hits: true,
      query: must.length ? { bool: { must } } : { match_all: {} },
      ...(request.sort
        ? { sort: [{ [request.sort.field]: { order: request.sort.direction } }] }
        : {}),
    };
    const path = `/${encodeURIComponent(index.name)}/_search`;
    const { response, durationMs } = await this.executor.executeElastic<SearchResponse>({
      executionId: randomUUID(),
      connectionId,
      method: 'POST',
      path,
      body,
    });
    const hits = response.hits?.hits ?? [];
    // Mapped fields first, in mapping order; anything only seen in documents after them.
    const order = index.columns
      .map((c) => c.name)
      .filter((n) => n !== '_id' && !n.endsWith('.keyword'));
    const { columns, rows } = hitRows(hits, order);
    const total = response.hits?.total;
    return {
      columns,
      rows,
      documents: hits.map((h) => h._source ?? {}),
      total: typeof total === 'number' ? total : (total?.value ?? hits.length),
      totalRelation: typeof total === 'object' && total?.relation === 'gte' ? 'gte' : 'eq',
      request: `POST ${path}\n${JSON.stringify(body, null, 2)}`,
      tookMs: response.took ?? 0,
      durationMs,
    };
  }
}
