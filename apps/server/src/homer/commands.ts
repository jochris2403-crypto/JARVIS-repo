import commands from '@ioredis/commands';
import type { RedisReply } from '@jarvis/shared';

/**
 * Splits a command line the way redis-cli does: whitespace separates arguments;
 * "double quotes" understand \n \r \t \b \a \\ \" and \xHH; 'single quotes' only \'.
 * Arguments are bytes: text is UTF-8, and \xHH is exactly that byte.
 */
export function parseCommandBytes(line: string): Buffer[] {
  const args: Buffer[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && /\s/.test(line[i]!)) i++;
    if (i >= n) break;
    const parts: Buffer[] = [];
    let text = '';
    const flush = () => {
      if (text) parts.push(Buffer.from(text, 'utf8'));
      text = '';
    };
    let quoted: '"' | "'" | null = null;
    let started = false;
    let done = false;
    while (i < n && !done) {
      const c = line[i]!;
      if (quoted === '"') {
        if (c === '\\' && i + 1 < n) {
          const e = line[i + 1]!;
          if (e === 'x' && /^[0-9a-fA-F]{2}$/.test(line.slice(i + 2, i + 4))) {
            flush();
            parts.push(Buffer.from([parseInt(line.slice(i + 2, i + 4), 16)]));
            i += 4;
            continue;
          }
          const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' };
          text += map[e] ?? e;
          i += 2;
          continue;
        }
        if (c === '"') {
          quoted = null;
          i++;
          // A closing quote must end the argument.
          if (i < n && !/\s/.test(line[i]!))
            throw new Error('Closing quote must be followed by a space');
          done = true;
          continue;
        }
        text += c;
        i++;
      } else if (quoted === "'") {
        if (c === '\\' && line[i + 1] === "'") {
          text += "'";
          i += 2;
          continue;
        }
        if (c === "'") {
          quoted = null;
          i++;
          if (i < n && !/\s/.test(line[i]!))
            throw new Error('Closing quote must be followed by a space');
          done = true;
          continue;
        }
        text += c;
        i++;
      } else {
        if (/\s/.test(c)) {
          done = true;
          continue;
        }
        if ((c === '"' || c === "'") && !started) {
          quoted = c;
          started = true;
          i++;
          continue;
        }
        started = true;
        text += c;
        i++;
      }
    }
    if (quoted) throw new Error('Unbalanced quotes');
    flush();
    args.push(Buffer.concat(parts));
  }
  return args;
}

/** The same split, as text (for command names and display). */
export function parseCommandLine(line: string): string[] {
  return parseCommandBytes(line).map((b) => b.toString('utf8'));
}

