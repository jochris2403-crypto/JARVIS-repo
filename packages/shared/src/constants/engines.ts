import type { WorkspaceId } from './workspaces.js';

/**
 * The database engines V.E.R.O.N.I.C.A. connects to. Each saved connection has one;
 * connections saved before engines existed are MySQL.
 */
export const DATABASE_ENGINES = [
  'mysql',
  'postgres',
  'cassandra',
  'clickhouse',
  'elasticsearch',
] as const;
export type DatabaseEngine = (typeof DATABASE_ENGINES)[number];

export interface EngineDefinition {
  id: DatabaseEngine;
  label: string;
  description: string;
  defaultPort: number;
  defaultUser: string;
  /** What the database picker lists: MySQL databases, PostgreSQL schemas, Cassandra keyspaces. */
  databaseNoun: string;
  databaseNounPlural: string;
  /** What one table holds and what it is made of: "table"/"row"/"column" on SQL engines, "index"/"document"/"field" on Elasticsearch. */
  tableNoun: string;
  tableNounPlural: string;
  rowNoun: string;
  rowNounPlural: string;
  columnNoun: string;
  columnNounPlural: string;
  /** The query language typed in the editor. */
  language: 'SQL' | 'CQL' | 'ES|QL';
  /** The Workshop's Browse mode name ("Browse"; "Discover" on Elasticsearch, as in Kibana). */
  browseLabel: string;
  /**
   * Tab names that differ from the defaults on this engine, with the Stark theme on
   * (`stark`) and off (`plain`).
   */
  tabLabels?: Partial<Record<WorkspaceId, { stark: string; plain: string }>>;
  /**
   * Create, alter, rename, truncate and drop from forms (Schematics actions, table structure
   * editing, the top-bar database manager). Without it those are written in the editor.
   */
  ddlTools: boolean;
  /** Stored procedures, functions and triggers exist on this engine. */
  routines: boolean;
  /** The workspaces this engine offers, in tab order. */
  workspaces: readonly WorkspaceId[];
  /** Build queries visually (joins, aggregates…); otherwise the Workshop has Browse and the text editor only. */
  visualQuery: boolean;
  /** Add, edit and delete rows in the Workshop's Browse mode. */
  editRows: boolean;
  /** Export table data to CSV / JSON / SQL. */
  exportData: boolean;
  /** Paged browsing with filters, sorting and counts (Cassandra pages forward through partitions instead). */
  pagedData: boolean;
}

const SQL_NOUNS = {
  tableNoun: 'table',
  tableNounPlural: 'tables',
  rowNoun: 'row',
  rowNounPlural: 'rows',
  columnNoun: 'column',
  columnNounPlural: 'columns',
} as const;

export const ENGINES: Record<DatabaseEngine, EngineDefinition> = {
  mysql: {
    id: 'mysql',
    label: 'MySQL',
    description: 'MySQL 5.7+ and MariaDB 10.2+',
    defaultPort: 3306,
    defaultUser: 'root',
    databaseNoun: 'database',
    databaseNounPlural: 'databases',
    ...SQL_NOUNS,
    language: 'SQL',
    browseLabel: 'Browse',
    ddlTools: true,
    routines: true,
    workspaces: ['overview', 'schema', 'relationships', 'query'],
    visualQuery: true,
    editRows: true,
    exportData: true,
    pagedData: true,
  },
  postgres: {
    id: 'postgres',
    label: 'PostgreSQL',
    description: 'PostgreSQL 12+',
    defaultPort: 5432,
    defaultUser: 'postgres',
    databaseNoun: 'schema',
    databaseNounPlural: 'schemas',
    ...SQL_NOUNS,
    language: 'SQL',
    browseLabel: 'Browse',
    ddlTools: true,
    routines: true,
    workspaces: ['overview', 'schema', 'relationships', 'query'],
    visualQuery: true,
    editRows: true,
    exportData: true,
    pagedData: true,
  },
  cassandra: {
    id: 'cassandra',
    label: 'Cassandra',
    description: 'Apache Cassandra 3.11+, 4 and 5 (and compatible: ScyllaDB, DataStax)',
    defaultPort: 9042,
    defaultUser: 'cassandra',
    databaseNoun: 'keyspace',
    databaseNounPlural: 'keyspaces',
    ...SQL_NOUNS,
    language: 'CQL',
    browseLabel: 'Browse',
    ddlTools: true,
    routines: false,
    // No foreign keys, so no Holomap. The visual builder reads one table with CQL's
    // key and index rules (no joins). Schematics generates CQL DDL (tables, indexes,
    // views, types); keyspaces are managed from the top-bar picker.
    workspaces: ['overview', 'schema', 'query'],
    visualQuery: true,
    editRows: false,
    exportData: false,
    pagedData: false,
  },
  clickhouse: {
    id: 'clickhouse',
    label: 'ClickHouse',
    description: 'ClickHouse 23.8+ over its HTTP interface (and ClickHouse Cloud)',
    defaultPort: 8123,
    defaultUser: 'default',
    databaseNoun: 'database',
    databaseNounPlural: 'databases',
    ...SQL_NOUNS,
    language: 'SQL',
    browseLabel: 'Browse',
    // No foreign keys, so no Holomap. Browse and Build compile to SQL ClickHouse runs;
    // rows are not edited in place (ClickHouse changes data with ALTER … UPDATE mutations).
    // DDL is written in the SQL editor.
    workspaces: ['overview', 'schema', 'query'],
    visualQuery: true,
    editRows: false,
    exportData: false,
    pagedData: true,
    ddlTools: false,
    routines: false,
  },
  elasticsearch: {
    id: 'elasticsearch',
    label: 'Elasticsearch',
    description: 'Elasticsearch 8.11+ and 9 (and Elastic Cloud)',
    defaultPort: 9200,
    defaultUser: 'elastic',
    // One cluster holds the indices; aliases and data streams are listed beside them.
    databaseNoun: 'cluster',
    databaseNounPlural: 'clusters',
    tableNoun: 'index',
    tableNounPlural: 'indices',
    rowNoun: 'document',
    rowNounPlural: 'documents',
    columnNoun: 'field',
    columnNounPlural: 'fields',
    // The editor runs ES|QL, or a Kibana-console request (`GET /index/_search {…}`).
    language: 'ES|QL',
    browseLabel: 'Discover',
    tabLabels: {
      schema: { stark: 'Schematics', plain: 'Mappings' },
      query: { stark: 'Workshop', plain: 'Search' },
    },
    workspaces: ['overview', 'schema', 'query'],
    visualQuery: false,
    editRows: false,
    exportData: false,
    pagedData: true,
    ddlTools: false,
    routines: false,
  },
};

export function getEngine(engine: DatabaseEngine | undefined): EngineDefinition {
  return ENGINES[engine ?? 'mysql'];
}

export function engineHasWorkspace(engine: DatabaseEngine | undefined, id: WorkspaceId): boolean {
  return getEngine(engine).workspaces.includes(id);
}
