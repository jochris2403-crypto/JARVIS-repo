import type { KarenResponse, KarenTest } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import {
  jsonPath,
  newRow,
  paramsFromUrl,
  parseCurl,
  runTests,
  shellWords,
  toCurl,
  urlWithParams,
} from './model';

describe('karen url ⇄ params', () => {
  it('reads the query into params and keeps disabled rows', () => {
    const off = { ...newRow('debug', '1'), enabled: false };
    const rows = paramsFromUrl('https://x.io/a?q=tony%20stark&page=2&flag#top', [off]);
    expect(rows.map((r) => [r.key, r.value, r.enabled])).toEqual([
      ['debug', '1', false],
      ['q', 'tony stark', true],
      ['page', '2', true],
      ['flag', '', true],
    ]);
  });

  it('rebuilds the query from enabled params, keeping variables readable', () => {
    const rows = [
      newRow('q', 'a b'),
      { ...newRow('x', '1'), enabled: false },
      newRow('id', '{{userId}}'),
    ];
    expect(urlWithParams('{{base}}/users?old=1#h', rows)).toBe(
      '{{base}}/users?q=a%20b&id={{userId}}#h',
    );
    expect(urlWithParams('https://x.io/a?b=1', [])).toBe('https://x.io/a');
  });
});

describe('karen cURL', () => {
  it('splits shell words', () => {
    expect(shellWords(`curl 'a b' "c \\"d\\"" e\\ f \\\n -H $'x\\ny'`)).toEqual([
      'curl',
      'a b',
      'c "d"',
      'e f',
      '-H',
      'x\ny',
    ]);
  });

  it('imports a POST with JSON, headers and bearer auth', () => {
    const d = parseCurl(`curl -X POST 'https://api.stark.io/v1/suits?mark=42' \\
      -H 'Content-Type: application/json' -H 'Authorization: Bearer abc' \\
      --data-raw '{"name":"Mark 42"}'`);
    expect(d.method).toBe('POST');
    expect(d.url).toBe('https://api.stark.io/v1/suits?mark=42');
    expect(d.params.map((p) => [p.key, p.value])).toEqual([['mark', '42']]);
    expect(d.auth).toEqual({ type: 'bearer', token: 'abc', prefix: 'Bearer' });
    expect(d.headers).toEqual([]);
    expect(d.body.mode).toBe('json');
    expect(JSON.parse(d.body.text)).toEqual({ name: 'Mark 42' });
  });

  it('imports forms, basic auth and implicit POST', () => {
    const d = parseCurl(`curl https://x.io/login -u tony:jarvis -d user=tony -d 'pass=a%26b'`);
    expect(d.method).toBe('POST');
    expect(d.auth).toEqual({ type: 'basic', username: 'tony', password: 'jarvis' });
    expect(d.body.mode).toBe('urlencoded');
    expect(d.body.fields.map((f) => [f.key, f.value])).toEqual([
      ['user', 'tony'],
      ['pass', 'a&b'],
    ]);
    const m = parseCurl(`curl -F suit=mk42 -F 'note=hi there' https://x.io/upload`);
    expect(m.body.mode).toBe('form');
    expect(() => parseCurl('wget x')).toThrow(/curl/);
  });

  it('exports a resolved request', () => {
    expect(
      toCurl({
        method: 'POST',
        url: 'https://x.io/a?b=1',
        headers: [['Content-Type', 'application/json']],
        body: { kind: 'text', text: `{"it's":1}` },
        unresolved: [],
        notes: [],
      }),
    ).toBe(
      `curl -X POST 'https://x.io/a?b=1' \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{"it'\\''s":1}'`,
    );
  });
});

describe('karen response tests', () => {
  const res: KarenResponse = {
    status: 201,
    statusText: 'Created',
    headers: [['content-type', 'application/json']],
    body: JSON.stringify({ data: { items: [{ id: 7, name: 'Mark 42' }] }, ok: true }),
    encoding: 'text',
    contentType: 'application/json',
    size: 60,
    truncated: false,
    url: 'https://x.io',
    redirected: false,
    timings: { headersMs: 10, totalMs: 42 },
  };
  const t = (over: Partial<KarenTest>): KarenTest => ({
    id: Math.random().toString(),
    enabled: true,
    kind: 'status',
    target: '',
    op: 'equals',
    value: '',
    ...over,
  });

  it('reads JSON paths', () => {
    const v = JSON.parse(res.body) as unknown;
    expect(jsonPath(v, '$.data.items[0].name')).toEqual({ found: true, value: 'Mark 42' });
    expect(jsonPath(v, 'data.items.length')).toEqual({ found: true, value: 1 });
    expect(jsonPath(v, '$.nope').found).toBe(false);
  });

  it('runs checks', () => {
    const results = runTests(
      [
        t({ kind: 'status', op: 'equals', value: '201' }),
        t({ kind: 'header', target: 'Content-Type', op: 'contains', value: 'json' }),
        t({ kind: 'jsonPath', target: '$.data.items[0].id', op: 'equals', value: '7' }),
        t({ kind: 'jsonPath', target: '$.missing', op: 'exists' }),
        t({ kind: 'time', op: 'below', value: '500' }),
        t({ kind: 'body', op: 'matches', value: 'Mark \\d+' }),
        t({ kind: 'status', op: 'equals', value: '200', enabled: false }),
      ],
      res,
    );
    expect(results.map((r) => r.pass)).toEqual([true, true, true, false, true, true]);
    expect(results[3]?.actual).toBe('missing');
  });
});