/** Quotes an argument for display so that `parseCommandLine` reads it back unchanged. */
export function quoteArg(arg: string): string {
  if (arg !== '' && /^[^\s"'\\]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

/** Turns what ioredis returns into a JSON-safe reply tree. */
export function toReply(value: unknown): RedisReply {
  if (value === null || value === undefined) return { kind: 'nil' };
  if (typeof value === 'number') return { kind: 'integer', value };
  if (typeof value === 'bigint') return { kind: 'integer', value: Number(value) };
  if (typeof value === 'string') {
    return STATUS_REPLIES.has(value) ? { kind: 'status', value } : { kind: 'string', value };
  }
  if (Buffer.isBuffer(value)) {
    const text = displayBytes(value).text;
    return STATUS_REPLIES.has(text)
      ? { kind: 'status', value: text }
      : { kind: 'string', value: text };
  }
  if (value instanceof Error) return { kind: 'error', value: value.message };
  if (Array.isArray(value)) return { kind: 'array', items: value.map(toReply) };
  return { kind: 'string', value: String(value) };
}

const STATUS_REPLIES = new Set(['OK', 'PONG', 'QUEUED']);

/**
 * Bytes as text. Valid UTF-8 without control characters is returned as is; anything
 * else is escaped like redis-cli (`\x00`) and flagged binary.
 */
export function displayBytes(bytes: Buffer): { text: string; binary: boolean } {
  const text = bytes.toString('utf8');
  const valid = Buffer.from(text, 'utf8').equals(bytes);
  // eslint-disable-next-line no-control-regex -- control characters are what we are looking for
  if (valid && !/[\x00-\x08\x0e-\x1f\x7f]/.test(text)) return { text, binary: false };
  let out = '';
  for (const b of bytes) {
    if (b === 0x5c) out += '\\\\';
    else if (b >= 0x20 && b < 0x7f) out += String.fromCharCode(b);
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b === 0x09) out += '\\t';
    else out += `\\x${b.toString(16).padStart(2, '0')}`;
  }
  return { text: out, binary: true };
}

/** Commands the console cannot run on a shared connection: they change its state or block it. */
const REFUSED: Record<string, string> = {
  select: 'Switch databases with the database picker in the top bar.',
  monitor: 'MONITOR streams every command forever; it is not available in the console.',
  subscribe: 'Subscriptions keep the connection busy; they are not available in the console.',
  psubscribe: 'Subscriptions keep the connection busy; they are not available in the console.',
  ssubscribe: 'Subscriptions keep the connection busy; they are not available in the console.',
  unsubscribe: 'Subscriptions are not available in the console.',
  punsubscribe: 'Subscriptions are not available in the console.',
  sunsubscribe: 'Subscriptions are not available in the console.',
  multi:
    'Transactions span several commands; run them in one MULTI … EXEC script with EVAL instead.',
  exec: 'Transactions are not available in the console.',
  discard: 'Transactions are not available in the console.',
  watch: 'Transactions are not available in the console.',
  unwatch: 'Transactions are not available in the console.',
  hello: 'The protocol version of the shared connection cannot be changed.',
  reset: 'RESET would drop the shared connection state.',
  quit: 'The console has no session to quit.',
  auth: 'Credentials are part of the saved connection; edit it instead.',
  sync: 'Replication commands are not available in the console.',
  psync: 'Replication commands are not available in the console.',
  replconf: 'Replication commands are not available in the console.',
};

/** Commands that may destroy data or the server: run only after the user confirms. */
const DANGEROUS: Record<string, string> = {
  flushall: 'FLUSHALL deletes every key in every database.',
  flushdb: 'FLUSHDB deletes every key in this database.',
  shutdown: 'SHUTDOWN stops the Redis server.',
  keys: 'KEYS blocks the server while it walks the whole keyspace; on a large database prefer the Keys view (it uses SCAN).',
  debug: 'DEBUG can crash or freeze the server.',
  swapdb: 'SWAPDB swaps the contents of two databases.',
  migrate: 'MIGRATE moves keys to another server.',
  replicaof: 'REPLICAOF turns this server into a replica and discards its data.',
  slaveof: 'SLAVEOF turns this server into a replica and discards its data.',
  failover: 'FAILOVER hands the primary role to a replica.',
};
const DANGEROUS_SUBCOMMANDS: Record<string, Record<string, string>> = {
  config: {
    set: 'CONFIG SET changes the running server configuration.',
    rewrite: 'CONFIG REWRITE overwrites the server configuration file.',
    resetstat: 'CONFIG RESETSTAT clears the server statistics.',
  },
  script: { flush: 'SCRIPT FLUSH removes every cached Lua script.' },
  function: {
    flush: 'FUNCTION FLUSH deletes every library of functions.',
    delete: 'FUNCTION DELETE removes a library of functions.',
  },
  cluster: {
    reset: 'CLUSTER RESET resets this node.',
    failover: 'CLUSTER FAILOVER promotes a replica.',
  },
  acl: {
    deluser: 'ACL DELUSER deletes users.',
    setuser: 'ACL SETUSER changes a user’s permissions.',
  },
  client: {
    kill: 'CLIENT KILL closes other clients’ connections.',
    pause: 'CLIENT PAUSE stops serving clients.',
  },
};
/** Admin commands that change state without the "write" flag. */
const ADMIN_WRITES: Record<string, Set<string> | true> = {
  config: new Set(['set', 'rewrite', 'resetstat']),
  script: new Set(['flush', 'load', 'kill']),
  function: new Set(['flush', 'delete', 'load', 'restore', 'kill']),
  acl: new Set(['setuser', 'deluser', 'save', 'load', 'dryrun']),
  client: new Set(['kill', 'pause', 'setname', 'no-evict', 'no-touch', 'unpause']),
  cluster: true,
  slowlog: new Set(['reset']),
  latency: new Set(['reset']),
  memory: new Set(['purge']),
  module: true,
  shutdown: true,
  debug: true,
  save: true,
  bgsave: true,
  bgrewriteaof: true,
  replicaof: true,
  slaveof: true,
  failover: true,
};

export type CommandCheck =
  | { action: 'run' }
  | { action: 'refuse'; code: 'BAD_REQUEST' | 'READ_ONLY'; reason: string }
  | { action: 'confirm'; reason: string };

/** Decides whether a console command may run, given read-only mode and the user's confirmation. */
export function checkCommand(
  args: readonly string[],
  readOnly: boolean,
  confirmed: boolean,
): CommandCheck {
  const name = (args[0] ?? '').toLowerCase();
  const sub = (args[1] ?? '').toLowerCase();
  if (!name) return { action: 'refuse', code: 'BAD_REQUEST', reason: 'Type a command' };
  if (!commands.exists(name)) {
    // Module commands (JSON.GET, FT.SEARCH…) are not in the list; let the server judge them.
    if (!name.includes('.')) {
      return { action: 'refuse', code: 'BAD_REQUEST', reason: `Unknown command '${args[0]}'` };
    }
  }
  const refused = REFUSED[name];
  if (refused) return { action: 'refuse', code: 'BAD_REQUEST', reason: refused };
  const blocking = ['xread', 'xreadgroup'].includes(name)
    ? args.some((a) => a.toLowerCase() === 'block')
    : commands.exists(name) && commands.hasFlag(name, 'blocking');
  if (blocking) {
    return {
      action: 'refuse',
      code: 'BAD_REQUEST',
      reason: `${name.toUpperCase()} waits for data and would block the shared connection; use its non-blocking form.`,
    };
  }
  if (readOnly && isWrite(name, sub)) {
    return {
      action: 'refuse',
      code: 'READ_ONLY',
      reason: `This connection is read-only; ${name.toUpperCase()} would change data.`,
    };
  }
  const danger = DANGEROUS[name] ?? DANGEROUS_SUBCOMMANDS[name]?.[sub];
  if (danger && !confirmed) return { action: 'confirm', reason: danger };
  return { action: 'run' };
}

export function isWrite(name: string, sub = ''): boolean {
  const n = name.toLowerCase();
  const admin = ADMIN_WRITES[n];
  if (admin === true || admin?.has(sub.toLowerCase())) return true;
  // Scripts may write; module commands are unknown: treat both as writes.
  if (['eval', 'evalsha', 'fcall'].includes(n)) return true;
  if (!commands.exists(n)) return true;
  return commands.hasFlag(n, 'write');
}

/** Command names, for completion in the console. */
/** Every command name, upper-case and sorted (for the console's completion). */
export const COMMAND_NAMES: readonly string[] = commands.list.map((c) => c.toUpperCase()).sort();

/** Parses `INFO` output into sections of fields. */
export function parseInfo(text: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  let current = 'default';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      current = line.slice(1).trim().toLowerCase();
      sections[current] ??= {};
      continue;
    }
    const at = line.indexOf(':');
    if (at < 0) continue;
    (sections[current] ??= {})[line.slice(0, at)] = line.slice(at + 1);
  }
  return sections;
}

/** `db0:keys=5,expires=1,avg_ttl=0` → { index: 0, keys: 5, expires: 1 }. */
export function parseKeyspace(section: Record<string, string> | undefined) {
  return Object.entries(section ?? {})
    .map(([name, value]) => {
      const index = Number(/^db(\d+)$/.exec(name)?.[1] ?? NaN);
      const fields = Object.fromEntries(
        value.split(',').map((kv) => kv.split('=') as [string, string]),
      );
      return { index, keys: Number(fields.keys ?? 0), expires: Number(fields.expires ?? 0) };
    })
    .filter((d) => Number.isInteger(d.index))
    .sort((a, b) => a.index - b.index);
}
