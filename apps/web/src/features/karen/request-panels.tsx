import {
  HTTP_METHODS,
  KAREN_TEST_KINDS,
  KAREN_TEST_OPS,
  type HttpMethod,
  type KarenAuth,
  type KarenBody,
  type KarenRequestDraft,
  type KarenSettings,
  type KarenTest,
} from '@jarvis/shared';
import { Plus, Trash2, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { KeyValueTable } from './key-value-table';
import { isJson, prettyJsonText, rowId, TEST_KIND_LABEL, TEST_OP_LABEL } from './model';
import { VariableText } from './variable-text';

/** Literal classes (Tailwind needs them whole) colouring the Select's button. */
const METHOD_SELECT_CLASS: Record<HttpMethod, string> = {
  GET: '[&>button]:text-success',
  POST: '[&>button]:text-warning',
  PUT: '[&>button]:text-accent',
  PATCH: '[&>button]:text-accent',
  DELETE: '[&>button]:text-danger',
  HEAD: '[&>button]:text-fg-muted',
  OPTIONS: '[&>button]:text-fg-muted',
};

export function MethodSelect({
  value,
  onChange,
}: {
  value: HttpMethod;
  onChange: (m: HttpMethod) => void;
}) {
  return (
    <Select
      value={value}
      onChange={(e) => onChange(e.target.value as HttpMethod)}
      aria-label="HTTP method"
      className={cn(
        'w-28 font-mono [&>button]:h-8 [&>button]:font-semibold',
        METHOD_SELECT_CLASS[value],
      )}
    >
      {HTTP_METHODS.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
    </Select>
  );
}

type Patch = (fn: (d: KarenRequestDraft) => KarenRequestDraft) => void;

export function AuthPanel({
  auth,
  patch,
  variables,
}: {
  auth: KarenAuth;
  patch: Patch;
  variables: Set<string>;
}) {
  const set = (next: KarenAuth) => patch((d) => ({ ...d, auth: next }));
  return (
    <div className="flex max-w-2xl flex-col gap-4 p-4">
      <Field label="Type" htmlFor="auth-type">
        <Select
          id="auth-type"
          value={auth.type}
          onChange={(e) => {
            const t = e.target.value as KarenAuth['type'];
            if (t === auth.type) return;
            set(
              t === 'bearer'
                ? { type: 'bearer', token: '', prefix: 'Bearer' }
                : t === 'basic'
                  ? { type: 'basic', username: '', password: '' }
                  : t === 'apikey'
                    ? { type: 'apikey', key: 'X-API-Key', value: '', in: 'header' }
                    : { type: 'none' },
            );
          }}
          className="w-56"
        >
          <option value="none">No auth</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic auth</option>
          <option value="apikey">API key</option>
        </Select>
      </Field>
      {auth.type === 'none' && (
        <p className="text-xs text-fg-muted">
          No Authorization header is added. Headers you set by hand are still sent.
        </p>
      )}
      {auth.type === 'bearer' && (
        <>
          <LabeledVar
            label="Token"
            value={auth.token}
            onChange={(token) => set({ ...auth, token })}
            variables={variables}
            placeholder="{{token}}"
          />
          <LabeledVar
            label="Prefix"
            value={auth.prefix}
            onChange={(prefix) => set({ ...auth, prefix })}
            variables={variables}
          />
          <p className="text-2xs text-fg-subtle">
            Sent as Authorization: {auth.prefix || ''} &lt;token&gt;
          </p>
        </>
      )}
      {auth.type === 'basic' && (
        <>
          <LabeledVar
            label="Username"
            value={auth.username}
            onChange={(username) => set({ ...auth, username })}
            variables={variables}
          />
          <LabeledVar
            label="Password"
            value={auth.password}
            onChange={(password) => set({ ...auth, password })}
            variables={variables}
            placeholder="{{password}}"
          />
          <p className="text-2xs text-fg-subtle">
            Tip: keep passwords in a secret environment variable; the saved request then holds only{' '}
            <code className="font-mono">{'{{password}}'}</code>.
          </p>
        </>
      )}
      {auth.type === 'apikey' && (
        <>
          <LabeledVar
            label="Key"
            value={auth.key}
            onChange={(key) => set({ ...auth, key })}
            variables={variables}
          />
          <LabeledVar
            label="Value"
            value={auth.value}
            onChange={(value) => set({ ...auth, value })}
            variables={variables}
            placeholder="{{apiKey}}"
          />
          <div className="flex flex-col gap-1.5">
            <Label>Add to</Label>
            <SegmentedControl
              aria-label="Where to add the API key"
              value={auth.in}
              onChange={(where) => set({ ...auth, in: where })}
              options={[
                { value: 'header', label: 'Header' },
                { value: 'query', label: 'Query params' },
              ]}
            />
          </div>
        </>
      )}
    </div>
  );
}

function LabeledVar({
  label,
  value,
  onChange,
  variables,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  variables: Set<string>;
  placeholder?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <div className="rounded-md border border-border bg-surface">
        <VariableText
          value={value}
          onChange={onChange}
          ariaLabel={label}
          variables={variables}
          placeholder={placeholder}
          className="h-8"
        />
      </div>
    </div>
  );
}

const BODY_MODES: { value: KarenBody['mode']; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'json', label: 'JSON' },
  { value: 'raw', label: 'Text' },
  { value: 'urlencoded', label: 'URL-encoded' },
  { value: 'form', label: 'Multipart' },
];

export function BodyPanel({
  body,
  method,
  patch,
  variables,
}: {
  body: KarenBody;
  method: HttpMethod;
  patch: Patch;
  variables: Set<string>;
}) {
  const set = (next: Partial<KarenBody>) => patch((d) => ({ ...d, body: { ...d.body, ...next } }));
  const invalidJson =
    body.mode === 'json' &&
    body.text.trim() !== '' &&
    !/\{\{/.test(body.text) &&
    !isJson(body.text);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2">
        <SegmentedControl
          aria-label="Body type"
          value={body.mode}
          onChange={(mode) => set({ mode })}
          options={BODY_MODES}
        />
        {body.mode === 'raw' && (
          <Input
            aria-label="Content type"
            value={body.contentType}
            onChange={(e) => set({ contentType: e.target.value })}
            className="h-7 w-56 font-mono text-xs"
            placeholder="text/plain"
          />
        )}
        {body.mode === 'json' && (
          <Button
            size="xs"
            variant="ghost"
            disabled={!isJson(body.text)}
            onClick={() => set({ text: prettyJsonText(body.text) })}
          >
            <WandSparkles /> Format
          </Button>
        )}
        {invalidJson && <span className="text-2xs text-danger">Not valid JSON</span>}
        {(method === 'GET' || method === 'HEAD') && body.mode !== 'none' && (
          <span className="text-2xs text-warning">
            {method} requests cannot send a body; it will be left out.
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {body.mode === 'none' && (
          <p className="p-4 text-xs text-fg-muted">This request has no body.</p>
        )}
        {(body.mode === 'json' || body.mode === 'raw') && (
          <Textarea
            aria-label="Request body"
            value={body.text}
            onChange={(e) => set({ text: e.target.value })}
            spellCheck={false}
            placeholder={body.mode === 'json' ? '{\n  "name": "{{name}}"\n}' : ''}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !e.shiftKey) {
                e.preventDefault();
                const t = e.currentTarget;
                const { selectionStart: a, selectionEnd: b } = t;
                const next = `${t.value.slice(0, a)}  ${t.value.slice(b)}`;
                set({ text: next });
                requestAnimationFrame(() => t.setSelectionRange(a + 2, a + 2));
              }
            }}
            className="h-full min-h-40 w-full resize-none rounded-none border-0 font-mono text-xs leading-relaxed focus-visible:ring-0"
          />
        )}
        {(body.mode === 'urlencoded' || body.mode === 'form') && (
          <KeyValueTable
            label="Form fields"
            rows={body.fields}
            onChange={(fields) => set({ fields })}
            variables={variables}
          />
        )}
      </div>
    </div>
  );
}

export function TestsPanel({ tests, patch }: { tests: KarenTest[]; patch: Patch }) {
  const set = (next: KarenTest[]) => patch((d) => ({ ...d, tests: next }));
  const edit = (id: string, p: Partial<KarenTest>) =>
    set(tests.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const add = () =>
    set([
      ...tests,
      { id: rowId(), enabled: true, kind: 'status', target: '', op: 'equals', value: '200' },
    ]);
  return (
    <div className="flex flex-col gap-2 p-4">
      <p className="text-xs text-fg-muted">
        Checks run on every response. They need no code: pick what to look at and what it should be.
      </p>
      {tests.map((t) => {
        const needsTarget = t.kind === 'header' || t.kind === 'jsonPath';
        const needsValue = t.op !== 'exists' && t.op !== 'notExists';
        return (
          <div
            key={t.id}
            className={cn('flex flex-wrap items-center gap-2', !t.enabled && 'opacity-55')}
          >
            <Checkbox
              checked={t.enabled}
              onChange={(e) => edit(t.id, { enabled: e.target.checked })}
              aria-label="Enable check"
            />
            <Select
              value={t.kind}
              onChange={(e) => edit(t.id, { kind: e.target.value as KarenTest['kind'] })}
              aria-label="Check"
              className="h-7 w-44 text-xs"
            >
              {KAREN_TEST_KINDS.map((k) => (
                <option key={k} value={k}>
                  {TEST_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
            {needsTarget && (
              <Input
                aria-label={t.kind === 'header' ? 'Header name' : 'JSON path'}
                value={t.target}
                onChange={(e) => edit(t.id, { target: e.target.value })}
                placeholder={t.kind === 'header' ? 'Content-Type' : '$.data.id'}
                className="h-7 w-48 font-mono text-xs"
              />
            )}
            <Select
              value={t.op}
              onChange={(e) => edit(t.id, { op: e.target.value as KarenTest['op'] })}
              aria-label="Comparison"
              className="h-7 w-40 text-xs"
            >
              {KAREN_TEST_OPS.map((o) => (
                <option key={o} value={o}>
                  {TEST_OP_LABEL[o]}
                </option>
              ))}
            </Select>
            {needsValue && (
              <Input
                aria-label="Expected value"
                value={t.value}
                onChange={(e) => edit(t.id, { value: e.target.value })}
                className="h-7 w-48 font-mono text-xs"
              />
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Remove check"
              onClick={() => set(tests.filter((x) => x.id !== t.id))}
            >
              <Trash2 />
            </Button>
          </div>
        );
      })}
      <div>
        <Button size="sm" onClick={add}>
          <Plus /> Add check
        </Button>
      </div>
    </div>
  );
}

export function SettingsPanel({ settings, patch }: { settings: KarenSettings; patch: Patch }) {
  const set = (next: Partial<KarenSettings>) =>
    patch((d) => ({ ...d, settings: { ...d.settings, ...next } }));
  return (
    <div className="flex max-w-xl flex-col gap-4 p-4">
      <Field label="Timeout (seconds)" htmlFor="karen-timeout" hint="From 0.1 to 600 seconds.">
        <Input
          id="karen-timeout"
          inputMode="decimal"
          defaultValue={String(settings.timeoutMs / 1000)}
          onBlur={(e) => {
            const s = Number(e.target.value);
            if (Number.isFinite(s))
              set({ timeoutMs: Math.round(Math.min(600, Math.max(0.1, s)) * 1000) });
            e.target.value = String(
              Math.min(600, Math.max(0.1, Number.isFinite(s) ? s : settings.timeoutMs / 1000)),
            );
          }}
          className="w-32 font-mono"
        />
      </Field>
      <div className="flex items-center justify-between gap-6 rounded-md border border-border p-3">
        <div>
          <Label htmlFor="karen-redirects">Follow redirects</Label>
          <p className="text-2xs text-fg-muted">
            Off shows the 3xx response itself, with its Location header.
          </p>
        </div>
        <Switch
          id="karen-redirects"
          checked={settings.followRedirects}
          onCheckedChange={(followRedirects) => set({ followRedirects })}
        />
      </div>
    </div>
  );
}
