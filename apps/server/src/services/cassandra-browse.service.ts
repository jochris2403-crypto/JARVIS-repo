import {
  cassandraBrowseRequestSchema,
  type CassandraBrowseRequest,
  type CassandraBrowseResponse,
} from '@jarvis/shared';
import { cassandraRows, cqlQuote, toCassandraQueryError, toCqlValue } from '../db/cassandra.js';
import type { ConnectionManager } from '../db/connection-manager.js';
import { AppError } from '../errors/app-error.js';
import type { ConnectionService } from './connection.service.js';

const TIMEOUT_MS = 30_000;

/**
 * The Data Explorer for Cassandra: reads a table forward page by page (Cassandra
 * cannot skip to page N or count rows cheaply). With every partition-key column given,
 * reads just that partition. Read-only; names come from the introspected keyspace.
 */
export class CassandraBrowseService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
  ) {}

  async browse(
    connectionId: string,
    keyspace: string,
    input: CassandraBrowseRequest,
  ): Promise<CassandraBrowseResponse> {
    const request = cassandraBrowseRequestSchema.parse(input);
    const client = this.manager.getCassandra(connectionId);
    const schema = await this.connections.cachedSchema(connectionId, keyspace);
    const table = schema.tables.find((t) => t.name === request.table);
    if (!table) throw AppError.notFound(`No table named "${request.table}" in ${keyspace}`);

    const partition = table.columns.filter((c) => c.extra === 'PARTITION KEY');
    const filters = Object.entries(request.partitionKey ?? {}).filter(([, v]) => v.trim() !== '');
    const params: unknown[] = [];
    let where = '';
    if (filters.length > 0) {
      const missing = partition.filter((c) => !filters.some(([name]) => name === c.name));
      if (missing.length > 0) {
        throw new AppError(
          'BAD_REQUEST',
          `Give every partition-key column to read one partition (missing: ${missing.map((c) => c.name).join(', ')}).`,
        );
      }
      const parts = filters.map(([name, raw]) => {
        const column = partition.find((c) => c.name === name);
        if (!column)
          throw new AppError(
            'BAD_REQUEST',
            `${name} is not a partition-key column of ${table.name}.`,
          );
        params.push(toCqlValue(column.columnType, raw, column.name));
        return `${cqlQuote(column.name)} = ?`;
      });
      where = ` WHERE ${parts.join(' AND ')}`;
    }
    const columns = table.columns.map((c) => cqlQuote(c.name)).join(', ');
    const cql = `SELECT ${columns} FROM ${cqlQuote(keyspace)}.${cqlQuote(table.name)}${where}`;

    const started = performance.now();
    try {
      const result = await client.execute(cql, params, {
        prepare: true,
        fetchSize: request.pageSize,
        pageState: request.pageState || undefined,
        readTimeout: TIMEOUT_MS,
      });
      const { columns: resultColumns, rows } = cassandraRows(result);
      return {
        columns: resultColumns,
        rows,
        pageState: result.pageState ?? null,
        cql,
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      throw toCassandraQueryError(error);
    }
  }
}
