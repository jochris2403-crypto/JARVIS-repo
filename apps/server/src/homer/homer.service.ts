import { Redis, type RedisOptions } from 'ioredis';
import {
  redisCommandInputSchema,
  redisConnectionInputSchema,
  redisEditSchema,
  redisKeyQuerySchema,
  redisScanQuerySchema,
  type RedisCommandInput,
  type RedisCommandResult,
  type RedisConnection,
  type RedisConnectionInput,
  type RedisDatabases,
  type RedisEdit,
  type RedisEditResult,
  type RedisInfo,
  type RedisKeyDetail,
  type RedisKeyQuery,
  type RedisScanQuery,
  type RedisScanResult,
  type RedisSlowlogEntry,
  type RedisTestResult,
  type RedisValue,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import type { SecretBox } from '../security/secret-box.js';
import {
  checkCommand,
  displayBytes,
  isWrite,
  parseCommandBytes,
  parseCommandLine,
  parseInfo,
  parseKeyspace,
  toReply,
} from './commands.js';
import { RedisStore } from './redis-store.js';

/** Close clients nobody has used for this long. */
const IDLE_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 30_000;
/** Strings larger than this are shown truncated. */
const MAX_STRING_BYTES = 5 * 1024 * 1024;

interface PooledClient {
  client: Redis;
  lastUsed: number;
}

type Settings = Omit<RedisConnection, 'id' | 'createdAt' | 'updatedAt' | 'hasPassword' | 'name'> & {
  password: string;
};

/**
 * H.O.M.E.R.: talks to saved Redis servers. One client per (connection, database),
 * created on first use and closed when idle, so a SELECT never leaks between views.
 */
export class HomerService {
  readonly store: RedisStore;
  private readonly clients = new Map<string, PooledClient>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    dataDir: string,
    secretBox: SecretBox,
    private readonly logger: Logger,
  ) {
    this.store = new RedisStore(dataDir, secretBox);
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  // ── Connections ──

  list(): RedisConnection[] {
    return this.store.list();
  }

  create(input: RedisConnectionInput): RedisConnection {
    return this.store.create(input);
  }

  async update(id: string, input: RedisConnectionInput): Promise<RedisConnection> {
    const updated = this.store.update(id, input);
    await this.drop(id);
    return updated;
  }

  async remove(id: string): Promise<void> {
    this.store.delete(id);
    await this.drop(id);
  }

  /** Tries settings before they are saved. `id` reuses a saved password when none is typed. */
  async test(raw: RedisConnectionInput, id?: string): Promise<RedisTestResult> {
    const input = redisConnectionInputSchema.parse(raw);
    const password = input.password ?? (id ? this.store.password(id) : '');
    const client = this.open({ ...input, password }, input.db);
    try {
      await this.connect(client);
      const started = performance.now();
      await this.guard(client.ping());
      const latencyMs = Math.round((performance.now() - started) * 100) / 100;
      const info = parseInfo(String(await this.guard(client.info('server'))));
      return {
        ok: true,
        version: info.server?.redis_version ?? info.server?.valkey_version ?? 'unknown',
        mode: info.server?.redis_mode ?? info.server?.server_mode ?? 'standalone',
        latencyMs,
      };
    } finally {
      client.disconnect();
    }
  }

  async databases(id: string): Promise<RedisDatabases> {
    const client = await this.client(id, this.store.get(id).db);
    const keyspace = parseKeyspace(
      parseInfo(String(await this.guard(client.info('keyspace')))).keyspace,
    );
    let count = 16;
    try {
      const reply = (await client.config('GET', 'databases')) as string[];
      count = Number(reply[1]) || count;
    } catch {
      // CONFIG is often disabled on managed Redis: show what the keyspace knows about.
      count = Math.max(count, (keyspace.at(-1)?.index ?? 0) + 1);
    }
    return { count, databases: keyspace };
  }

  // ── Keys ──

  async scan(id: string, raw: RedisScanQuery): Promise<RedisScanResult> {
    const query = redisScanQuerySchema.parse(raw);
    const client = await this.client(id, query.db);
    const found: string[] = [];
    let cursor = query.cursor;
    // SCAN may return few keys per call on a sparse match: keep going until enough, within reason.
    const deadline = Date.now() + 3000;
    do {
      const args: (string | number)[] = [cursor, 'MATCH', query.pattern || '*', 'COUNT', 1000];
      if (query.type) args.push('TYPE', query.type);
      const [next, keys] = (await this.guard(client.call('SCAN', ...args))) as [string, string[]];
      cursor = next;
      found.push(...keys);
    } while (cursor !== '0' && found.length < query.count && Date.now() < deadline);

    const pipeline = client.pipeline();
    for (const key of found) pipeline.type(key).pttl(key);
    const replies = (await this.guard(pipeline.exec())) ?? [];
    const keys = found.map((key, i) => {
      const type = replies[i * 2]?.[1];
      const pttl = replies[i * 2 + 1]?.[1];
      return { key, type: typeof type === 'string' ? type : 'none', ttl: toSeconds(Number(pttl)) };
    });
    const total = Number(await this.guard(client.dbsize()));
    return { cursor, keys: keys.filter((k) => k.type !== 'none'), total };
  }

  async key(id: string, raw: RedisKeyQuery): Promise<RedisKeyDetail> {
    const q = redisKeyQuerySchema.parse(raw);
    const client = await this.client(id, q.db);
    const { key, offset, limit } = q;
    const type = String(await this.guard(client.type(key)));
    if (type === 'none')
      throw AppError.notFound(`The key "${key}" does not exist (it may have expired)`);
    const ttl = toSeconds(Number(await client.pttl(key)));
    const encoding = await client.object('ENCODING', key).then(String, () => null);
    const memory = await client.call('MEMORY', 'USAGE', key).then(
      (v) => (v === null ? null : Number(v)),
      () => null,
    );

    let value: RedisValue;
    let length: number;
    switch (type) {
      case 'string': {
        length = Number(await client.strlen(key));
        const bytes =
          length > MAX_STRING_BYTES
            ? await client.getrangeBuffer(key, 0, MAX_STRING_BYTES - 1)
            : ((await client.getBuffer(key)) ?? Buffer.alloc(0));
        const shown = displayBytes(bytes);
        value = {
          type: 'string',
          value: shown.text,
          binary: shown.binary || length > MAX_STRING_BYTES,
        };
        break;
      }
      case 'list':
        length = Number(await client.llen(key));
        value = { type: 'list', items: await client.lrange(key, offset, offset + limit - 1) };
        break;
      case 'set': {
        length = Number(await client.scard(key));
        const members = await this.collect(
          (c) => client.sscan(key, c, 'COUNT', 1000),
          offset + limit,
        );
        value = { type: 'set', members: members.sort().slice(offset, offset + limit) };
        break;
      }
      case 'zset': {
        length = Number(await client.zcard(key));
        const flat = await client.zrange(
          key,
          String(offset),
          String(offset + limit - 1),
          'WITHSCORES',
        );
        const members = [];
        for (let i = 0; i < flat.length; i += 2)
          members.push({ member: flat[i]!, score: Number(flat[i + 1]) });
        value = { type: 'zset', members };
        break;
      }
      case 'hash': {
        length = Number(await client.hlen(key));
        const flat = await this.collect(
          (c) => client.hscan(key, c, 'COUNT', 1000),
          (offset + limit) * 2,
        );
        const fields = [];
        for (let i = 0; i < flat.length; i += 2)
          fields.push({ field: flat[i]!, value: flat[i + 1] ?? '' });
        fields.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
        value = { type: 'hash', fields: fields.slice(offset, offset + limit) };
        break;
      }
      case 'stream': {
        length = Number(await client.xlen(key));
        const raw = (await client.xrevrange(key, '+', '-', 'COUNT', offset + limit)) as [
          string,
          string[],
        ][];
        const entries = raw.slice(offset).map(([entryId, flat]) => {
          const fields: Record<string, string> = {};
          for (let i = 0; i < flat.length; i += 2) fields[flat[i]!] = flat[i + 1] ?? '';
          return { id: entryId, fields };
        });
        value = { type: 'stream', entries };
        break;
      }
      case 'ReJSON-RL': {
        const json = await client.call('JSON.GET', key).then(String, () => null);
        length = json?.length ?? 0;
        value = { type: 'other', redisType: type, value: json };
        break;
      }
      default:
        length = 0;
        value = { type: 'other', redisType: type, value: null };
    }
    return { key, type, ttl, encoding, memory, length, offset, value };
  }

  async edit(id: string, raw: RedisEdit): Promise<RedisEditResult> {
    const edit = redisEditSchema.parse(raw);
    const connection = this.store.get(id);
    if (connection.readOnly) throw new AppError('READ_ONLY', 'This Redis connection is read-only');
    const client = await this.client(id, edit.db);
    const affected = await this.guard(this.apply(client, edit));
    return { ok: true, affected };
  }

  private async apply(
    client: Redis,
    edit: ReturnType<typeof redisEditSchema.parse>,
  ): Promise<number> {
    const mustExist = async (key: string) => {
      if (!(await client.exists(key))) throw AppError.notFound(`The key "${key}" no longer exists`);
    };
    switch (edit.op) {
      case 'create': {
        if (await client.exists(edit.key))
          throw new AppError('CONFLICT', `The key "${edit.key}" already exists`);
        if (edit.type === 'json') return createJsonDocument(client, edit);
        const items = edit.items ?? [edit.value];
        const multi = client.multi();
        switch (edit.type) {
          case 'string':
            multi.set(edit.key, edit.value);
            break;
          case 'list':
            multi.rpush(edit.key, ...items);
            break;
          case 'set':
            multi.sadd(edit.key, ...items);
            break;
          case 'hyperloglog':
            multi.pfadd(edit.key, ...items);
            break;
          case 'zset': {
            const members = edit.members ?? [{ member: edit.value, score: edit.score ?? 0 }];
            multi.zadd(edit.key, ...members.flatMap((m) => [m.score, m.member]));
            break;
          }
          case 'geo':
            if (!edit.points?.length) {
              throw new AppError('VALIDATION_FAILED', 'Add at least one place to the geo index');
            }
            multi.geoadd(
              edit.key,
              ...edit.points.flatMap((p) => [p.longitude, p.latitude, p.member]),
            );
            break;
          case 'hash':
            multi.hset(edit.key, createFields(edit));
            break;
          case 'stream':
            multi.xadd(edit.key, '*', ...Object.entries(createFields(edit)).flat());
            break;
        }
        if (edit.ttl) multi.expire(edit.key, edit.ttl);
        const replies = (await multi.exec()) ?? [];
        // A command MULTI queued can still fail when it runs (a bad score, say).
        const failed = replies.find(([err]) => err);
        if (failed?.[0]) throw failed[0];
        return 1;
      }
      case 'setString':
        await mustExist(edit.key);
        if (edit.keepTtl) await client.set(edit.key, edit.value, 'KEEPTTL');
        else await client.set(edit.key, edit.value);
        return 1;
      case 'delete':
        // UNLINK frees memory in the background, so deleting a huge key does not block the server.
        return Number(await client.unlink(...edit.keys));
      case 'rename': {
        await mustExist(edit.key);
        const ok = await client.renamenx(edit.key, edit.newKey);
        if (!ok) throw new AppError('CONFLICT', `The key "${edit.newKey}" already exists`);
        return 1;
      }
      case 'expire':
        await mustExist(edit.key);
        return edit.ttl === null
          ? Number(await client.persist(edit.key))
          : Number(await client.expire(edit.key, edit.ttl));
      case 'hashSet': {
        await mustExist(edit.key);
        const multi = client.multi();
        if (edit.oldField !== undefined && edit.oldField !== edit.field) {
          if (await client.hexists(edit.key, edit.field)) {
            throw new AppError('CONFLICT', `The field "${edit.field}" already exists`);
          }
          multi.hdel(edit.key, edit.oldField);
        }
        multi.hset(edit.key, edit.field, edit.value);
        await multi.exec();
        return 1;
      }
      case 'hashDelete':
        return Number(await client.hdel(edit.key, ...edit.fields));
      case 'listPush':
        await mustExist(edit.key);
        return Number(
          edit.end === 'head'
            ? await client.lpush(edit.key, edit.value)
            : await client.rpush(edit.key, edit.value),
        );
      case 'listSet':
        await client.lset(edit.key, edit.index, edit.value);
        return 1;
      case 'listRemove': {
        const current = await client.lindex(edit.key, edit.index);
        if (current !== edit.value) {
          throw new AppError(
            'CONFLICT',
            'The list changed since it was loaded; reload it and try again',
          );
        }
        // Mark the exact item, then remove the mark: LREM alone would remove the first equal value.
        const mark = `__homer_deleted_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        await client.multi().lset(edit.key, edit.index, mark).lrem(edit.key, 1, mark).exec();
        return 1;
      }
      case 'setAdd':
        await mustExist(edit.key);
        return Number(await client.sadd(edit.key, ...edit.members));
      case 'setRemove':
        return Number(await client.srem(edit.key, ...edit.members));
      case 'zsetAdd': {
        await mustExist(edit.key);
        const multi = client.multi();
        if (edit.oldMember !== undefined && edit.oldMember !== edit.member)
          multi.zrem(edit.key, edit.oldMember);
        multi.zadd(edit.key, edit.score, edit.member);
        await multi.exec();
        return 1;
      }
      case 'zsetRemove':
        return Number(await client.zrem(edit.key, ...edit.members));
      case 'streamAdd': {
        await mustExist(edit.key);
        const flat = Object.entries(edit.fields).flat();
        if (flat.length === 0)
          throw new AppError('BAD_REQUEST', 'A stream entry needs at least one field');
        await client.xadd(edit.key, '*', ...flat);
        return 1;
      }
      case 'streamDelete':
        return Number(await client.xdel(edit.key, ...edit.ids));
    }
  }

  // ── Console ──

  async command(id: string, raw: RedisCommandInput): Promise<RedisCommandResult> {
    const input = redisCommandInputSchema.parse(raw);
    let bytes: Buffer[];
    try {
      bytes = parseCommandBytes(input.command);
    } catch (error) {
      throw new AppError('BAD_REQUEST', (error as Error).message);
    }
    const args = bytes.map((b) => b.toString('utf8'));
    const connection = this.store.get(id);
    const check = checkCommand(args, connection.readOnly, input.confirmed);
    if (check.action === 'refuse') throw new AppError(check.code, check.reason);
    if (check.action === 'confirm') return { status: 'confirm', reason: check.reason };
    const client = await this.client(id, input.db);
    const started = performance.now();
    let reply;
    try {
      reply = toReply(await client.callBuffer(args[0]!, ...bytes.slice(1)));
    } catch (error) {
      if (isConnectionError(error)) throw this.connectionError(error);
      // A Redis error reply is a result, not a failure of the console.
      reply = { kind: 'error' as const, value: (error as Error).message };
    }
    return {
      status: 'ok',
      reply,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      db: input.db,
    };
  }

  // ── Server ──

  async info(id: string): Promise<RedisInfo> {
    const client = await this.client(id, this.store.get(id).db);
    const sections = parseInfo(
      String(await this.guard(client.info('everything').catch(() => client.info()))),
    );
    return { sections, databases: await this.databases(id) };
  }

  async slowlog(id: string): Promise<RedisSlowlogEntry[]> {
    const client = await this.client(id, this.store.get(id).db);
    const raw = (await this.guard(client.call('SLOWLOG', 'GET', '128'))) as unknown[][];
    return raw.map((entry) => ({
      id: Number(entry[0]),
      timestamp: Number(entry[1]),
      durationMicros: Number(entry[2]),
      command: (entry[3] as unknown[]).map(String),
      client: String(entry[4] ?? ''),
    }));
  }

  /** Whether a command would change data (for the console's read-only hint). */
  isWrite(command: string): boolean {
    const [name = '', sub = ''] = parseCommandLine(command);
    return isWrite(name, sub);
  }

  async close(): Promise<void> {
    clearInterval(this.sweeper);
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(
      all.map(({ client }) => client.quit().catch(() => client.disconnect())),
    );
  }

  // ── Clients ──

  private async client(id: string, db: number): Promise<Redis> {
    const key = `${id}:${db}`;
    const pooled = this.clients.get(key);
    if (pooled && pooled.client.status !== 'end') {
      pooled.lastUsed = Date.now();
      return pooled.client;
    }
    const connection = this.store.get(id);
    const client = this.open({ ...connection, password: this.store.password(id) }, db);
    client.on('error', (error: Error) =>
      this.logger.debug('Redis client error', { id, db, error: error.message }),
    );
    try {
      await this.connect(client);
    } catch (error) {
      client.disconnect();
      throw error;
    }
    this.clients.set(key, { client, lastUsed: Date.now() });
    return client;
  }

  /** Connects, reporting the server's own reason (wrong password, TLS…) when it refuses. */
  private async connect(client: Redis): Promise<void> {
    try {
      await this.guard(client.connect());
    } catch (error) {
      const cause = lastErrors.get(client);
      if (cause && cause.message !== (error as Error).message) {
        await this.guard(Promise.reject(cause));
      }
      throw error;
    }
  }

  private open(settings: Settings, db: number): Redis {
    const options: RedisOptions = {
      host: settings.host,
      port: settings.port,
      username: settings.username || undefined,
      password: settings.password || undefined,
      db,
      connectTimeout: settings.connectTimeoutMs,
      commandTimeout: COMMAND_TIMEOUT_MS,
      lazyConnect: true,
      // Fail fast instead of queueing commands while the server is unreachable.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1000)),
      connectionName: 'stark-homer',
      ...(settings.tls ? { tls: { servername: settings.host } } : {}),
    };
    const client = new Redis(options);
    // Remember why the connection failed: the promise only says "Connection is closed".
    client.on('error', (error: Error) => lastErrors.set(client, error));
    return client;
  }

  private async drop(id: string): Promise<void> {
    const closing: Promise<unknown>[] = [];
    for (const [key, pooled] of this.clients) {
      if (!key.startsWith(`${id}:`)) continue;
      this.clients.delete(key);
      closing.push(pooled.client.quit().catch(() => pooled.client.disconnect()));
    }
    await Promise.allSettled(closing);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, pooled] of this.clients) {
      if (now - pooled.lastUsed < IDLE_MS) continue;
      this.clients.delete(key);
      pooled.client.quit().catch(() => pooled.client.disconnect());
    }
  }

  /** Calls `fn` with each SCAN-style cursor until `wanted` items are collected or the scan ends. */
  private async collect(
    fn: (cursor: string) => Promise<[string, string[]]>,
    wanted: number,
  ): Promise<string[]> {
    const out: string[] = [];
    let cursor = '0';
    do {
      const [next, items] = await fn(cursor);
      cursor = next;
      out.push(...items);
    } while (cursor !== '0' && out.length < wanted);
    return out;
  }

  /** Maps connection failures and Redis errors to messages the user can act on. */
  private async guard<T>(promise: Promise<T>): Promise<T> {
    try {
      return await promise;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isConnectionError(error)) throw this.connectionError(error);
      const message = (error as Error).message ?? String(error);
      if (/timed? ?out/i.test(message))
        throw new AppError('QUERY_TIMEOUT', `Redis did not answer in time: ${message}`);
      if (/^NOAUTH|WRONGPASS|invalid username-password/i.test(message)) {
        throw new AppError('DB_CONNECTION_FAILED', `Redis refused the credentials: ${message}`);
      }
      if (/^READONLY/.test(message)) throw new AppError('READ_ONLY', message);
      throw new AppError('DB_QUERY_FAILED', message);
    }
  }

  private connectionError(error: unknown): AppError {
    const err = error as NodeJS.ErrnoException;
    const reason =
      err.code === 'ECONNREFUSED'
        ? 'nothing is listening at that host and port'
        : err.code === 'ENOTFOUND'
          ? 'the host name does not resolve'
          : err.code === 'ETIMEDOUT' || /timeout/i.test(err.message)
            ? 'the connection timed out'
            : err.message;
    return new AppError('DB_CONNECTION_FAILED', `Cannot reach Redis: ${reason}`, { cause: error });
  }
}

const lastErrors = new WeakMap<Redis, Error>();

function isConnectionError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException;
  return (
    ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'EAI_AGAIN'].includes(
      err?.code ?? '',
    ) ||
    /Connection is closed|Stream isn't writeable|connect ETIMEDOUT|Reached the max retries/i.test(
      err?.message ?? '',
    )
  );
}

/** PTTL → seconds, keeping -1 (no expiry) and -2 (gone). */
function toSeconds(pttl: number): number {
  return pttl < 0 ? pttl : Math.ceil(pttl / 1000);
}

/** The fields of a new hash or first stream entry. */
async function createJsonDocument(
  client: Redis,
  edit: { key: string; value: string; ttl?: number },
): Promise<number> {
  try {
    JSON.parse(edit.value);
  } catch (error) {
    throw new AppError(
      'VALIDATION_FAILED',
      `The value is not valid JSON: ${(error as Error).message}`,
    );
  }
  try {
    await client.call('JSON.SET', edit.key, '$', edit.value, 'NX');
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    if (/unknown command/i.test(message)) {
      throw new AppError(
        'DB_QUERY_FAILED',
        'This Redis server has no RedisJSON module (JSON.SET is unknown). Use Redis Stack or load the module, or store the JSON as a string.',
      );
    }
    throw error;
  }
  if (edit.ttl) await client.expire(edit.key, edit.ttl);
  return 1;
}

function createFields(edit: { field?: string; value: string; fields?: Record<string, string> }) {
  return edit.fields && Object.keys(edit.fields).length > 0
    ? edit.fields
    : { [edit.field || 'field']: edit.value };
}
