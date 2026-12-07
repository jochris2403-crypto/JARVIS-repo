import { z } from 'zod';

/*
 * K.A.R.E.N. — the API playground. A request is edited as a draft (method, URL,
 * params, headers, auth, body, tests, settings); the server resolves its
 * `{{variables}}` from the chosen environment and sends it.
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export const httpMethodSchema = z.enum(HTTP_METHODS);
export type HttpMethod = z.infer<typeof httpMethodSchema>;

const idSchema = z.string().min(1).max(64);
const shortText = z.string().max(8_192);
const nameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(120, 'Use at most 120 characters')
  .refine((v) => !v.includes('\0'), 'Invalid name');

/** A row of the params, headers or form tables. Disabled rows are kept but not sent. */
export const karenKeyValueSchema = z.object({
  id: idSchema,
  key: shortText,
  value: z.string().max(1_000_000),
  enabled: z.boolean().default(true),
  description: z.string().max(1_000).default(''),
});
export type KarenKeyValue = z.infer<typeof karenKeyValueSchema>;

export const karenAuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({
    type: z.literal('bearer'),
    token: shortText,
    prefix: z.string().max(40).default('Bearer'),
  }),
  z.object({ type: z.literal('basic'), username: shortText, password: shortText }),
  z.object({
    type: z.literal('apikey'),
    key: shortText,
    value: shortText,
    in: z.enum(['header', 'query']).default('header'),
  }),
]);
export type KarenAuth = z.infer<typeof karenAuthSchema>;
export type KarenAuthType = KarenAuth['type'];

export const KAREN_BODY_MODES = ['none', 'json', 'raw', 'urlencoded', 'form'] as const;
export const karenBodySchema = z.object({
  mode: z.enum(KAREN_BODY_MODES).default('none'),
  /** For `json` and `raw`. */
  text: z.string().max(5_000_000).default(''),
  /** Content-Type for `raw` (JSON and forms set their own unless a header overrides it). */
  contentType: z.string().max(200).default('text/plain'),
  /** For `urlencoded` and `form`. */
  fields: z.array(karenKeyValueSchema).max(500).default([]),
});
export type KarenBody = z.infer<typeof karenBodySchema>;
export type KarenBodyMode = KarenBody['mode'];

/** A check run on the response, without running code. */
export const KAREN_TEST_KINDS = ['status', 'header', 'jsonPath', 'body', 'time', 'size'] as const;
export const KAREN_TEST_OPS = [
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'exists',
  'notExists',
  'below',
  'above',
  'matches',
] as const;
export const karenTestSchema = z.object({
  id: idSchema,
  enabled: z.boolean().default(true),
  kind: z.enum(KAREN_TEST_KINDS),
  /** Header name, or JSON path such as `$.data.items[0].id`. */
  target: z.string().max(1_000).default(''),
  op: z.enum(KAREN_TEST_OPS),
  value: z.string().max(10_000).default(''),
});
export type KarenTest = z.infer<typeof karenTestSchema>;
export type KarenTestKind = KarenTest['kind'];
export type KarenTestOp = KarenTest['op'];

export const karenSettingsSchema = z.object({
  timeoutMs: z.number().int().min(100).max(600_000).default(30_000),
  followRedirects: z.boolean().default(true),
});
export type KarenSettings = z.infer<typeof karenSettingsSchema>;

export const karenRequestDraftSchema = z.object({
  name: z.string().max(120).default('Untitled request'),
  method: httpMethodSchema.default('GET'),
  /** The URL as typed, including the query string of the enabled params. May hold `{{vars}}`. */
  url: z.string().max(100_000).default(''),
  params: z.array(karenKeyValueSchema).max(500).default([]),
  headers: z.array(karenKeyValueSchema).max(500).default([]),
  auth: karenAuthSchema.default({ type: 'none' }),
  body: karenBodySchema.default({ mode: 'none', text: '', contentType: 'text/plain', fields: [] }),
  tests: z.array(karenTestSchema).max(200).default([]),
  settings: karenSettingsSchema.default({ timeoutMs: 30_000, followRedirects: true }),
});
export type KarenRequestDraft = z.infer<typeof karenRequestDraftSchema>;
export type KarenRequestDraftInput = z.input<typeof karenRequestDraftSchema>;

