import { z } from 'zod';

/*
 * Server- and database-level facts for the Overview dashboard that the schema
 * itself does not carry. Every value is read from MySQL; anything the account may
 * not read is left out (null or absent) and its section named in `unavailable`.
 */

/** Global status counters requested, when the account can read them. */
export const OVERVIEW_STATUS_VARIABLES = [
  'Uptime',
  'Threads_connected',
  'Threads_running',
  'Max_used_connections',
  'Connections',
  'Aborted_connects',
  'Questions',
  'Slow_queries',
  'Bytes_received',
  'Bytes_sent',
  'Open_tables',
] as const;

/** Server settings shown beside the counters. */
export const OVERVIEW_SERVER_VARIABLES = [
  'max_connections',
  'default_storage_engine',
  'character_set_server',
  'collation_server',
  'innodb_buffer_pool_size',
  'time_zone',
  'sql_mode',
] as const;

export const OVERVIEW_SECTIONS = [
  'server',
  'status',
  'variables',
  'sizes',
  'collations',
  'events',
] as const;
export type OverviewSection = (typeof OVERVIEW_SECTIONS)[number];

const nameValueSchema = z.object({ name: z.string(), value: z.string() });

export const databaseOverviewSchema = z.object({
  database: z.string(),
  server: z.object({
    version: z.string().nullable(),
    /** e.g. `MySQL Community Server - GPL`. */
    versionComment: z.string().nullable(),
    uptimeSeconds: z.number().nullable(),
  }),
  /** The database's defaults. */
  charset: z.string().nullable(),
  collation: z.string().nullable(),
  /** Totals from information_schema.TABLES (null when not readable). */
  sizes: z
    .object({
      dataBytes: z.number(),
      indexBytes: z.number(),
      /** Allocated but unused space (Data_free). */
      freeBytes: z.number(),
    })
    .nullable(),
  /** Column collations in use, most-used first (text columns only). */
  columnCollations: z.array(z.object({ collation: z.string(), columns: z.number() })),
  /** Scheduled events in this database; null when not readable. */
  eventCount: z.number().nullable(),
  /** Values of {@link OVERVIEW_STATUS_VARIABLES} the account can read. */
  status: z.array(nameValueSchema),
  /** Values of {@link OVERVIEW_SERVER_VARIABLES} the account can read. */
  variables: z.array(nameValueSchema),
  /** Sections that could not be read (privileges or server version). */
  unavailable: z.array(z.enum(OVERVIEW_SECTIONS)),
  loadedAt: z.string(),
});
export type DatabaseOverview = z.infer<typeof databaseOverviewSchema>;
