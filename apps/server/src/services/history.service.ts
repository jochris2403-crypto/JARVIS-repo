import type {
  HistoryEntry,
  HistoryFilters,
  HistoryListResponse,
  HistoryRecord,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { HistoryStore } from '../storage/history-store.js';
import type { ConnectionService } from './connection.service.js';

const LITERAL = String.raw`(?:'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*")`;
const SECRET_PATTERNS = [
  // CREATE / ALTER USER … IDENTIFIED BY '…' | IDENTIFIED WITH plugin BY|AS '…'
  new RegExp(String.raw`(\bIDENTIFIED\s+(?:WITH\s+\S+\s+)?(?:BY|AS)\s+)${LITERAL}`, 'gi'),
  // SET PASSWORD [FOR user] = '…'
  new RegExp(String.raw`(\bSET\s+PASSWORD\b[^=;]*=\s*)${LITERAL}`, 'gi'),
  // PASSWORD('…')
  new RegExp(String.raw`(\bPASSWORD\s*\(\s*)${LITERAL}`, 'gi'),
  // Replication options: SOURCE_PASSWORD = '…', MASTER_PASSWORD = '…'
  new RegExp(String.raw`(\b\w*_PASSWORD\s*=\s*)${LITERAL}`, 'gi'),
];

/** Masks passwords written in account and replication statements before they are stored. */
export function redactSecrets(sql: string): string {
  return SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, "$1'***'"), sql);
}

/**
 * Query history use-cases. The web app records each run it starts from the Query
 * Builder (it alone knows the visual builder state, and it can tell a user's run
 * from a Live poll or a Data Explorer page load, which also use the query endpoints).
 */
export class HistoryService {
  constructor(
    private readonly store: HistoryStore,
    private readonly connections: ConnectionService,
  ) {}

  record(entry: HistoryRecord): HistoryEntry {
    const connection = this.connections.list().find((c) => c.id === entry.connectionId);
    if (!connection) throw AppError.notFound('Connection not found');
    // Visual-mode state only; an SQL entry never carries one. The engine comes from the
    // connection, not the client, so a query is never reopened as another engine's.
    return this.store.append({
      ...entry,
      engine: connection.engine,
      sql: redactSecrets(entry.sql),
      builder: entry.mode === 'visual' ? entry.builder : null,
    });
  }

  list(filters: HistoryFilters): HistoryListResponse {
    const { connectionId, database, status, mode, search, limit } = filters;
    const needle = search?.trim().toLowerCase();
    const matches = this.store
      .list()
      .filter(
        (e) =>
          (!connectionId || e.connectionId === connectionId) &&
          (!database || e.database === database) &&
          (!status || e.status === status) &&
          (!mode || e.mode === mode) &&
          (!needle ||
            e.sql.toLowerCase().includes(needle) ||
            e.database.toLowerCase().includes(needle) ||
            (e.errorMessage?.toLowerCase().includes(needle) ?? false)),
      );
    const entries: HistoryEntry[] = [];
    for (let i = matches.length - 1; i >= 0 && entries.length < limit; i--) {
      entries.push(matches[i]!);
    }
    return { entries, total: matches.length };
  }

  delete(id: string): void {
    this.store.delete(id);
  }

  clear(connectionId?: string): number {
    return this.store.clear(connectionId);
  }
}