// ── Environments ────────────────────────────────────────────────────────────

export const GLOBALS_ENVIRONMENT_ID = 'globals';

export const karenVariableSchema = z.object({
  id: idSchema,
  key: z.string().max(200),
  /** Secret values are never sent to the browser: empty here, with `hasValue` set. */
  value: z.string(),
  secret: z.boolean(),
  enabled: z.boolean(),
  hasValue: z.boolean(),
});
export type KarenVariable = z.infer<typeof karenVariableSchema>;

export const karenEnvironmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  variables: z.array(karenVariableSchema),
  updatedAt: z.string(),
});
export type KarenEnvironment = z.infer<typeof karenEnvironmentSchema>;

export const karenVariableInputSchema = z.strictObject({
  id: idSchema,
  key: z
    .string()
    .trim()
    .max(200)
    .refine((v) => !/[{}\s]/.test(v), 'Variable names cannot contain spaces or braces'),
  /** Null keeps the stored value (how an unchanged secret is sent back). */
  value: z.string().max(1_000_000).nullable(),
  secret: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type KarenVariableInput = z.input<typeof karenVariableInputSchema>;

export const karenEnvironmentInputSchema = z.strictObject({
  name: nameSchema,
  variables: z.array(karenVariableInputSchema).max(1_000).default([]),
});
export type KarenEnvironmentInput = z.input<typeof karenEnvironmentInputSchema>;

export const karenEnvironmentsSchema = z.object({
  globals: karenEnvironmentSchema,
  environments: z.array(karenEnvironmentSchema),
});
export type KarenEnvironments = z.infer<typeof karenEnvironmentsSchema>;

// ── Collections ─────────────────────────────────────────────────────────────

export const karenCollectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Null for a top-level collection; otherwise the folder it sits in. */
  parentId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KarenCollection = z.infer<typeof karenCollectionSchema>;

export const karenSavedRequestSchema = z.object({
  id: z.string(),
  collectionId: z.string(),
  name: z.string(),
  request: karenRequestDraftSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KarenSavedRequest = z.infer<typeof karenSavedRequestSchema>;

export const karenCollectionsSchema = z.object({
  collections: z.array(karenCollectionSchema),
  requests: z.array(karenSavedRequestSchema),
});
export type KarenCollections = z.infer<typeof karenCollectionsSchema>;

export const karenCollectionInputSchema = z.strictObject({
  name: nameSchema,
  parentId: z.string().max(64).nullable().default(null),
});
export const karenCollectionUpdateSchema = z.strictObject({
  name: nameSchema.optional(),
  parentId: z.string().max(64).nullable().optional(),
});
export const karenSavedRequestInputSchema = z.strictObject({
  collectionId: z.string().min(1).max(64),
  name: nameSchema,
  request: karenRequestDraftSchema,
});
export const karenSavedRequestUpdateSchema = z.strictObject({
  collectionId: z.string().min(1).max(64).optional(),
  name: nameSchema.optional(),
  request: karenRequestDraftSchema.optional(),
});

// ── Sending ─────────────────────────────────────────────────────────────────

export const karenSendInputSchema = z.strictObject({
  /** Chosen by the browser, so it can cancel the request while it runs. */
  requestId: z.string().min(1).max(64),
  environmentId: z.string().max(64).nullable().default(null),
  request: karenRequestDraftSchema,
  /** Recorded in History unless false. */
  record: z.boolean().default(true),
});
export type KarenSendInput = z.input<typeof karenSendInputSchema>;

export const karenResolveInputSchema = z.strictObject({
  environmentId: z.string().max(64).nullable().default(null),
  request: karenRequestDraftSchema,
  /** Include secret variable values (for Copy as cURL); otherwise they are masked. */
  reveal: z.boolean().default(false),
});
export type KarenResolveInput = z.input<typeof karenResolveInputSchema>;

/** A request as it goes on the wire, after variables, auth and body are applied. */
export const karenResolvedRequestSchema = z.object({
  method: httpMethodSchema,
  url: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  body: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('none') }),
    z.object({ kind: z.literal('text'), text: z.string() }),
    z.object({ kind: z.literal('form'), fields: z.array(z.tuple([z.string(), z.string()])) }),
  ]),
  /** Variables that were used but are not defined. */
  unresolved: z.array(z.string()),
  notes: z.array(z.string()),
});
export type KarenResolvedRequest = z.infer<typeof karenResolvedRequestSchema>;

