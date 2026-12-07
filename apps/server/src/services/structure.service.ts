import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type {
  DatabaseSchema,
  StructureApplyResult,
  StructureChange,
  StructurePreview,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import { planStructureChange, type ColumnCollation, type PlanContext } from '../query/ddl.js';
import type { ConnectionService } from './connection.service.js';

/** How long a structural change waits for other sessions to release the table. */
const LOCK_WAIT_SECONDS = 30;

/**
 * Structural changes (PROMPT.md §11): preview the generated DDL with an explanation,
 * then apply it on explicit confirmation.
 *
 * Applying re-reads the schema and plans again, so the statements that run are
 * generated from the database as it is now; when the client passes the statements
 * it reviewed, anything different is refused instead of run.
 */
export class StructureService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
  ) {}

  async preview(
    connectionId: string,
    database: string,
    change: StructureChange,
  ): Promise<StructurePreview> {
    this.assertNotCassandra(connectionId);
    const schema = await this.connections.cachedSchema(connectionId, database);
    return planStructureChange(change, schema, await this.context(connectionId, schema, change));
  }

  async apply(input: {
    connectionId: string;
    database: string;
    change: StructureChange;
    confirm: boolean;
    expectedStatements?: string[];
  }): Promise<StructureApplyResult> {
    const { connectionId, database, change } = input;
    if (this.connections.isReadOnly(connectionId)) {
      throw new AppError(
        'READ_ONLY',
        'This connection is read-only, so the table structure cannot be changed. Edit the connection to allow changes.',
      );
    }
    if (!input.confirm) {
      throw new AppError('CONFIRMATION_REQUIRED', 'Structural changes need explicit confirmation.');
    }

    this.assertNotCassandra(connectionId);
    // Plan from a fresh read, not the cache: the table may have changed since the preview.
    const schema = await this.connections.schema(connectionId, database);
    const plan = planStructureChange(
      change,
      schema,
      await this.context(connectionId, schema, change),
    );
    if (
      input.expectedStatements &&
      JSON.stringify(input.expectedStatements) !== JSON.stringify(plan.statements)
    ) {
      throw new AppError(
        'CONFLICT',
        'The table has changed since this preview, so the SQL would now be different. Review the new preview and apply again.',
        { details: { statements: plan.statements } },
      );
    }

    const pool = this.manager.getPool(connectionId);
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw toQueryError(error);
    }
    const started = performance.now();
    let warningCount = 0;
    let ran = 0;
    try {
      await this.prepareSession(connection);
      for (const statement of plan.statements) {
        const [header] = await connection.query<ResultSetHeader>(statement);
        warningCount += header.warningStatus ?? 0;
        ran++;
      }
    } catch (error) {
      const failure = toQueryError(error);
      if (ran > 0) {
        // DDL commits as it goes: say exactly how far it got.
        throw new AppError(
          failure.code,
          `${failure.message} (statement ${ran + 1} of ${plan.statements.length}; the earlier ones were applied).`,
          { details: failure.details, cause: error },
        );
      }
      throw failure;
    } finally {
      // Never returned to the pool: the session settings stay with this connection.
      connection.destroy();
      // Even a failed statement may have changed something.
      this.connections.invalidateSchema(connectionId, database);
    }

    return {
      statements: plan.statements,
      table: plan.table,
      warningCount,
      durationMs: Math.round(performance.now() - started),
    };
  }

  /**
   * These changes are MySQL DDL; Cassandra and PostgreSQL tables change through
   * Database Management's engine actions.
   */
  private assertNotCassandra(connectionId: string): void {
    if (this.connections.engine(connectionId) === 'postgres') {
      throw new AppError(
        'BAD_REQUEST',
        'These table changes are MySQL DDL. For PostgreSQL tables use the pg… actions of /manage/preview and /manage/apply (pgCreateTable, pgAddColumn, pgAlterColumn, pgDropColumn, pgSetPrimaryKey, pgAddUnique, pgAddCheck, pgAddForeignKey, pgDropConstraint, pgCreateIndex, pgDropIndex, pgRenameTable, pgDropTable…).',
      );
    }
    if (this.connections.engine(connectionId) === 'cassandra') {
      throw new AppError(
        'BAD_REQUEST',
        'These table changes are MySQL DDL. For Cassandra tables use the CQL table actions of /manage/preview and /manage/apply (createCqlTable, addCqlColumns, dropCqlColumns, renameCqlColumn, alterCqlTableOptions, dropCqlTable).',
      );
    }
  }

  /**
   * String literals are escaped with backslashes, so the session must not treat
   * backslash as an ordinary character; and a change should wait for locks for a
   * bounded time, not MySQL's default of a year.
   */
  private async prepareSession(connection: PoolConnection): Promise<void> {
    const [rows] = await connection.query<RowDataPacket[]>('SELECT @@SESSION.sql_mode AS mode');
    const mode = String(rows[0]?.mode ?? '');
    const modes = mode.split(',').filter((m) => m !== '' && m !== 'NO_BACKSLASH_ESCAPES');
    if (modes.join(',') !== mode) {
      await connection.query('SET SESSION sql_mode = ?', [modes.join(',')]);
    }
    await connection.query(`SET SESSION lock_wait_timeout = ${LOCK_WAIT_SECONDS}`);
  }

  /** For a column change: the column's current character set and collation, which MODIFY would otherwise reset. */
  private async context(
    connectionId: string,
    schema: DatabaseSchema,
    change: StructureChange,
  ): Promise<PlanContext> {
    if (change.kind !== 'modifyColumn') return {};
    const table =
      schema.tables.find((t) => t.name === change.table) ??
      schema.tables.find((t) => t.name.toLowerCase() === change.table.toLowerCase());
    if (!table) return {};
    let rows: RowDataPacket[];
    try {
      [rows] = await this.manager.getPool(connectionId).execute<RowDataPacket[]>(
        `SELECT COLUMN_NAME AS name, CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation
             FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [schema.database, table.name],
      );
    } catch (error) {
      throw toQueryError(error);
    }
    const columnCollations: Record<string, ColumnCollation> = {};
    for (const row of rows) {
      columnCollations[String(row.name)] = {
        charset: row.charset == null ? null : String(row.charset),
        collation: row.collation == null ? null : String(row.collation),
      };
    }
    return { columnCollations };
  }
}
