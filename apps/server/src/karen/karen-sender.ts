import type { KarenResolvedRequest, KarenResponse, KarenSendError } from '@jarvis/shared';

/** Response bodies are read up to this size; the rest is dropped and `truncated` set. */
export const RESPONSE_BODY_LIMIT = 10 * 1024 * 1024;

const TEXT_TYPES =
  /^text\/|[/+](json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql|yaml|x-yaml|csv|html|svg\+xml)\b|^application\/(json|xml|javascript|x-ndjson|problem\+json)/i;

export type SendOutcome =
  { response: KarenResponse; error: null } | { response: null; error: KarenSendError };

export interface SendOptions {
  timeoutMs: number;
  followRedirects: boolean;
  /** Aborted by the user (Cancel). */
  signal: AbortSignal;
}

const USER_AGENT = 'STARK-KAREN/1.0';

/**
 * Sends a resolved request with Node's fetch. Only the request's own headers go
 * out — never the STARK session cookie. Network failures come back as a readable
 * error rather than an exception.
 */
export async function sendRequest(
  request: KarenResolvedRequest,
  options: SendOptions,
): Promise<SendOutcome> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return fail('INVALID_URL', request.url ? `“${request.url}” is not a valid URL` : 'Enter a URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('INVALID_URL', `Only http and https URLs can be sent (not ${url.protocol})`);
  }
  if (request.unresolved.length > 0) {
    return fail(
      'INVALID_REQUEST',
      `Undefined variable${request.unresolved.length > 1 ? 's' : ''}: ${request.unresolved.map((v) => `{{${v}}}`).join(', ')}. Define ${request.unresolved.length > 1 ? 'them' : 'it'} in the environment or the globals.`,
    );
  }

  let headers: Headers;
  try {
    headers = new Headers(request.headers);
  } catch (error) {
    return fail('INVALID_REQUEST', `Invalid header: ${(error as Error).message}`);
  }
  if (!headers.has('user-agent')) headers.set('User-Agent', USER_AGENT);
  if (!headers.has('accept')) headers.set('Accept', '*/*');

  let body: string | FormData | undefined;
  if (request.body.kind === 'text') body = request.body.text;
  else if (request.body.kind === 'form') {
    const form = new FormData();
    for (const [k, v] of request.body.fields) form.append(k, v);
    body = form;
  }

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.timeoutMs);
  const signal = AbortSignal.any([options.signal, timeout.signal]);
  const started = performance.now();
  try {
    const res = await fetch(url, {
      method: request.method,
      headers,
      body,
      redirect: options.followRedirects ? 'follow' : 'manual',
      signal,
    });
    const headersMs = performance.now() - started;
    const contentType = res.headers.get('content-type') ?? '';
    const { bytes, truncated } = await readCapped(res, RESPONSE_BODY_LIMIT);
    const totalMs = performance.now() - started;

    const responseHeaders: [string, string][] = [];
    res.headers.forEach((value, name) => {
      if (name !== 'set-cookie') responseHeaders.push([name, value]);
    });
    for (const cookie of res.headers.getSetCookie()) responseHeaders.push(['set-cookie', cookie]);

    const text = decodeText(bytes, contentType);
    return {
      error: null,
      response: {
        status: res.status,
        statusText: res.statusText,
        headers: responseHeaders,
        body: text ?? Buffer.from(bytes).toString('base64'),
        encoding: text === null ? 'base64' : 'text',
        contentType,
        size: bytes.length,
        truncated,
        url: res.url || url.toString(),
        redirected: res.redirected,
        timings: { headersMs: round(headersMs), totalMs: round(totalMs) },
      },
    };
  } catch (error) {
    if (options.signal.aborted) return fail('CANCELLED', 'Request cancelled');
    if (timeout.signal.aborted) {
      return fail('TIMEOUT', `No response within ${formatMs(options.timeoutMs)}`);
    }
    return describeNetworkError(error, url);
  } finally {
    clearTimeout(timer);
  }
}

function fail(code: KarenSendError['code'], message: string): SendOutcome {
  return { response: null, error: { code, message } };
}

const round = (ms: number) => Math.round(ms * 10) / 10;
const formatMs = (ms: number) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);

async function readCapped(
  res: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) return { bytes: new Uint8Array(), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      chunks.push(value.subarray(0, limit - size));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    size += value.length;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

/** The body as text when it is text; null for binary (sent to the browser as base64). */
export function decodeText(bytes: Uint8Array, contentType: string): string | null {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const textual = TEXT_TYPES.test(contentType);
  if (!textual) {
    if (contentType && !/octet-stream/i.test(contentType)) return null;
    // Unknown type: text if it has no NUL bytes and is valid UTF-8.
    const head = bytes.subarray(0, 8000);
    if (head.includes(0)) return null;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function describeNetworkError(error: unknown, url: URL): SendOutcome {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  const code = cause?.code ?? '';
  const host = url.host;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return fail('DNS', `Could not resolve ${url.hostname} (DNS lookup failed)`);
  }
  if (code === 'ECONNREFUSED') return fail('REFUSED', `Connection refused by ${host}`);
  if (cause?.message === 'bad port') {
    return fail(
      'INVALID_URL',
      `Port ${url.port} is on the fetch standard's list of blocked ports, so it cannot be used`,
    );
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    return fail('RESET', `The connection to ${host} was closed unexpectedly`);
  }
  if (
    /CERT|TLS|SSL|DEPTH_ZERO|SELF_SIGNED/i.test(code) ||
    /certificate/i.test(cause?.message ?? '')
  ) {
    return fail('TLS', `TLS error talking to ${host}: ${cause?.message ?? code}`);
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return fail('NETWORK', `${host} is unreachable`);
  }
  if (code === 'UND_ERR_INVALID_ARG' || error instanceof TypeError) {
    const message = cause?.message ?? (error as Error).message;
    if (!cause) return fail('INVALID_REQUEST', message);
  }
  return fail('NETWORK', cause?.message ?? (error as Error).message ?? 'The request failed');
}
