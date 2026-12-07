import http from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * Small stand-ins for a ClickHouse HTTP interface and an Elasticsearch REST API, for
 * tests that drive the real client libraries without the real servers. They answer
 * the requests S.T.A.R.K. makes (introspection, overview, Browse/Discover, ad-hoc
 * statements) from a fixed data set, and record what they were asked.
 */

export interface FakeServer {
  port: number;
  url: string;
  /** Every statement (ClickHouse) or "METHOD path" (Elasticsearch) received. */
  log: string[];
  close: () => Promise<void>;
}

type Handler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: string[],
) => Promise<void> | void;

function listen(handler: Handler, port = 0): Promise<FakeServer> {
  const log: string[] = [];
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res, log)).catch((error: unknown) => {
      res.statusCode = 500;
      res.end(String(error));
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address() as AddressInfo;
      resolve({
        port: actual,
        url: `http://127.0.0.1:${actual}`,
        log,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

const body = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (text += chunk));
    req.on('end', () => resolve(text));
  });

// ── ClickHouse ───────────────────────────────────────────────────────────────

const CH_HITS = [
  ['1', 'https://stark.example/arc-reactor', '2026-12-01 10:00:00', 120],
  ['2', 'https://stark.example/mark-85', '2026-12-02 11:30:00', 45],
  ['3', 'https://stark.example/edith', '2026-12-03 09:15:00', 300],
];

const CH_COLUMNS = [
  { name: 'id', type: 'UInt64', pk: 1, sort: 1, part: 0, kind: '' },
  { name: 'url', type: 'String', pk: 0, sort: 0, part: 0, kind: '' },
  { name: 'ts', type: "DateTime('UTC')", pk: 0, sort: 0, part: 1, kind: '' },
  { name: 'ms', type: 'UInt32', pk: 0, sort: 0, part: 0, kind: 'DEFAULT' },
];

function chRows(format: string, names: string[], types: string[], rows: unknown[][]): string {
  if (format === 'JSONEachRow') {
    return rows
      .map((r) => JSON.stringify(Object.fromEntries(names.map((n, i) => [n, r[i]]))))
      .map((line) => `${line}\n`)
      .join('');
  }
  // JSONCompactEachRowWithNamesAndTypes: every line ends with a newline, as ClickHouse sends it.
  return [names, types, ...rows].map((r) => `${JSON.stringify(r)}\n`).join('');
}

/** A ClickHouse HTTP interface with one database (`web`) and one MergeTree table (`hits`). */
export function fakeClickHouse(port = 0): Promise<FakeServer> {
  return listen(async (req, res, self) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/ping') {
      res.end('Ok.\n');
      return;
    }
    let sql = (await body(req)).trim();
    const formatMatch = /\s+FORMAT\s+(\w+)\s*$/i.exec(sql);
    const format = formatMatch?.[1] ?? url.searchParams.get('default_format') ?? '';
    if (formatMatch) sql = sql.slice(0, formatMatch.index).trim();
    self.push(sql);
    const param = (name: string) => url.searchParams.get(`param_${name}`) ?? '';
    const send = (names: string[], types: string[], rows: unknown[][]) => {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=UTF-8');
      res.setHeader('X-ClickHouse-Format', format);
      res.end(chRows(format, names, types, rows));
    };
    const fail = (code: number, message: string) => {
      res.statusCode = 500;
      res.setHeader('X-ClickHouse-Exception-Code', String(code));
      res.end(`Code: ${code}. DB::Exception: ${message}. (UNKNOWN_TABLE) (version 25.3.1)`);
    };

    if (/^(USE|KILL QUERY|CREATE|INSERT|ALTER|DROP|TRUNCATE)\b/i.test(sql)) {
      res.end('');
      return;
    }
    if (/version\(\) AS v, currentUser\(\) AS u/.test(sql)) {
      return send(['v', 'u'], ['String', 'String'], [['25.3.1.1', 'default']]);
    }
    if (/SELECT name, engine FROM system\.databases/.test(sql)) {
      return send(
        ['name', 'engine'],
        ['String', 'String'],
        [
          ['INFORMATION_SCHEMA', 'Memory'],
          ['default', 'Atomic'],
          ['system', 'Atomic'],
          ['web', 'Atomic'],
        ],
      );
    }
    if (/count\(\) AS n FROM system\.databases/.test(sql)) {
      return send(
        ['n'],
        ['UInt64'],
        [[['default', 'web', 'system'].includes(param('db')) ? '1' : '0']],
      );
    }
    if (/SELECT engine, comment FROM system\.databases/.test(sql)) {
      return send(
        ['engine', 'comment'],
        ['String', 'String'],
        param('db') === 'web' ? [['Atomic', '']] : [],
      );
    }
    if (/FROM system\.tables/.test(sql)) {
      const rows =
        param('db') === 'web'
          ? [
              [
                'hits',
                'MergeTree',
                '3',
                '4096',
                'Page hits',
                '2026-12-01 00:00:00',
                'id',
                'id',
                'toYYYYMM(ts)',
              ],
              ['hits_by_day', 'View', null, null, '', '2026-12-01 00:00:00', '', '', ''],
            ]
          : [];
      return send(
        [
          'name',
          'engine',
          'total_rows',
          'total_bytes',
          'comment',
          'metadata_modification_time',
          'sorting_key',
          'primary_key',
          'partition_key',
        ],
        [
          'String',
          'String',
          'Nullable(UInt64)',
          'Nullable(UInt64)',
          'String',
          'DateTime',
          'String',
          'String',
          'String',
        ],
        rows,
      );
    }
    if (/FROM system\.columns/.test(sql)) {
      const rows =
        param('db') === 'web'
          ? [
              ...CH_COLUMNS.map((c, i) => [
                'hits',
                c.name,
                i + 1,
                c.type,
                c.kind,
                c.kind ? '0' : '',
                '',
                c.pk,
                c.sort,
                c.part,
              ]),
              ['hits_by_day', 'day', 1, 'Date', '', '', '', 0, 0, 0],
              ['hits_by_day', 'hits', 2, 'UInt64', '', '', '', 0, 0, 0],
            ]
          : [];
      return send(
        [
          'table',
          'name',
          'position',
          'type',
          'default_kind',
          'default_expression',
          'comment',
          'is_in_primary_key',
          'is_in_sorting_key',
          'is_in_partition_key',
        ],
        [
          'String',
          'String',
          'UInt64',
          'String',
          'String',
          'String',
          'String',
          'UInt8',
          'UInt8',
          'UInt8',
        ],
        rows,
      );
    }
    if (/FROM system\.data_skipping_indices/.test(sql)) {
      return send(
        ['table', 'name', 'type', 'expr'],
        ['String', 'String', 'String', 'String'],
        [['hits', 'url_bf', 'bloom_filter', 'url']],
      );
    }
    if (/uptime\(\) AS uptime/.test(sql)) {
      return send(
        ['version', 'uptime', 'mem', 'tz'],
        ['String', 'UInt32', 'String', 'String'],
        [['25.3.1.1', 3600, '0', 'UTC']],
      );
    }
    if (/FROM system\.parts/.test(sql)) {
      return send(
        ['compressed', 'uncompressed', 'disk', 'rows', 'parts'],
        ['UInt64', 'UInt64', 'UInt64', 'UInt64', 'UInt64'],
        [['1000', '4000', '4096', '3', '1']],
      );
    }
    if (/FROM system\.metrics/.test(sql)) {
      return send(
        ['name', 'value'],
        ['String', 'String'],
        [
          ['Query', '1'],
          ['TCPConnection', '2'],
          ['SelectQuery', '42'],
        ],
      );
    }
    if (/FROM system\.settings/.test(sql)) {
      return send(
        ['name', 'value'],
        ['String', 'String'],
        [
          ['max_threads', '8'],
          ['readonly', '0'],
        ],
      );
    }
    if (/^SHOW CREATE TABLE/i.test(sql)) {
      return send(
        ['statement'],
        ['String'],
        [['CREATE TABLE web.hits\n(\n    `id` UInt64\n)\nENGINE = MergeTree\nORDER BY id']],
      );
    }
    if (/FROM `web`\.`hits`|FROM hits\b/i.test(sql)) {
      const count = /SELECT\s+(?:count\(\)|COUNT\(\*\))(?:\s+AS\s+`?(\w+)`?)?/i.exec(sql);
      if (count) return send([count[1] ?? 'count()'], ['UInt64'], [[String(CH_HITS.length)]]);
      const limit = /LIMIT\s+(\d+)(?:\s+OFFSET\s+(\d+))?/i.exec(sql);
      const offset = Number(limit?.[2] ?? 0);
      const rows = CH_HITS.slice(offset, offset + Number(limit?.[1] ?? CH_HITS.length));
      return send(
        CH_COLUMNS.map((c) => c.name),
        CH_COLUMNS.map((c) => c.type),
        rows,
      );
    }
    if (/^SELECT\s+1\b/i.test(sql)) return send(['1'], ['UInt8'], [[1]]);
    return fail(60, `Unknown table expression identifier in: ${sql.slice(0, 80)}`);
  }, port);
}

