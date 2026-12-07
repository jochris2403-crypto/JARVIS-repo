import { describe, expect, it } from 'vitest';
import {
  checkCommand,
  displayBytes,
  parseCommandLine,
  parseInfo,
  parseKeyspace,
  quoteArg,
  toReply,
} from './commands.js';

describe('redis-cli style parsing', () => {
  it('splits arguments with both kinds of quotes and escapes', () => {
    expect(parseCommandLine('SET  key   value')).toEqual(['SET', 'key', 'value']);
    expect(parseCommandLine('HSET user:1 name "Tony Stark"')).toEqual([
      'HSET',
      'user:1',
      'name',
      'Tony Stark',
    ]);
    expect(parseCommandLine(`SET k "a\\n\\"b\\x41"`)).toEqual(['SET', 'k', 'a\n"bA']);
    expect(parseCommandLine(`SET k 'it\\'s \\n'`)).toEqual(['SET', 'k', "it's \\n"]);
    expect(parseCommandLine('SET k ""')).toEqual(['SET', 'k', '']);
    expect(() => parseCommandLine('SET k "open')).toThrow('Unbalanced');
    expect(() => parseCommandLine('SET k "a"b')).toThrow('followed by a space');
  });

  it('quotes arguments so they parse back unchanged', () => {
    for (const arg of ['plain', 'two words', '', 'q"uote', 'back\\slash', 'line\nbreak']) {
      expect(parseCommandLine(`SET ${quoteArg(arg)}`)).toEqual(['SET', arg]);
    }
  });
});

describe('console safety', () => {
  it('refuses commands that change or block the shared connection', () => {
    expect(checkCommand(['SELECT', '1'], false, false)).toMatchObject({ action: 'refuse' });
    expect(checkCommand(['SUBSCRIBE', 'x'], false, false)).toMatchObject({ action: 'refuse' });
    expect(checkCommand(['BLPOP', 'q', '0'], false, false)).toMatchObject({ action: 'refuse' });
    expect(checkCommand(['XREAD', 'BLOCK', '0', 'STREAMS', 's', '$'], false, false)).toMatchObject({
      action: 'refuse',
    });
    expect(checkCommand(['XREAD', 'STREAMS', 's', '0'], false, false)).toEqual({ action: 'run' });
    expect(checkCommand(['NOPE'], false, false)).toMatchObject({
      action: 'refuse',
      reason: "Unknown command 'NOPE'",
    });
  });

  it('asks before destructive commands', () => {
    expect(checkCommand(['FLUSHALL'], false, false)).toMatchObject({ action: 'confirm' });
    expect(checkCommand(['flushall'], false, true)).toEqual({ action: 'run' });
    expect(checkCommand(['CONFIG', 'SET', 'maxmemory', '1'], false, false)).toMatchObject({
      action: 'confirm',
    });
    expect(checkCommand(['CONFIG', 'GET', '*'], false, false)).toEqual({ action: 'run' });
  });

  it('blocks writes on read-only connections', () => {
    expect(checkCommand(['SET', 'a', 'b'], true, false)).toMatchObject({
      action: 'refuse',
      code: 'READ_ONLY',
    });
    expect(checkCommand(['EVAL', 'return 1', '0'], true, false)).toMatchObject({
      code: 'READ_ONLY',
    });
    expect(checkCommand(['CONFIG', 'SET', 'x', 'y'], true, true)).toMatchObject({
      code: 'READ_ONLY',
    });
    expect(checkCommand(['GET', 'a'], true, false)).toEqual({ action: 'run' });
    expect(checkCommand(['SCAN', '0'], true, false)).toEqual({ action: 'run' });
  });
});

describe('replies and info', () => {
  it('converts replies to JSON', () => {
    expect(toReply('OK')).toEqual({ kind: 'status', value: 'OK' });
    expect(toReply(Buffer.from('hi'))).toEqual({ kind: 'string', value: 'hi' });
    expect(toReply([1, null, [Buffer.from('a')]])).toEqual({
      kind: 'array',
      items: [
        { kind: 'integer', value: 1 },
        { kind: 'nil' },
        { kind: 'array', items: [{ kind: 'string', value: 'a' }] },
      ],
    });
  });

  it('escapes binary bytes', () => {
    expect(displayBytes(Buffer.from('héllo'))).toEqual({ text: 'héllo', binary: false });
    expect(displayBytes(Buffer.from([0, 0x41, 0xff, 0x5c]))).toEqual({
      text: '\\x00A\\xff\\\\',
      binary: true,
    });
  });

  it('parses INFO and the keyspace', () => {
    const info = parseInfo(
      '# Server\r\nredis_version:8.0.0\r\n\r\n# Keyspace\r\ndb0:keys=5,expires=1,avg_ttl=0\r\ndb3:keys=2,expires=0,avg_ttl=0\r\n',
    );
    expect(info.server?.redis_version).toBe('8.0.0');
    expect(parseKeyspace(info.keyspace)).toEqual([
      { index: 0, keys: 5, expires: 1 },
      { index: 3, keys: 2, expires: 0 },
    ]);
  });
});