export const karenResponseSchema = z.object({
  status: z.number().int(),
  statusText: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  /** Text, or base64 when `encoding` is `base64`. */
  body: z.string(),
  encoding: z.enum(['text', 'base64']),
  contentType: z.string(),
  /** Bytes received (up to the cap). */
  size: z.number().int(),
  truncated: z.boolean(),
  url: z.string(),
  redirected: z.boolean(),
  timings: z.object({ headersMs: z.number(), totalMs: z.number() }),
});
export type KarenResponse = z.infer<typeof karenResponseSchema>;

export const karenSendErrorSchema = z.object({
  code: z.enum([
    'TIMEOUT',
    'CANCELLED',
    'DNS',
    'REFUSED',
    'RESET',
    'TLS',
    'INVALID_URL',
    'INVALID_REQUEST',
    'NETWORK',
  ]),
  message: z.string(),
});
export type KarenSendError = z.infer<typeof karenSendErrorSchema>;

export const karenSendResultSchema = z.object({
  historyId: z.string().nullable(),
  sentAt: z.string(),
  resolved: karenResolvedRequestSchema,
  response: karenResponseSchema.nullable(),
  error: karenSendErrorSchema.nullable(),
});
export type KarenSendResult = z.infer<typeof karenSendResultSchema>;

// ── History ─────────────────────────────────────────────────────────────────

export const karenHistorySummarySchema = z.object({
  id: z.string(),
  sentAt: z.string(),
  name: z.string(),
  method: httpMethodSchema,
  /** The URL as sent (secrets masked). */
  url: z.string(),
  status: z.number().int().nullable(),
  error: z.string().nullable(),
  durationMs: z.number().nullable(),
  size: z.number().int().nullable(),
});
export type KarenHistorySummary = z.infer<typeof karenHistorySummarySchema>;

export const karenHistoryEntrySchema = karenHistorySummarySchema.extend({
  environmentId: z.string().nullable(),
  request: karenRequestDraftSchema,
  response: karenResponseSchema.nullable(),
});
export type KarenHistoryEntry = z.infer<typeof karenHistoryEntrySchema>;

// ── Pure helpers, shared by the server (which sends) and the browser (which previews) ──

const variableRe = () => /\{\{\s*([^{}\s]+)\s*\}\}/g;

/** The variable names used in a text, in order of first use. */
export function variablesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(variableRe())) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** Built-in variables, computed when the request is sent. */
export function dynamicVariable(name: string, now = new Date()): string | undefined {
  switch (name) {
    case '$timestamp':
      return String(Math.floor(now.getTime() / 1000));
    case '$isoTimestamp':
      return now.toISOString();
    case '$randomInt':
      return String(Math.floor(Math.random() * 1000));
    case '$uuid':
    case '$guid':
      return globalThis.crypto.randomUUID();
    default:
      return undefined;
  }
}

/**
 * Replaces `{{name}}` with its value. Values may themselves hold variables
 * (resolved up to a few levels deep); unknown names are left as written and reported.
 */
