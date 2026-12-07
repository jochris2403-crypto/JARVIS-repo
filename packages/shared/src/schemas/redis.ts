import { z } from 'zod';

/**
 * H.O.M.E.R., the Redis module. Connections are saved on the server like MySQL
 * profiles; passwords are encrypted at rest and never sent back to the browser.
 */

export const REDIS_TYPES = [
  'string',
  'list',
  'set',
  'zset',
  'hash',
  'stream',
  'ReJSON-RL',
] as const;
/** `TYPE` reply; anything else (modules) is reported as is. */
export type RedisType = (typeof REDIS_TYPES)[number] | (string & {});

const name = z.string().trim().min(1, 'Give the connection a name').max(80);
const host = z
  .string()
  .trim()
  .min(1, 'Enter a host')
  .max(255)
  .regex(/^[A-Za-z0-9._:[\]-]+$/, 'Not a valid host name');

export const redisConnectionInputSchema = z.strictObject({
  name,
  host,
  port: z.coerce.number().int().min(1).max(65535).default(6379),
  /** ACL user (Redis 6+); empty for the default user. */
  username: z.string().max(200).default(''),
  /** Undefined keeps the saved password on update; '' removes it. */
  password: z.string().max(1000).optional(),
  /** Default logical database. */
  db: z.coerce.number().int().min(0).max(255).default(0),
  tls: z.boolean().default(false),
  /** Refuse every command that writes. */
  readOnly: z.boolean().default(false),
  connectTimeoutMs: z.coerce.number().int().min(500).max(60_000).default(8000),
});
export type RedisConnectionInput = z.input<typeof redisConnectionInputSchema>;

export const redisConnectionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  host: z.string(),
  port: z.number(),
  username: z.string(),
  hasPassword: z.boolean(),
  db: z.number(),
  tls: z.boolean(),
  readOnly: z.boolean(),
  connectTimeoutMs: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RedisConnection = z.infer<typeof redisConnectionSchema>;

export const redisTestResultSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  mode: z.string(),
  latencyMs: z.number(),
});
export type RedisTestResult = z.infer<typeof redisTestResultSchema>;

/** Databases with keys, from `INFO keyspace`, plus how many the server has. */
export const redisDatabasesSchema = z.object({
  count: z.number().int(),
  databases: z.array(z.object({ index: z.number().int(), keys: z.number(), expires: z.number() })),
});
export type RedisDatabases = z.infer<typeof redisDatabasesSchema>;

export const redisScanQuerySchema = z.object({
  db: z.coerce.number().int().min(0).max(255).default(0),
  /** A `SCAN MATCH` glob. */
  pattern: z.string().max(1000).default('*'),
  cursor: z.string().regex(/^\d+$/).default('0'),
  /** Keys to collect before returning (SCAN is called as often as needed). */
  count: z.coerce.number().int().min(1).max(5000).default(500),
  type: z.string().max(40).optional(),
});
export type RedisScanQuery = z.input<typeof redisScanQuerySchema>;

export const redisKeySummarySchema = z.object({
  key: z.string(),
  type: z.string(),
  /** Seconds; -1 = no expiry. */
  ttl: z.number(),
});
export type RedisKeySummary = z.infer<typeof redisKeySummarySchema>;

export const redisScanResultSchema = z.object({
  /** '0' when the whole keyspace has been scanned. */
  cursor: z.string(),
  keys: z.array(redisKeySummarySchema),
  /** Keys in the database (DBSIZE), for "n of m". */
  total: z.number(),
});
export type RedisScanResult = z.infer<typeof redisScanResultSchema>;

export const redisKeyQuerySchema = z.object({
  db: z.coerce.number().int().min(0).max(255).default(0),
  key: z.string().min(1).max(100_000),
  /** For lists, sets, sorted sets, hashes and streams: where to start, and how many. */
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
});
export type RedisKeyQuery = z.input<typeof redisKeyQuerySchema>;

const redisValueSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('string'), value: z.string(), binary: z.boolean() }),
  z.object({ type: z.literal('list'), items: z.array(z.string()) }),
  z.object({ type: z.literal('set'), members: z.array(z.string()) }),
  z.object({
    type: z.literal('zset'),
    members: z.array(z.object({ member: z.string(), score: z.number() })),
  }),
  z.object({
    type: z.literal('hash'),
    fields: z.array(z.object({ field: z.string(), value: z.string() })),
  }),
  z.object({
    type: z.literal('stream'),
    entries: z.array(z.object({ id: z.string(), fields: z.record(z.string(), z.string()) })),
  }),
  /** RedisJSON and other module types: shown as the reply of their own read command, or not at all. */
  z.object({ type: z.literal('other'), redisType: z.string(), value: z.string().nullable() }),
]);
export type RedisValue = z.infer<typeof redisValueSchema>;

export const redisKeyDetailSchema = z.object({
  key: z.string(),
  type: z.string(),
  ttl: z.number(),
  /** `OBJECT ENCODING`, when available. */
  encoding: z.string().nullable(),
  /** `MEMORY USAGE` in bytes, when available. */
  memory: z.number().nullable(),
  /** Length of the value: string bytes, list/set/zset/hash/stream entries. */
  length: z.number(),
  offset: z.number(),
  value: redisValueSchema,
});
export type RedisKeyDetail = z.infer<typeof redisKeyDetailSchema>;

const keyRef = { db: z.number().int().min(0).max(255), key: z.string().min(1).max(100_000) };
const member = z.string().max(10_000_000);

/**
 * The types a new key can have: Redis's own, RedisJSON documents (needs the module),
 * and geospatial indexes and HyperLogLogs, which Redis stores as a sorted set and a string.
 */
export const REDIS_CREATE_TYPES = [
  'string',
  'hash',
  'list',
  'set',
  'zset',
  'stream',
  'json',
  'geo',
  'hyperloglog',
] as const;
export type RedisCreateType = (typeof REDIS_CREATE_TYPES)[number];

/** Every edit H.O.M.E.R. can make, as one validated union (one endpoint, one audit point). */
export const redisEditSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    ...keyRef,
    type: z.enum(REDIS_CREATE_TYPES),
    /**
     * string: the value; json: the JSON document; list/set/hyperloglog: one item (or `items`);
     * hash/stream: value of `field`; zset: member with `score` (or `members`).
     */
    value: member,
    field: z.string().max(100_000).optional(),
    /** hash/stream: every field of the new hash or first stream entry (instead of `field`/`value`). */
    fields: z.record(z.string(), z.string()).optional(),
    score: z.number().optional(),
    /** list (in order), set, hyperloglog: every item (instead of `value`). */
    items: z.array(member).min(1).max(100_000).optional(),
    /** zset: every member with its score (instead of `value`/`score`). */
    members: z
      .array(z.object({ member, score: z.number() }))
      .min(1)
      .max(100_000)
      .optional(),
    /** geo: every place, longitude and latitude in degrees. */
    points: z
      .array(
        z.object({
          member,
          longitude: z.number().min(-180).max(180),
          // The range Redis can store (Web Mercator).
          latitude: z.number().min(-85.05112878).max(85.05112878),
        }),
      )
      .min(1)
      .max(100_000)
      .optional(),
    ttl: z.number().int().min(1).optional(),
  }),
  z.strictObject({
    op: z.literal('setString'),
    ...keyRef,
    value: member,
    keepTtl: z.boolean().default(true),
  }),
  z.strictObject({
    op: z.literal('delete'),
    db: keyRef.db,
    keys: z.array(keyRef.key).min(1).max(10_000),
  }),
  z.strictObject({ op: z.literal('rename'), ...keyRef, newKey: keyRef.key }),
  /** Seconds; null removes the expiry (PERSIST). */
  z.strictObject({ op: z.literal('expire'), ...keyRef, ttl: z.number().int().min(1).nullable() }),
  z.strictObject({
    op: z.literal('hashSet'),
    ...keyRef,
    field: z.string().max(100_000),
    value: member,
    oldField: z.string().max(100_000).optional(),
  }),
  z.strictObject({
    op: z.literal('hashDelete'),
    ...keyRef,
    fields: z.array(z.string().max(100_000)).min(1),
  }),
  z.strictObject({
    op: z.literal('listPush'),
    ...keyRef,
    value: member,
    end: z.enum(['head', 'tail']).default('tail'),
  }),
  z.strictObject({ op: z.literal('listSet'), ...keyRef, index: z.number().int(), value: member }),
  /** Removes the item at `index` (if it still holds `value`). */
  z.strictObject({
    op: z.literal('listRemove'),
    ...keyRef,
    index: z.number().int(),
    value: member,
  }),
  z.strictObject({ op: z.literal('setAdd'), ...keyRef, members: z.array(member).min(1) }),
  z.strictObject({ op: z.literal('setRemove'), ...keyRef, members: z.array(member).min(1) }),
  z.strictObject({
    op: z.literal('zsetAdd'),
    ...keyRef,
    member,
    score: z.number(),
    oldMember: member.optional(),
  }),
  z.strictObject({ op: z.literal('zsetRemove'), ...keyRef, members: z.array(member).min(1) }),
  z.strictObject({
    op: z.literal('streamAdd'),
    ...keyRef,
    fields: z.record(z.string(), z.string()),
  }),
  z.strictObject({
    op: z.literal('streamDelete'),
    ...keyRef,
    ids: z.array(z.string().max(64)).min(1),
  }),
]);
export type RedisEdit = z.input<typeof redisEditSchema>;

