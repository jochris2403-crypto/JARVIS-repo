import {
  classifySql,
  maskSql,
  SQL_MAX_ROWS,
  trimSqlStatement,
  type SqlResult,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { QueryExecutor } from '../query/executor.js';
import type { ConnectionService } from './connection.service.js';

/**
 * Typed-SQL use-case: runs one statement the user wrote.
 *
 * Guards, in order: one statement at a time; no transaction control or session
 * settings (each statement runs on a fresh session that is thrown away); anything
 * that is not provably a read needs `confirmWrite` and a connection not marked
 * read-only. On read-only connections MySQL also enforces it (READ ONLY session).
 */
export class SqlService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly executor: QueryExecutor,
  ) {}

  async execute(input: {
    connectionId: string;
    database: string;
    sql: string;
    executionId: string;
    confirmWrite: boolean;
  }): Promise<SqlResult> {
    const readOnly = this.connections.isReadOnly(input.connectionId);
    const sql = trimSqlStatement(input.sql);
    const classification = classifySql(sql);
    const { statement } = classification;

    if (classification.kind === 'empty') {
      throw new AppError('BAD_REQUEST', 'There is no SQL statement to run.');
    }
    // Routine and trigger bodies legitimately contain semicolons.
    if (maskSql(sql).multiple && statement !== 'CREATE') {
      throw new AppError(
        'BAD_REQUEST',
        'Run one statement at a time: select the statement you want and run the selection.',
      );
    }
    if (classification.kind === 'unsupported') {
      throw new AppError('BAD_REQUEST', classification.reason ?? `${statement} is not supported.`);
    }
    if (classification.kind === 'write') {
      if (readOnly) {
        throw new AppError(
          'READ_ONLY',
          `This connection is read-only, so ${statement} statements are not allowed. Edit the connection to allow changes.`,
        );
      }
      if (!input.confirmWrite) {
        throw new AppError(
          'CONFIRMATION_REQUIRED',
          `${statement} changes the database and needs confirmation.`,
          { details: { statement, warnings: classification.warnings } },
        );
      }
    }

    try {
      const result = await this.executor.executeText({
        executionId: input.executionId,
        connectionId: input.connectionId,
        database: input.database,
        sql,
        readOnly,
        maxRows: SQL_MAX_ROWS,
      });
      if (result.kind === 'rows') {
        return { ...result, statement, rowCount: result.rows.length };
      }
      return { ...result, statement, schemaChanged: classification.changesSchema };
    } finally {
      // Even a failed or cancelled DDL statement may have changed something.
      if (classification.changesSchema) {
        this.connections.invalidateSchema(input.connectionId, input.database);
      }
    }
  }

  cancel(executionId: string): Promise<boolean> {
    return this.executor.cancel(executionId);
  }
}
