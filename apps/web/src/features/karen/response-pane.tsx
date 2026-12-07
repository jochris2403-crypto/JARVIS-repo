import type { KarenResponse, KarenSendResult, KarenTest } from '@jarvis/shared';
import { CircleCheck, CircleX, Copy, Download, Send, TriangleAlert, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { notify } from '@/lib/notify';
import { cn, modKeyLabel } from '@/lib/utils';
import { JsonView } from './json-view';
import {
  formatMs,
  formatSize,
  isJsonType,
  prettyJsonText,
  runTests,
  statusTone,
  METHOD_CLASS,
} from './model';

const TONE_CLASS = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-fg-muted',
} as const;

export function ResponsePane({
  result,
  sending,
  error,
  tests,
  onCancel,
}: {
  result: KarenSendResult | null;
  sending: boolean;
  error: string | null;
  tests: KarenTest[];
  onCancel: () => void;
}) {
  if (sending) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-fg-muted">
        <Spinner /> Sending…
        <Button size="sm" onClick={onCancel}>
          <X /> Cancel
        </Button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <p
          role="alert"
          className="max-w-lg rounded-md bg-danger-muted px-3 py-2 text-xs text-danger"
        >
          {error}
        </p>
      </div>
    );
  }
  if (!result) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-fg-muted">
        <Send className="size-6 text-fg-subtle" />
        <p>Send the request to see the response here.</p>
        <p className="text-2xs text-fg-subtle">
          <Kbd>{modKeyLabel}</Kbd> <Kbd>Enter</Kbd> sends · <Kbd>{modKeyLabel}</Kbd> <Kbd>S</Kbd>{' '}
          saves
        </p>
      </div>
    );
  }
  return <ResultView result={result} tests={tests} />;
}