export const redisEditResultSchema = z.object({ ok: z.literal(true), affected: z.number() });
export type RedisEditResult = z.infer<typeof redisEditResultSchema>;

export const redisCommandInputSchema = z.strictObject({
  db: z.number().int().min(0).max(255).default(0),
  /** One command line as typed, e.g. `HSET user:1 name "Tony Stark"`. */
  command: z.string().trim().min(1).max(1_000_000),
  /** Set after the user confirmed a dangerous command (FLUSHALL, KEYS…). */
  confirmed: z.boolean().default(false),
});
export type RedisCommandInput = z.input<typeof redisCommandInputSchema>;

/** A Redis reply, as JSON. */
export type RedisReply =
  | { kind: 'status'; value: string }
  | { kind: 'error'; value: string }
  | { kind: 'integer'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'nil' }
  | { kind: 'array'; items: RedisReply[] };

export const redisReplySchema: z.ZodType<RedisReply> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('status'), value: z.string() }),
    z.object({ kind: z.literal('error'), value: z.string() }),
    z.object({ kind: z.literal('integer'), value: z.number() }),
    z.object({ kind: z.literal('string'), value: z.string() }),
    z.object({ kind: z.literal('nil') }),
    z.object({ kind: z.literal('array'), items: z.array(redisReplySchema) }),
  ]),
);

export const redisCommandResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    reply: redisReplySchema,
    durationMs: z.number(),
    db: z.number(),
  }),
  /** The command needs confirmation; nothing was run. */
  z.object({ status: z.literal('confirm'), reason: z.string() }),
]);
export type RedisCommandResult = z.infer<typeof redisCommandResultSchema>;

export const redisInfoSchema = z.object({
  /** `INFO` sections, each a map of fields. */
  sections: z.record(z.string(), z.record(z.string(), z.string())),
  databases: redisDatabasesSchema,
});
export type RedisInfo = z.infer<typeof redisInfoSchema>;

export const redisSlowlogEntrySchema = z.object({
  id: z.number(),
  timestamp: z.number(),
  durationMicros: z.number(),
  command: z.array(z.string()),
  client: z.string(),
});
export type RedisSlowlogEntry = z.infer<typeof redisSlowlogEntrySchema>;
