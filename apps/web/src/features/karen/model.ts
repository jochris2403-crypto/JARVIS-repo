import {
  karenRequestDraftSchema,
  type HttpMethod,
  type KarenCollection,
  type KarenKeyValue,
  type KarenRequestDraft,
  type KarenResolvedRequest,
  type KarenResponse,
  type KarenTest,
} from '@jarvis/shared';

let rowSeq = 0;
/** A fresh row id (unique within the page). */
export function rowId(): string {
  rowSeq += 1;
  return `r${Date.now().toString(36)}${rowSeq.toString(36)}`;
}

export function newRow(key = '', value = '', enabled = true): KarenKeyValue {
  return { id: rowId(), key, value, enabled, description: '' };
}

export function emptyDraft(over: Partial<KarenRequestDraft> = {}): KarenRequestDraft {
  return { ...karenRequestDraftSchema.parse({}), ...over };
}

// ── URL ⇄ params ────────────────────────────────────────────────────────────

/** Splits `base?query#hash`. */
function splitUrl(url: string): { base: string; query: string | null; hash: string } {
  const hashAt = url.indexOf('#');
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const rest = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = rest.indexOf('?');
  return q >= 0
    ? { base: rest.slice(0, q), query: rest.slice(q + 1), hash }
    : { base: rest, query: null, hash };
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};
/** Encodes a param for the URL but keeps `{{variables}}` readable. */
const encode = (s: string) =>
  s
    .split(/(\{\{[^{}]*\}\})/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : encodeURIComponent(part)
            .replace(/%2C/gi, ',')
            .replace(/%3A/gi, ':')
            .replace(/%2F/gi, '/'),
    )
    .join('');

/**
 * The URL was edited: its query becomes the enabled params. Disabled params are
 * kept (they are not in the URL), as are the ids of rows that still match.
 */
export function paramsFromUrl(url: string, previous: readonly KarenKeyValue[]): KarenKeyValue[] {
  const { query } = splitUrl(url);
  const pairs =
    query === null || query === ''
      ? []
      : query.split('&').map((part) => {
          const eq = part.indexOf('=');
          return eq >= 0
            ? [decode(part.slice(0, eq)), decode(part.slice(eq + 1))]
            : [decode(part), ''];
        });
  const enabledBefore = previous.filter((p) => p.enabled);
  const rows = pairs.map(([key = '', value = ''], i) => {
    const before = enabledBefore[i];
    return before
      ? { ...before, key, value }
      : { id: rowId(), key, value, enabled: true, description: '' };
  });
  // Keep disabled rows where they were, relative to the enabled ones.
  const out: KarenKeyValue[] = [];
  let next = 0;
  for (const p of previous) {
    if (!p.enabled) out.push(p);
    else if (next < rows.length) out.push(rows[next++]!);
  }
  while (next < rows.length) out.push(rows[next++]!);
  return out;
}

/** The params table was edited: rebuild the URL's query from the enabled rows. */
export function urlWithParams(url: string, params: readonly KarenKeyValue[]): string {
  const { base, hash } = splitUrl(url);
  const enabled = params.filter((p) => p.enabled && (p.key !== '' || p.value !== ''));
  if (enabled.length === 0) return `${base}${hash}`;
  const query = enabled
    .map((p) => (p.value === '' ? encode(p.key) : `${encode(p.key)}=${encode(p.value)}`))
    .join('&');
  return `${base}?${query}${hash}`;
}

// ── cURL ────────────────────────────────────────────────────────────────────

const shellQuote = (s: string) =>
  /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The resolved request as a cURL command line. */
export function toCurl(req: KarenResolvedRequest): string {
  let first = 'curl';
  if (req.method === 'HEAD') first += ' --head';
  else if (req.method !== 'GET' || req.body.kind !== 'none') first += ` -X ${req.method}`;
  const lines = [`${first} ${shellQuote(req.url)}`];
  for (const [k, v] of req.headers) lines.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  if (req.body.kind === 'text') lines.push(`--data-raw ${shellQuote(req.body.text)}`);
  if (req.body.kind === 'form')
    for (const [k, v] of req.body.fields) lines.push(`-F ${shellQuote(`${k}=${v}`)}`);
  return lines.join(' \\\n  ');
}