export function substitute(
  text: string,
  lookup: (name: string) => string | undefined,
  unresolved?: Set<string>,
): string {
  let current = text;
  for (let depth = 0; depth < 5; depth++) {
    let changed = false;
    current = current.replace(variableRe(), (whole, name: string) => {
      const value = lookup(name) ?? dynamicVariable(name);
      if (value === undefined) return whole;
      changed = true;
      return value;
    });
    if (!changed) break;
  }
  if (unresolved) for (const name of variablesIn(current)) unresolved.add(name);
  return current;
}

/** `user:pass` in Base64, for Basic auth (UTF-8). */
export function basicCredentials(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

const hasHeader = (headers: [string, string][], name: string) =>
  headers.some(([k]) => k.toLowerCase() === name.toLowerCase());

/** Methods whose requests cannot carry a body with fetch. */
const NO_BODY: readonly HttpMethod[] = ['GET', 'HEAD'];

/**
 * Turns a draft into what goes on the wire: variables substituted, enabled rows
 * only, auth applied as a header or query parameter, body and its Content-Type.
 */
export function resolveRequest(
  draft: KarenRequestDraft,
  lookup: (name: string) => string | undefined,
): KarenResolvedRequest {
  const unresolved = new Set<string>();
  const sub = (text: string) => substitute(text, lookup, unresolved);
  const notes: string[] = [];

  let url = sub(draft.url.trim());
  if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`;

  const headers: [string, string][] = draft.headers
    .filter((h) => h.enabled && h.key.trim())
    .map((h) => [sub(h.key.trim()), sub(h.value)]);

  const auth = draft.auth;
  if (auth.type === 'bearer' && auth.token && !hasHeader(headers, 'authorization')) {
    const prefix = auth.prefix.trim();
    headers.push(['Authorization', `${prefix ? `${prefix} ` : ''}${sub(auth.token)}`]);
  } else if (auth.type === 'basic' && !hasHeader(headers, 'authorization')) {
    headers.push([
      'Authorization',
      `Basic ${basicCredentials(sub(auth.username), sub(auth.password))}`,
    ]);
  } else if (auth.type === 'apikey' && auth.key.trim()) {
    const key = sub(auth.key.trim());
    const value = sub(auth.value);
    if (auth.in === 'header') {
      if (!hasHeader(headers, key)) headers.push([key, value]);
    } else {
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    }
  }

  let body: KarenResolvedRequest['body'] = { kind: 'none' };
  const b = draft.body;
  if (b.mode !== 'none') {
    if (NO_BODY.includes(draft.method)) {
      notes.push(`The body was not sent: ${draft.method} requests cannot have one.`);
    } else if (b.mode === 'json' || b.mode === 'raw') {
      body = { kind: 'text', text: sub(b.text) };
      if (!hasHeader(headers, 'content-type')) {
        headers.push([
          'Content-Type',
          b.mode === 'json' ? 'application/json' : b.contentType || 'text/plain',
        ]);
      }
    } else if (b.mode === 'urlencoded') {
      const fields = b.fields
        .filter((f) => f.enabled && f.key.trim())
        .map((f): [string, string] => [sub(f.key), sub(f.value)]);
      body = { kind: 'text', text: new URLSearchParams(fields).toString() };
      if (!hasHeader(headers, 'content-type')) {
        headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
      }
    } else {
      body = {
        kind: 'form',
        fields: b.fields
          .filter((f) => f.enabled && f.key.trim())
          .map((f): [string, string] => [sub(f.key), sub(f.value)]),
      };
      if (hasHeader(headers, 'content-type')) {
        notes.push(
          'Content-Type was set by hand; multipart needs the boundary fetch adds, so yours was replaced.',
        );
        for (let i = headers.length - 1; i >= 0; i--)
          if (headers[i]![0].toLowerCase() === 'content-type') headers.splice(i, 1);
      }
    }
  }

  return { method: draft.method, url, headers, body, unresolved: [...unresolved], notes };
}