function ResultView({ result, tests }: { result: KarenSendResult; tests: KarenTest[] }) {
  const res = result.response;
  const results = useMemo(() => (res ? runTests(tests, res) : []), [res, tests]);
  const passed = results.filter((r) => r.pass).length;
  const [tab, setTab] = useState('body');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-1.5 text-xs">
        {res ? (
          <>
            <span
              className={cn('font-mono font-semibold', TONE_CLASS[statusTone(res.status)])}
              aria-label="Status"
            >
              {res.status} {res.statusText}
            </span>
            <span className="text-fg-muted">
              <span className="text-fg-subtle">Time</span>{' '}
              <span className="font-mono text-fg">{formatMs(res.timings.totalMs)}</span>
            </span>
            <span className="text-fg-muted">
              <span className="text-fg-subtle">Size</span>{' '}
              <span className="font-mono text-fg">{formatSize(res.size)}</span>
            </span>
            {res.truncated && <Badge tone="warning">Truncated</Badge>}
            {res.redirected && (
              <span className="min-w-0 truncate text-2xs text-fg-muted" title={res.url}>
                Redirected to <span className="font-mono">{res.url}</span>
              </span>
            )}
            {results.length > 0 && (
              <button type="button" onClick={() => setTab('tests')}>
                <Badge tone={passed === results.length ? 'success' : 'danger'}>
                  {passed}/{results.length} checks passed
                </Badge>
              </button>
            )}
          </>
        ) : (
          <span className="flex items-center gap-1.5 font-medium text-danger">
            <TriangleAlert className="size-3.5" />{' '}
            {result.error?.code === 'CANCELLED' ? 'Cancelled' : 'Request failed'}
          </span>
        )}
        <span className="ml-auto text-2xs text-fg-subtle">
          {new Date(result.sentAt).toLocaleTimeString()}
        </span>
      </div>

      {!res && result.error && (
        <div className="p-4">
          <p role="alert" className="rounded-md bg-danger-muted px-3 py-2 text-xs text-danger">
            {result.error.message}
          </p>
        </div>
      )}

      <Tabs
        value={res ? tab : 'request'}
        onValueChange={setTab}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList aria-label="Response">
          {res && <TabsTrigger value="body">Body</TabsTrigger>}
          {res && (
            <TabsTrigger value="headers">
              Headers <span className="text-fg-subtle">{res.headers.length}</span>
            </TabsTrigger>
          )}
          {res && (
            <TabsTrigger value="tests">
              Checks{' '}
              {results.length > 0 && <span className="text-fg-subtle">{results.length}</span>}
            </TabsTrigger>
          )}
          <TabsTrigger value="request">Request sent</TabsTrigger>
        </TabsList>
        {res && (
          <TabsContent value="body" className="min-h-0 flex-1">
            <BodyView res={res} />
          </TabsContent>
        )}
        {res && (
          <TabsContent value="headers" className="min-h-0 flex-1 overflow-auto">
            <HeaderTable headers={res.headers} />
          </TabsContent>
        )}
        {res && (
          <TabsContent value="tests" className="min-h-0 flex-1 overflow-auto p-3">
            {results.length === 0 ? (
              <p className="text-xs text-fg-muted">
                No checks yet. Add some on the request's Checks tab.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {results.map((r) => (
                  <li key={r.id} className="flex items-start gap-2 text-xs">
                    {r.pass ? (
                      <CircleCheck
                        className="mt-px size-3.5 shrink-0 text-success"
                        aria-label="Passed"
                      />
                    ) : (
                      <CircleX
                        className="mt-px size-3.5 shrink-0 text-danger"
                        aria-label="Failed"
                      />
                    )}
                    <span className="min-w-0">
                      <span className="text-fg">{r.label}</span>
                      {!r.pass && (
                        <span className="block font-mono text-2xs text-fg-muted">
                          got {r.actual}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        )}
        <TabsContent value="request" className="min-h-0 flex-1 overflow-auto p-3 text-xs">
          <p className="font-mono break-all">
            <span className={cn('font-semibold', METHOD_CLASS[result.resolved.method])}>
              {result.resolved.method}
            </span>{' '}
            {result.resolved.url}
          </p>
          {result.resolved.notes.map((n) => (
            <p key={n} className="mt-2 text-2xs text-warning">
              {n}
            </p>
          ))}
          {result.resolved.headers.length > 0 && (
            <div className="mt-3">
              <HeaderTable headers={result.resolved.headers} />
            </div>
          )}
          {result.resolved.body.kind === 'text' && (
            <pre className="mt-3 rounded-md border border-border bg-surface p-2 font-mono text-2xs whitespace-pre-wrap">
              {result.resolved.body.text}
            </pre>
          )}
          {result.resolved.body.kind === 'form' && (
            <div className="mt-3">
              <HeaderTable headers={result.resolved.body.fields} />
            </div>
          )}
          <p className="mt-3 text-2xs text-fg-subtle">Secret variables are masked here.</p>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function HeaderTable({ headers }: { headers: [string, string][] }) {
  return (
    <table className="w-full table-fixed text-xs">
      <tbody>
        {headers.map(([k, v], i) => (
          <tr key={`${k}-${i}`} className="border-b border-border align-top">
            <td className="w-1/3 px-3 py-1 font-mono break-all text-fg-muted">{k}</td>
            <td className="px-3 py-1 font-mono break-all text-fg">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type BodyMode = 'pretty' | 'raw' | 'preview';

function BodyView({ res }: { res: KarenResponse }) {
  const json =
    isJsonType(res.contentType) || (res.encoding === 'text' && /^\s*[[{]/.test(res.body));
  const image = /^image\//i.test(res.contentType);
  const html = /html/i.test(res.contentType);
  const canPreview = image || html;
  const [mode, setMode] = useState<BodyMode>(image ? 'preview' : 'pretty');

  const parsed = useMemo(() => {
    if (!json || res.encoding !== 'text') return undefined;
    try {
      return JSON.parse(res.body) as unknown;
    } catch {
      return undefined;
    }
  }, [json, res]);

  const text = res.encoding === 'text' ? res.body : null;
  const copy = () => {
    if (text === null) return;
    void navigator.clipboard
      ?.writeText(mode === 'pretty' && parsed !== undefined ? prettyJsonText(text) : text)
      .then(
        () => notify('success', 'Response copied'),
        () => undefined,
      );
  };
  const download = () => {
    const bytes =
      res.encoding === 'base64'
        ? Uint8Array.from(atob(res.body), (c) => c.charCodeAt(0))
        : new TextEncoder().encode(res.body);
    const blob = new Blob([bytes], { type: res.contentType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const ext = json
      ? 'json'
      : html
        ? 'html'
        : (res.contentType.split('/')[1]?.split(/[;+]/)[0] ?? 'bin');
    a.download = `response.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1">
        <SegmentedControl
          aria-label="Body view"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'pretty', label: json ? 'Pretty' : 'Text' },
            { value: 'raw', label: 'Raw' },
            ...(canPreview ? [{ value: 'preview' as const, label: 'Preview' }] : []),
          ]}
        />
        <span className="font-mono text-2xs text-fg-subtle">
          {res.contentType || 'no content type'}
        </span>
        <div className="flex-1" />
        {text !== null && (
          <Button size="xs" variant="ghost" onClick={copy}>
            <Copy /> Copy
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={download} disabled={res.size === 0}>
          <Download /> Save
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {res.size === 0 ? (
          <p className="p-4 text-xs text-fg-muted">The response has no body.</p>
        ) : mode === 'preview' && image ? (
          <div className="flex h-full items-center justify-center bg-[repeating-conic-gradient(var(--color-surface-hover)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-4">
            <img
              alt="Response"
              src={
                res.encoding === 'base64'
                  ? `data:${res.contentType};base64,${res.body}`
                  : `data:${res.contentType};charset=utf-8,${encodeURIComponent(res.body)}`
              }
              className="max-h-full max-w-full object-contain"
            />
          </div>
        ) : mode === 'preview' && html && text !== null ? (
          // Sandboxed without scripts: the page is shown, never run.
          <iframe
            title="HTML preview"
            sandbox=""
            srcDoc={text}
            className="h-full w-full bg-white"
          />
        ) : text === null ? (
          <p className="p-4 text-xs text-fg-muted">
            Binary response ({formatSize(res.size)}, {res.contentType || 'unknown type'}). Use Save
            to download it.
          </p>
        ) : mode === 'pretty' && parsed !== undefined ? (
          <JsonView value={parsed} />
        ) : (
          <pre className="p-3 font-mono text-xs break-all whitespace-pre-wrap text-fg">{text}</pre>
        )}
      </div>
    </div>
  );
}
