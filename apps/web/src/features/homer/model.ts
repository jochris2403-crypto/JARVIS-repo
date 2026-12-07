import type { RedisKeySummary, RedisReply } from '@jarvis/shared';

/** Prints a reply the way redis-cli does. */
export function formatReply(reply: RedisReply, indent = ''): string {
  switch (reply.kind) {
    case 'status':
      return reply.value;
    case 'error':
      return `(error) ${reply.value}`;
    case 'integer':
      return `(integer) ${reply.value}`;
    case 'nil':
      return '(nil)';
    case 'string':
      // Multi-line text (INFO, CLIENT LIST, LATENCY DOCTOR…) reads better as is, like redis-cli does.
      return indent === '' && reply.value.includes('\n')
        ? reply.value.replace(/\r\n/g, '\n').replace(/\n$/, '')
        : JSON.stringify(reply.value);
    case 'array': {
      if (reply.items.length === 0) return '(empty array)';
      const width = String(reply.items.length).length;
      return reply.items
        .map((item, i) => {
          const label = `${String(i + 1).padStart(width)}) `;
          const inner = formatReply(item, indent + ' '.repeat(label.length));
          return `${i === 0 ? '' : indent}${label}${inner}`;
        })
        .join('\n');
    }
  }
}

/** TTL in seconds → "no expiry", "45s", "3m 20s", "2h 5m", "4d 3h". */
export function formatTtl(ttl: number): string {
  if (ttl === -1) return 'no expiry';
  if (ttl < 0) return 'expired';
  if (ttl < 60) return `${ttl}s`;
  const d = Math.floor(ttl / 86400);
  const h = Math.floor((ttl % 86400) / 3600);
  const m = Math.floor((ttl % 3600) / 60);
  const s = ttl % 60;
  if (d > 0) return h ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m ? `${h}h ${m}m` : `${h}h`;
  return s ? `${m}m ${s}s` : `${m}m`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`;
}

export const TYPE_LABEL: Record<string, string> = {
  string: 'STRING',
  list: 'LIST',
  set: 'SET',
  zset: 'ZSET',
  hash: 'HASH',
  stream: 'STREAM',
  'ReJSON-RL': 'JSON',
};

/** Badge colour per type (token classes). */
export const TYPE_CLASS: Record<string, string> = {
  string: 'bg-accent-muted text-accent',
  list: 'bg-success-muted text-success',
  set: 'bg-warning-muted text-warning',
  zset: 'bg-danger-muted text-danger',
  hash: 'bg-surface-active text-fg',
  stream: 'bg-accent-muted text-fg-muted',
};

export interface KeyFolder {
  kind: 'folder';
  /** Full prefix including the trailing separator, e.g. `user:`. */
  prefix: string;
  name: string;
  count: number;
  children: KeyNode[];
}
export interface KeyLeaf {
  kind: 'key';
  name: string;
  key: RedisKeySummary;
}
export type KeyNode = KeyFolder | KeyLeaf;

/**
 * Groups keys into folders by a separator (`user:1:name` → user ▸ 1 ▸ name), folders
 * first, both sorted naturally. A folder with a single key is not created.
 */
export function buildKeyTree(keys: readonly RedisKeySummary[], separator = ':'): KeyNode[] {
  interface Draft {
    folders: Map<string, Draft>;
    leaves: KeyLeaf[];
    prefix: string;
    count: number;
  }
  const root: Draft = { folders: new Map(), leaves: [], prefix: '', count: 0 };
  for (const key of keys) {
    const parts = separator ? key.key.split(separator) : [key.key];
    let node = root;
    node.count++;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]!;
      let next = node.folders.get(part);
      if (!next) {
        next = {
          folders: new Map(),
          leaves: [],
          prefix: `${node.prefix}${part}${separator}`,
          count: 0,
        };
        node.folders.set(part, next);
      }
      next.count++;
      node = next;
    }
    node.leaves.push({ kind: 'key', name: parts.at(-1)!, key });
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const finish = (draft: Draft): KeyNode[] => {
    const folders: KeyNode[] = [...draft.folders.entries()]
      .sort(([a], [b]) => collator.compare(a, b))
      .flatMap(([name, child]): KeyNode[] => {
        // A lone key is clearer at its parent's level, shown with its full remaining name.
        if (child.count === 1 && child.folders.size === 0 && child.leaves.length === 1) {
          const leaf = child.leaves[0]!;
          return [{ kind: 'key', name: `${name}${separator}${leaf.name}`, key: leaf.key }];
        }
        return [
          {
            kind: 'folder',
            prefix: child.prefix,
            name,
            count: child.count,
            children: finish(child),
          },
        ];
      });
    const leaves = [...draft.leaves].sort((a, b) => collator.compare(a.name, b.name));
    return [
      ...folders.filter((n) => n.kind === 'folder'),
      ...[...folders.filter((n) => n.kind === 'key'), ...leaves].sort((a, b) =>
        collator.compare(a.name, b.name),
      ),
    ];
  };
  return finish(root);
}

/** Pretty JSON when the value is a JSON object or array; null otherwise. */
export function prettyJson(value: string): string | null {
  const t = value.trim();
  if (!(t.startsWith('{') || t.startsWith('['))) return null;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
}

/** Escapes a key for a SCAN MATCH glob, so the key matches only itself. */
export function globEscape(text: string): string {
  return text.replace(/[*?[\]\\]/g, (c) => `\\${c}`);
}

/** Seconds → "3d 4h", "2h 5m", "12m". */
export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m || 0}m`;
}

/** Hit rate from INFO stats, or null before any lookups. */
export function hitRate(stats: Record<string, string> | undefined): number | null {
  const hits = Number(stats?.keyspace_hits ?? 0);
  const misses = Number(stats?.keyspace_misses ?? 0);
  return hits + misses === 0 ? null : hits / (hits + misses);
}

export const numberField = (value: string): string | null =>
  value.trim() === '' || !Number.isFinite(Number(value)) ? 'Enter a number' : null;

export const positiveInt = (value: string): string | null =>
  /^\d+$/.test(value.trim()) && Number(value) >= 1 ? null : 'Enter whole seconds (1 or more)';

/** `field=value` per line, or a JSON object → fields. */
export function parseFields(text: string): Record<string, string> | null {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith('{')) {
    try {
      const obj = JSON.parse(t) as unknown;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      const out = Object.fromEntries(
        Object.entries(obj as Record<string, unknown>).map(([k, v]) => [
          k,
          typeof v === 'string' ? v : JSON.stringify(v),
        ]),
      );
      return Object.keys(out).length > 0 ? out : null;
    } catch {
      return null;
    }
  }
  const out: Record<string, string> = {};
  for (const line of t.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at <= 0) return null;
    out[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Completions for the command word being typed (the first word only). */
export function completions(line: string, names: readonly string[]): string[] {
  if (!/^\s*\S*$/.test(line)) return [];
  const word = line.trim().toUpperCase();
  if (!word) return [];
  return names.filter((n) => n.startsWith(word) && n !== word).slice(0, 8);
}

/** Search text → SCAN MATCH glob: globs are used as typed, plain text matches anywhere. */
export function toPattern(text: string): string {
  const t = text.trim();
  if (!t) return '*';
  return /[*?[]/.test(t) ? t : `*${globEscape(t)}*`;
}