/** Splits a shell command line into words (quotes, escapes and line continuations). */
export function shellWords(text: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let i = 0;
  const push = (c: string) => (word = (word ?? '') + c);
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) {
      i += text[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
      i++;
      continue;
    }
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      push(text.slice(i + 1, end < 0 ? undefined : end));
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === '$' && text[i + 1] === "'") {
      // ANSI-C quoting: $'a\nb'
      i += 2;
      let s = '';
      while (i < text.length && text[i] !== "'") {
        if (text[i] === '\\' && i + 1 < text.length) {
          const n = text[i + 1]!;
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
          i += 2;
        } else s += text[i++];
      }
      push(s);
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      let s = '';
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1]!)) {
          if (text[i + 1] !== '\n') s += text[i + 1];
          i += 2;
        } else s += text[i++];
      }
      push(s);
      i++;
      continue;
    }
    if (c === '\\' && i + 1 < text.length) {
      push(text[i + 1]!);
      i += 2;
      continue;
    }
    push(c);
    i++;
  }
  if (word !== null) words.push(word);
  return words;
}

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** A request draft from a cURL command (as copied from browser dev tools or docs). */
export function parseCurl(text: string): KarenRequestDraft {
  const words = shellWords(text.trim());
  if (words[0] !== 'curl') throw new Error('Paste a command that starts with curl');
  let method: string | null = null;
  let url = '';
  const headers: KarenKeyValue[] = [];
  const data: string[] = [];
  const form: KarenKeyValue[] = [];
  let user: string | null = null;
  let get = false;
  let follow = false;
  const take = (i: number) => words[i + 1] ?? '';
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    const [flag, inline] =
      w.startsWith('--') && w.includes('=')
        ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]
        : [w, null];
    const arg = () => (inline !== null ? inline : take(i++));
    switch (flag) {
      case '-X':
      case '--request':
        method = arg().toUpperCase();
        break;
      case '-H':
      case '--header': {
        const h = arg();
        const at = h.indexOf(':');
        if (at > 0) headers.push(newRow(h.slice(0, at).trim(), h.slice(at + 1).trim()));
        break;
      }
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary':
      case '--data-ascii':
      case '--json':
        if (flag === '--json') {
          headers.push(newRow('Content-Type', 'application/json'));
        }
        data.push(arg());
        break;
      case '--data-urlencode': {
        const v = arg();
        const eq = v.indexOf('=');
        data.push(
          eq >= 0
            ? `${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}`
            : encodeURIComponent(v),
        );
        break;
      }
      case '-F':
      case '--form':
      case '--form-string': {
        const v = arg();
        const eq = v.indexOf('=');
        form.push(newRow(eq >= 0 ? v.slice(0, eq) : v, eq >= 0 ? v.slice(eq + 1) : ''));
        break;
      }
      case '-u':
      case '--user':
        user = arg();
        break;
      case '-A':
      case '--user-agent':
        headers.push(newRow('User-Agent', arg()));
        break;
      case '-b':
      case '--cookie':
        headers.push(newRow('Cookie', arg()));
        break;
      case '-e':
      case '--referer':
        headers.push(newRow('Referer', arg()));
        break;
      case '--url':
        url = arg();
        break;
      case '-I':
      case '--head':
        method = 'HEAD';
        break;
      case '-G':
      case '--get':
        get = true;
        break;
      case '-L':
      case '--location':
        follow = true;
        break;
      case '-o':
      case '--output':
      case '-m':
      case '--max-time':
      case '--connect-timeout':
      case '-w':
      case '--write-out':
        arg();
        break;
      default:
        if (!w.startsWith('-') && !url) url = w;
    }
  }
  if (!url) throw new Error('The command has no URL');

  const draft = emptyDraft({ url, headers });
  draft.settings = { ...draft.settings, followRedirects: follow || draft.settings.followRedirects };
  if (user !== null) {
    const at = user.indexOf(':');
    draft.auth = {
      type: 'basic',
      username: at >= 0 ? user.slice(0, at) : user,
      password: at >= 0 ? user.slice(at + 1) : '',
    };
  }
  // An Authorization: Bearer header becomes Bearer auth.
  const authIdx = headers.findIndex(
    (h) => h.key.toLowerCase() === 'authorization' && /^bearer\s+/i.test(h.value),
  );
  if (authIdx >= 0 && user === null) {
    draft.auth = {
      type: 'bearer',
      token: headers[authIdx]!.value.replace(/^bearer\s+/i, ''),
      prefix: 'Bearer',
    };
    headers.splice(authIdx, 1);
  }

  const body = data.join('&');
  if (get && body) {
    draft.url = `${url}${url.includes('?') ? '&' : '?'}${body}`;
  } else if (form.length > 0) {
    draft.body = { ...draft.body, mode: 'form', fields: form };
  } else if (data.length > 0) {
    const ct = headers.find((h) => h.key.toLowerCase() === 'content-type');
    const looksJson =
      /json/i.test(ct?.value ?? '') || (!ct && /^\s*[[{]/.test(body) && isJson(body));
    if (looksJson) {
      draft.body = { ...draft.body, mode: 'json', text: prettyJsonText(body) };
      if (ct && /^application\/json$/i.test(ct.value.trim()))
        headers.splice(headers.indexOf(ct), 1);
    } else if (!ct || /x-www-form-urlencoded/i.test(ct.value)) {
      draft.body = {
        ...draft.body,
        mode: 'urlencoded',
        fields: body
          .split('&')
          .filter(Boolean)
          .map((pair) => {
            const eq = pair.indexOf('=');
            return newRow(
              decode(eq >= 0 ? pair.slice(0, eq) : pair),
              decode(eq >= 0 ? pair.slice(eq + 1) : ''),
            );
          }),
      };
      if (ct) headers.splice(headers.indexOf(ct), 1);
    } else {
      draft.body = { ...draft.body, mode: 'raw', text: body, contentType: ct.value };
    }
  }
  const m = method ?? (data.length > 0 || form.length > 0 ? (get ? 'GET' : 'POST') : 'GET');
  draft.method = (METHODS.includes(m) ? m : 'GET') as HttpMethod;
  draft.params = paramsFromUrl(draft.url, []);
  draft.headers = headers;
  draft.name = nameFromUrl(draft.url, draft.method);
  return draft;
}

/** `GET /users/42` style default name. */
export function nameFromUrl(url: string, method: string): string {
  const { base } = splitUrl(url);
  const path = base.replace(/^[a-z]+:\/\/[^/]*/i, '') || '/';
  return `${method} ${path}`.slice(0, 120);
}

// ── Responses ───────────────────────────────────────────────────────────────

export function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function prettyJsonText(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function isJsonType(contentType: string): boolean {
  return /[/+]json\b/i.test(contentType);
}

export function statusTone(status: number): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'warning';
  if (status >= 400) return 'danger';
  return 'neutral';
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

/** Reads `$.a.b[0].c`, `a.b.0.c` or `$['a b']` from a JSON value. */
export function jsonPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  const p = path.trim().replace(/^\$\.?/, '');
  const tokens: string[] = [];
  const re = /\[(\d+)\]|\[['"]([^'"]*)['"]\]|([^.[\]]+)/g;
  for (const m of p.matchAll(re)) tokens.push(m[1] ?? m[2] ?? m[3]!);
  let cur: unknown = value;
  for (const t of tokens) {
    if (cur === null || typeof cur !== 'object') return { found: false };
    if (Array.isArray(cur)) {
      if (t === 'length') {
        cur = cur.length;
        continue;
      }
      const i = Number(t);
      if (!Number.isInteger(i) || i < 0 || i >= cur.length) return { found: false };
      cur = cur[i];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, t)) return { found: false };
      cur = (cur as Record<string, unknown>)[t];
    }
  }
  return { found: true, value: cur };
}

