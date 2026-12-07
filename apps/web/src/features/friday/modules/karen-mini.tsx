import { HTTP_METHODS, type HttpMethod } from '@jarvis/shared';
import { Send, Square } from 'lucide-react';
import { useEffect } from 'react';
import { fetchKarenHistoryEntry } from '@/api/karen';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, formatRelativeTime } from '@/lib/utils';
import { selectActiveTab, useKarenStore } from '../../karen/karen-store';
import {
  formatMs,
  formatSize,
  isJsonType,
  METHOD_CLASS,
  paramsFromUrl,
  prettyJsonText,
  statusTone,
} from '../../karen/model';
import { MiniFrame, MiniNote, MiniSection } from './mini-ui';

const TONE = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-fg-muted',
} as const;

/** How much of a response body the small panel shows; K.A.R.E.N. shows it all. */
const BODY_PREVIEW = 20_000;

/**
 * K.A.R.E.N. in F.R.I.D.A.Y.: method, URL and Send on K.A.R.E.N.'s current request tab
 * (the same tab K.A.R.E.N. shows), the environment, the response and recent history.
 * Headers, auth, bodies and tests are edited in K.A.R.E.N.
 */
export default function KarenMini() {
  const tab = useKarenStore(selectActiveTab);
  const environments = useKarenStore((s) => s.environments);
  const environmentId = useKarenStore((s) => s.environmentId);
  const history = useKarenStore((s) => s.history);

  useEffect(() => {
    const k = useKarenStore.getState();
    if (!k.environments || !k.history) void k.loadAll();
    if (!selectActiveTab(k)) k.newTab();
  }, []);

  if (!tab) return <MiniNote>Starting a request…</MiniNote>;
  const d = tab.draft;
  const k = useKarenStore.getState();
  const send = () => {
    if (!tab.sending && d.url.trim()) void k.send(tab.id);
  };
  const res = tab.result?.response ?? null;

  const bar = (
    <form
      className="flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <Select
        value={d.method}
        onChange={(e) => k.update(tab.id, (x) => ({ ...x, method: e.target.value as HttpMethod }))}
        aria-label="HTTP method"
        className={cn(
          'w-[5.5rem] shrink-0 font-mono text-2xs [&>button]:h-7',
          METHOD_CLASS[d.method],
        )}
      >
        {HTTP_METHODS.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </Select>
      <Input
        aria-label="Request URL"
        value={d.url}
        onChange={(e) => {
          const url = e.target.value;
          k.update(tab.id, (x) => ({ ...x, url, params: paramsFromUrl(url, x.params) }));
        }}
        placeholder="https://… or {{baseUrl}}/path"
        spellCheck={false}
        className="h-7 min-w-0 flex-1 font-mono text-xs"
      />
      {tab.sending ? (
        <Button size="xs" type="button" variant="secondary" onClick={() => void k.cancel(tab.id)}>
          <Square /> Stop
        </Button>
      ) : (
        <Button size="xs" type="submit" variant="primary" disabled={!d.url.trim()}>
          <Send /> Send
        </Button>
      )}
    </form>
  );

  return (
    <MiniFrame bar={bar}>
      <div className="flex items-center gap-1.5 px-2 py-1 text-2xs text-fg-muted">
        <span className="min-w-0 truncate" title={d.name}>
          {d.name}
        </span>
        <Select
          value={environmentId ?? ''}
          onChange={(e) => k.setEnvironment(e.target.value || null)}
          aria-label="Environment"
          className="ml-auto w-36 shrink-0 text-2xs [&>button]:h-6"
        >
          <option value="">No environment</option>
          {(environments?.environments ?? []).map((env) => (
            <option key={env.id} value={env.id}>
              {env.name}
            </option>
          ))}
        </Select>
      </div>
      <MiniSection title="Response">
        {tab.error ? (
          <MiniNote tone="danger">{tab.error}</MiniNote>
        ) : tab.result?.error ? (
          <MiniNote tone="danger">{tab.result.error.message}</MiniNote>
        ) : !res ? (
          <MiniNote>{tab.sending ? 'Sending…' : 'Send the request to see the response.'}</MiniNote>
        ) : (
          <div className="flex flex-col gap-1 px-2 pb-2">
            <div className="flex items-center gap-2 text-2xs" aria-label="Response status">
              <span className={cn('font-mono font-semibold', TONE[statusTone(res.status)])}>
                {res.status} {res.statusText}
              </span>
              <span className="text-fg-muted">{formatMs(res.timings.totalMs)}</span>
              <span className="text-fg-muted">{formatSize(res.size)}</span>
            </div>
            <pre
              aria-label="Response body"
              className="max-h-80 overflow-auto rounded border border-border bg-bg p-1.5 font-mono text-[11px] leading-4 break-all whitespace-pre-wrap text-fg"
            >
              {preview(res.body, res.encoding, res.contentType)}
            </pre>
          </div>
        )}
      </MiniSection>
      <MiniSection title="History" count={history?.length} defaultOpen={false}>
        {!history ? (
          <MiniNote>Loading…</MiniNote>
        ) : history.length === 0 ? (
          <MiniNote>Nothing sent yet.</MiniNote>
        ) : (
          <ul aria-label="Request history" className="pb-1">
            {history.slice(0, 10).map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  title={`Open in the current tab: ${h.method} ${h.url}`}
                  onClick={() =>
                    void fetchKarenHistoryEntry(h.id)
                      .then((entry) => useKarenStore.getState().openHistory(entry))
                      .catch((e: unknown) =>
                        notify('error', 'Could not open the request', {
                          description: errorMessage(e),
                        }),
                      )
                  }
                  className="flex h-6 w-full items-center gap-1.5 px-3 text-left hover:bg-surface-hover"
                >
                  <span
                    className={cn(
                      'w-12 shrink-0 font-mono text-2xs font-semibold',
                      METHOD_CLASS[h.method],
                    )}
                  >
                    {h.method}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs">{h.url}</span>
                  <span
                    className={cn(
                      'shrink-0 font-mono text-2xs',
                      h.status === null ? 'text-danger' : TONE[statusTone(h.status)],
                    )}
                  >
                    {h.status ?? 'err'}
                  </span>
                  <span className="shrink-0 text-2xs text-fg-subtle">
                    {formatRelativeTime(Date.parse(h.sentAt))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </MiniSection>
    </MiniFrame>
  );
}

function preview(body: string, encoding: 'text' | 'base64', contentType: string): string {
  if (encoding === 'base64') return `(${contentType || 'binary'} body: open it in K.A.R.E.N.)`;
  if (!body) return '(empty body)';
  const text = isJsonType(contentType) || /^\s*[[{]/.test(body) ? prettyJsonText(body) : body;
  return text.length > BODY_PREVIEW
    ? `${text.slice(0, BODY_PREVIEW)}\n… (the rest is in K.A.R.E.N.)`
    : text;
}
