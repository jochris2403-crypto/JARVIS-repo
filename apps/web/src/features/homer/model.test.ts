import { describe, expect, it } from 'vitest';
import { parseRedisForm } from './connection-form';
import {
  buildKeyTree,
  completions,
  formatReply,
  formatTtl,
  formatUptime,
  globEscape,
  hitRate,
  parseFields,
  prettyJson,
  toPattern,
} from './model';

const k = (key: string) => ({ key, type: 'string', ttl: -1 });

describe('homer model', () => {
  it('prints replies like redis-cli', () => {
    expect(formatReply({ kind: 'status', value: 'OK' })).toBe('OK');
    expect(formatReply({ kind: 'integer', value: 3 })).toBe('(integer) 3');
    expect(formatReply({ kind: 'nil' })).toBe('(nil)');
    expect(formatReply({ kind: 'string', value: 'a"b' })).toBe('"a\\"b"');
    expect(formatReply({ kind: 'array', items: [] })).toBe('(empty array)');
    expect(formatReply({ kind: 'string', value: '# Server\r\nredis_version:8\r\n' })).toBe(
      '# Server\nredis_version:8',
    );
    expect(
      formatReply({
        kind: 'array',
        items: [
          { kind: 'string', value: 'a' },
          { kind: 'array', items: [{ kind: 'integer', value: 1 }, { kind: 'nil' }] },
        ],
      }),
    ).toBe('1) "a"\n2) 1) (integer) 1\n   2) (nil)');
  });

  it('formats TTLs', () => {
    expect(formatTtl(-1)).toBe('no expiry');
    expect(formatTtl(45)).toBe('45s');
    expect(formatTtl(200)).toBe('3m 20s');
    expect(formatTtl(7500)).toBe('2h 5m');
    expect(formatTtl(3 * 86400 + 3600)).toBe('3d 1h');
  });

  it('groups keys into folders by separator', () => {
    const tree = buildKeyTree([
      k('user:2:name'),
      k('user:10:name'),
      k('user:2:mail'),
      k('app'),
      k('session:x'),
    ]);
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'folder:user',
      'key:app',
      'key:session:x',
    ]);
    const user = tree[0];
    if (user?.kind !== 'folder') throw new Error('expected a folder');
    expect(user.count).toBe(3);
    expect(user.prefix).toBe('user:');
    expect(user.children.map((n) => `${n.kind}:${n.name}`)).toEqual(['folder:2', 'key:10:name']);
  });

  it('pretty-prints JSON values and escapes globs', () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('plain')).toBeNull();
    expect(globEscape('a*b?[c]')).toBe('a\\*b\\?\\[c\\]');
  });
});

describe('homer helpers', () => {
  it('turns search text into a SCAN glob', () => {
    expect(toPattern('')).toBe('*');
    expect(toPattern('user:*')).toBe('user:*');
    expect(toPattern('a[b')).toBe('a[b');
    expect(toPattern('sess')).toBe('*sess*');
  });

  it('parses field lines and JSON objects', () => {
    expect(parseFields('a=1\nb=x=y')).toEqual({ a: '1', b: 'x=y' });
    expect(parseFields('{"a":1,"b":"two"}')).toEqual({ a: '1', b: 'two' });
    expect(parseFields('nonsense')).toBeNull();
    expect(parseFields('')).toBeNull();
  });

  it('completes the command word only', () => {
    const names = ['GET', 'GETDEL', 'GETEX', 'HGET', 'SET'];
    expect(completions('ge', names)).toEqual(['GET', 'GETDEL', 'GETEX']);
    expect(completions('get', names)).toEqual(['GETDEL', 'GETEX']);
    expect(completions('get key', names)).toEqual([]);
  });

  it('reads INFO numbers', () => {
    expect(formatUptime(90061)).toBe('1d 1h');
    expect(formatUptime(3700)).toBe('1h 1m');
    expect(hitRate({ keyspace_hits: '3', keyspace_misses: '1' })).toBe(0.75);
    expect(hitRate({})).toBeNull();
  });

  it('validates the connection form', () => {
    const base = {
      name: 'Cache',
      host: '127.0.0.1',
      port: '6380',
      username: '',
      password: 'pw',
      db: '2',
      tls: false,
      readOnly: true,
      timeoutSeconds: '5',
    };
    const ok = parseRedisForm(base, false);
    expect(ok).toEqual({
      ok: true,
      input: {
        name: 'Cache',
        host: '127.0.0.1',
        port: 6380,
        username: '',
        password: 'pw',
        db: 2,
        tls: false,
        readOnly: true,
        connectTimeoutMs: 5000,
      },
    });
    // Editing without touching the password keeps the saved one (no password key sent).
    const kept = parseRedisForm(base, true);
    expect(kept.ok && 'password' in kept.input).toBe(false);
    const bad = parseRedisForm({ ...base, host: 'bad host', port: '0', db: '300' }, false);
    expect(bad.ok ? {} : Object.keys(bad.errors).sort()).toEqual(['db', 'host', 'port']);
  });
});