export interface TestResult {
  id: string;
  pass: boolean;
  label: string;
  actual: string;
}

const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

function compare(op: KarenTest['op'], actual: unknown, expected: string, found: boolean): boolean {
  const text = actual === undefined ? '' : asText(actual);
  switch (op) {
    case 'exists':
      return found;
    case 'notExists':
      return !found;
    case 'equals':
      return (
        found && (text === expected || (typeof actual === 'number' && actual === Number(expected)))
      );
    case 'notEquals':
      return (
        !found ||
        !(text === expected || (typeof actual === 'number' && actual === Number(expected)))
      );
    case 'contains':
      return found && text.includes(expected);
    case 'notContains':
      return !found || !text.includes(expected);
    case 'below':
      return found && Number(actual) < Number(expected);
    case 'above':
      return found && Number(actual) > Number(expected);
    case 'matches':
      try {
        return found && new RegExp(expected).test(text);
      } catch {
        return false;
      }
  }
}

export const TEST_KIND_LABEL: Record<KarenTest['kind'], string> = {
  status: 'Status code',
  header: 'Header',
  jsonPath: 'JSON value',
  body: 'Body text',
  time: 'Response time (ms)',
  size: 'Size (bytes)',
};

export const TEST_OP_LABEL: Record<KarenTest['op'], string> = {
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  notContains: 'does not contain',
  exists: 'exists',
  notExists: 'does not exist',
  below: 'is below',
  above: 'is above',
  matches: 'matches regex',
};