// ── Elasticsearch ────────────────────────────────────────────────────────────

const PRODUCTS = [
  {
    name: 'Arc reactor',
    category: 'power',
    price: 1_000_000,
    stock: { warehouse: 'malibu', count: 2 },
  },
  {
    name: 'Repulsor glove',
    category: 'armor',
    price: 250_000,
    stock: { warehouse: 'malibu', count: 6 },
  },
  {
    name: 'Mark 85 helmet',
    category: 'armor',
    price: 500_000,
    stock: { warehouse: 'avengers', count: 1 },
  },
  {
    name: 'Nano gauntlet',
    category: 'armor',
    price: 900_000,
    stock: { warehouse: 'avengers', count: 1 },
  },
];

const PRODUCT_MAPPING = {
  properties: {
    name: { type: 'text', fields: { keyword: { type: 'keyword' } } },
    category: { type: 'keyword' },
    price: { type: 'long' },
    stock: { properties: { warehouse: { type: 'keyword' }, count: { type: 'integer' } } },
  },
};

function get(doc: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], doc);
}

/** A tiny query_string: `field:value` terms (AND) and free words matched against every text. */
function matches(doc: Record<string, unknown>, query: string): boolean {
  return query
    .split(/\s+AND\s+|\s+/)
    .filter(Boolean)
    .every((term) => {
      const m = /^([\w.]+):(.+)$/.exec(term);
      if (m)
        return String(get(doc, m[1]!))
          .toLowerCase()
          .includes(m[2]!.replace(/"/g, '').toLowerCase());
      return JSON.stringify(doc).toLowerCase().includes(term.replace(/"/g, '').toLowerCase());
    });
}

/** An Elasticsearch cluster (`stark-cluster`) with one index (`products`) and an alias (`shop`). */
export function fakeElasticsearch(port = 0): Promise<FakeServer> {
  return listen(async (req, res, self) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    self.push(`${method} ${url.pathname}`);
    const text = await body(req);
    const json = (status: number, payload: unknown) => {
      res.statusCode = status;
      res.setHeader('x-elastic-product', 'Elasticsearch');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(payload));
    };
    const parsed = (() => {
      try {
        return text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    })();
    const path = url.pathname;

    if (path === '/' && method !== 'POST') {
      return json(200, {
        name: 'node-1',
        cluster_name: 'stark-cluster',
        version: { number: '9.4.0', build_flavor: 'default', lucene_version: '10.3.0' },
        tagline: 'You Know, for Search',
      });
    }
    if (path === '/_security/_authenticate') return json(200, { username: 'elastic' });
    if (path === '/_cat/indices') {
      return json(200, [
        {
          index: 'products',
          health: 'yellow',
          status: 'open',
          'docs.count': String(PRODUCTS.length),
          'store.size': '8192',
          pri: '1',
          rep: '1',
          'creation.date.string': '2026-12-01T00:00:00.000Z',
        },
        {
          index: '.security-7',
          health: 'green',
          status: 'open',
          'docs.count': '5',
          'store.size': '100',
          pri: '1',
          rep: '0',
        },
      ]);
    }
    if (path === '/_mapping') return json(200, { products: { mappings: PRODUCT_MAPPING } });
    if (path === '/_alias') return json(200, { products: { aliases: { shop: {} } } });
    if (path === '/_data_stream') return json(200, { data_streams: [] });
    if (path === '/_cluster/health') {
      return json(200, {
        cluster_name: 'stark-cluster',
        status: 'yellow',
        number_of_nodes: 1,
        number_of_data_nodes: 1,
        active_primary_shards: 1,
        active_shards: 1,
        unassigned_shards: 1,
        active_shards_percent_as_number: 50,
      });
    }
    if (path === '/_cluster/stats') {
      return json(200, {
        indices: { count: 1, docs: { count: PRODUCTS.length }, store: { size_in_bytes: 8192 } },
        nodes: { jvm: { max_uptime_in_millis: 7_200_000 }, versions: ['9.4.0'] },
      });
    }
    if (path === '/products' || path === '/shop') {
      return json(200, {
        products: {
          aliases: { shop: {} },
          mappings: PRODUCT_MAPPING,
          settings: { index: { number_of_shards: '1' } },
        },
      });
    }
    const search = /^\/(products|shop)\/_(search|count)$/.exec(path);
    if (search) {
      const q = parsed.query as
        | {
            bool?: { must?: { query_string?: { query: string }; term?: Record<string, string> }[] };
          }
        | undefined;
      let docs = PRODUCTS.map((d, i) => ({ id: String(i + 1), doc: d }));
      for (const clause of q?.bool?.must ?? []) {
        if (clause.query_string)
          docs = docs.filter((d) => matches(d.doc, clause.query_string!.query));
        if (clause.term) {
          const [field, value] = Object.entries(clause.term)[0]!;
          docs = docs.filter((d) => String(get(d.doc, field.replace(/\.keyword$/, ''))) === value);
        }
      }
      if (search[2] === 'count') return json(200, { count: docs.length });
      const sort = (parsed.sort as Record<string, { order: 'asc' | 'desc' }>[] | undefined)?.[0];
      if (sort) {
        const [field, { order }] = Object.entries(sort)[0]!;
        docs.sort((a, b) => {
          const x = get(a.doc, field) as number | string;
          const y = get(b.doc, field) as number | string;
          return (x < y ? -1 : x > y ? 1 : 0) * (order === 'asc' ? 1 : -1);
        });
      }
      const from = Number(parsed.from ?? 0);
      const size = Number(parsed.size ?? 10);
      return json(200, {
        took: 2,
        hits: {
          total: { value: docs.length, relation: 'eq' },
          hits: docs.slice(from, from + size).map((d) => ({
            _index: 'products',
            _id: d.id,
            _score: sort ? null : 1,
            _source: d.doc,
          })),
        },
      });
    }
    if (path === '/_query') {
      return json(200, {
        columns: [
          { name: 'category', type: 'keyword' },
          { name: 'products', type: 'long' },
        ],
        values: [
          ['armor', 3],
          ['power', 1],
        ],
      });
    }
    if (/^\/products\/_doc\//.test(path) && method === 'PUT') {
      return json(201, { _index: 'products', _id: path.split('/').pop(), result: 'created' });
    }
    return json(404, {
      error: {
        type: 'index_not_found_exception',
        reason: `no such index [${path.split('/')[1]}]`,
        root_cause: [{ reason: `no such index [${path.split('/')[1]}]` }],
      },
      status: 404,
    });
  }, port);
}