/** Runs the enabled checks against a response. */
export function runTests(tests: readonly KarenTest[], res: KarenResponse): TestResult[] {
  let json: { ok: boolean; value?: unknown } | null = null;
  const body = () => (res.encoding === 'text' ? res.body : '');
  return tests
    .filter((t) => t.enabled)
    .map((t) => {
      let actual: unknown;
      let found = true;
      switch (t.kind) {
        case 'status':
          actual = res.status;
          break;
        case 'header': {
          const h = res.headers.filter(([k]) => k.toLowerCase() === t.target.trim().toLowerCase());
          found = h.length > 0;
          actual = found ? h.map(([, v]) => v).join(', ') : undefined;
          break;
        }
        case 'jsonPath': {
          json ??= (() => {
            try {
              return { ok: true, value: JSON.parse(body()) as unknown };
            } catch {
              return { ok: false };
            }
          })();
          const r = json.ok ? jsonPath(json.value, t.target) : { found: false };
          found = r.found;
          actual = r.value;
          break;
        }
        case 'body':
          actual = body();
          break;
        case 'time':
          actual = res.timings.totalMs;
          break;
        case 'size':
          actual = res.size;
          break;
      }
      const pass = compare(t.op, actual, t.value, found);
      const target = t.kind === 'header' || t.kind === 'jsonPath' ? ` ${t.target}` : '';
      const value = t.op === 'exists' || t.op === 'notExists' ? '' : ` ${t.value}`;
      return {
        id: t.id,
        pass,
        label: `${TEST_KIND_LABEL[t.kind]}${target} ${TEST_OP_LABEL[t.op]}${value}`,
        actual: !found
          ? 'missing'
          : t.kind === 'body'
            ? `${body().length} characters`
            : asText(actual).slice(0, 200),
      };
    });
}

/** A canonical form of a draft, to tell whether a tab has unsaved changes. */
export function draftSignature(draft: KarenRequestDraft): string {
  return JSON.stringify(draft);
}

export const METHOD_CLASS: Record<HttpMethod, string> = {
  GET: 'text-success',
  POST: 'text-warning',
  PUT: 'text-accent',
  PATCH: 'text-accent',
  DELETE: 'text-danger',
  HEAD: 'text-fg-muted',
  OPTIONS: 'text-fg-muted',
};

/** Collections and folders as "Parent / Child" paths, sorted. */
export function collectionPaths(
  collections: readonly KarenCollection[],
): { id: string; path: string }[] {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const pathOf = (c: KarenCollection, seen = new Set<string>()): string => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    if (!parent || seen.has(parent.id)) return c.name;
    seen.add(c.id);
    return `${pathOf(parent, seen)} / ${c.name}`;
  };
  return collections
    .map((c) => ({ id: c.id, path: pathOf(c) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
