import type { RedisEdit, RedisKeyDetail } from '@jarvis/shared';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  WandSparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { editRedis, fetchRedisKey } from '@/api/homer';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { FormDialog, type FormDialogSpec } from '@/components/ui/form-dialog';
import { useHomerStore } from './homer-store';
import {
  formatBytes,
  formatTtl,
  numberField,
  parseFields,
  positiveInt,
  prettyJson,
  TYPE_CLASS,
  TYPE_LABEL,
} from './model';

const PAGE = 200;

type Load =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; detail: RedisKeyDetail };

type Edit = RedisEdit extends infer E ? (E extends unknown ? Omit<E, 'db' | 'key'> : never) : never;

/** The selected key: metadata, TTL/rename/delete, and an editor per type. */
export function KeyDetail({
  connectionId,
  db,
  keyName,
  readOnly,
}: {
  connectionId: string;
  db: number;
  keyName: string;
  readOnly: boolean;
}) {
  const version = useHomerStore((s) => s.version);
  const bump = useHomerStore((s) => s.bump);
  const selectKey = useHomerStore((s) => s.selectKey);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<{ for: string; load: Load }>({
    for: '',
    load: { status: 'loading' },
  });
  const [form, setForm] = useState<FormDialogSpec | null>(null);
  const [deleting, setDeleting] = useState(false);
  const requestKey = `${connectionId}:${db}:${keyName}:${offset}:${version}:${reload}`;

  useEffect(() => {
    const controller = new AbortController();
    fetchRedisKey(connectionId, { db, key: keyName, offset, limit: PAGE }, controller.signal).then(
      (detail) => setState({ for: requestKey, load: { status: 'ready', detail } }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ for: requestKey, load: { status: 'error', message: errorMessage(error) } });
      },
    );
    return () => controller.abort();
  }, [connectionId, db, keyName, offset, requestKey]);

  const load: Load = state.for === requestKey ? state.load : { status: 'loading' };
  // Keep showing the previous detail while the next page loads.
  const [last, setLast] = useState<RedisKeyDetail | null>(null);
  if (load.status === 'ready' && last !== load.detail) setLast(load.detail);
  const detail = load.status === 'ready' ? load.detail : last?.key === keyName ? last : null;

  const run = async (edit: Edit, success?: string) => {
    await editRedis(connectionId, { ...edit, db, key: keyName } as RedisEdit);
    if (success) notify('success', success);
    bump();
  };
  const runSafe = (edit: Edit, success?: string) =>
    run(edit, success).catch((err: unknown) =>
      notify('error', 'Redis refused the change', { description: errorMessage(err) }),
    );

  if (!detail) {
    if (load.status === 'error') {
      return (
        <EmptyState
          icon={KeyRound}
          title="Could not open the key"
          description={load.message}
          actions={
            <Button size="sm" onClick={() => setReload((n) => n + 1)}>
              <RefreshCw /> Retry
            </Button>
          }
        />
      );
    }
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        <Spinner /> Loading {keyName}…
      </div>
    );
  }

  const ro = readOnly;
  const paged = detail.value.type !== 'string' && detail.value.type !== 'other';

  return (
    <div className="flex h-full min-w-0 flex-col" aria-label={`Key ${keyName}`}>
      <header className="flex flex-col gap-2 border-b border-border px-4 py-3">
        <div className="flex items-start gap-2">
          <TypeBadge type={detail.type} />
          <h2 className="min-w-0 flex-1 font-mono text-sm break-all text-fg" title={detail.key}>
            {detail.key}
          </h2>
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton
              label="Copy key name"
              onClick={() => void navigator.clipboard?.writeText(detail.key).catch(() => undefined)}
            >
              <Copy />
            </IconButton>
            <IconButton label="Reload" onClick={() => setReload((n) => n + 1)}>
              <RefreshCw
                className={cn(
                  load.status === 'loading' && 'animate-[jarvis-spin_0.8s_linear_infinite]',
                )}
              />
            </IconButton>
            <IconButton
              label="Rename"
              disabled={ro}
              onClick={() =>
                setForm({
                  title: 'Rename key',
                  description: 'Fails if a key with the new name already exists.',
                  submitLabel: 'Rename',
                  fields: [{ name: 'newKey', label: 'New name', initial: detail.key }],
                  onSubmit: async ({ newKey = '' }) => {
                    await run({ op: 'rename', newKey }, `Renamed to ${newKey}`);
                    selectKey(newKey);
                  },
                })
              }
            >
              <Pencil />
            </IconButton>
            <IconButton
              label="Set expiry"
              disabled={ro}
              onClick={() =>
                setForm({
                  title: 'Set expiry',
                  description:
                    'Seconds until Redis deletes the key. Leave empty to keep it forever.',
                  submitLabel: 'Apply',
                  fields: [
                    {
                      name: 'ttl',
                      label: 'TTL (seconds)',
                      optional: true,
                      initial: detail.ttl > 0 ? String(detail.ttl) : '',
                      placeholder: 'No expiry',
                      validate: (v) => (v.trim() === '' ? null : positiveInt(v)),
                    },
                  ],
                  onSubmit: ({ ttl = '' }) =>
                    run(
                      { op: 'expire', ttl: ttl.trim() ? Number(ttl) : null },
                      ttl.trim() ? `Expires in ${formatTtl(Number(ttl))}` : 'Expiry removed',
                    ),
                })
              }
            >
              <Clock />
            </IconButton>
            <IconButton label="Delete key" disabled={ro} onClick={() => setDeleting(true)} danger>
              <Trash2 />
            </IconButton>
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-2xs text-fg-muted">
          <Meta label="TTL">
            <span className={cn(detail.ttl >= 0 && 'text-warning')}>{formatTtl(detail.ttl)}</span>
          </Meta>
          <Meta label={detail.type === 'string' ? 'Length' : 'Entries'}>
            {detail.type === 'string' ? formatBytes(detail.length) : detail.length.toLocaleString()}
          </Meta>
          <Meta label="Memory">{formatBytes(detail.memory)}</Meta>
          {detail.encoding && <Meta label="Encoding">{detail.encoding}</Meta>}
        </dl>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        <ValueEditor
          detail={detail}
          readOnly={ro}
          run={runSafe}
          submit={(edit) => run(edit)}
          setForm={setForm}
        />
      </div>

      {paged && detail.length > PAGE && (
        <footer className="flex items-center justify-between border-t border-border px-4 py-1.5 text-2xs text-fg-muted">
          <span>
            {(detail.offset + 1).toLocaleString()}–
            {Math.min(detail.offset + PAGE, detail.length).toLocaleString()} of{' '}
            {detail.length.toLocaleString()}
          </span>
          <span className="flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE))}
            >
              <ChevronLeft /> Previous
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={offset + PAGE >= detail.length}
              onClick={() => setOffset(offset + PAGE)}
            >
              Next <ChevronRight />
            </Button>
          </span>
        </footer>
      )}

      <FormDialog spec={form} onClose={() => setForm(null)} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${detail.key}?`}
        description="The key and its value are removed from Redis. This cannot be undone."
        confirmLabel="Delete key"
        destructive
        onConfirm={async () => {
          try {
            await editRedis(connectionId, { op: 'delete', db, keys: [keyName] });
            selectKey(null);
            bump();
            notify('success', `Deleted ${keyName}`);
          } catch (err) {
            notify('error', 'Could not delete', { description: errorMessage(err) });
          }
        }}
      />
    </div>
  );
}

function ValueEditor({
  detail,
  readOnly,
  run,
  submit,
  setForm,
}: {
  detail: RedisKeyDetail;
  readOnly: boolean;
  /** Runs an edit and reports failures as a toast. */
  run: (edit: Edit, success?: string) => Promise<unknown>;
  /** Runs an edit and rejects on failure, so a dialog stays open with the error. */
  submit: (edit: Edit) => Promise<unknown>;
  setForm: (spec: FormDialogSpec) => void;
}) {
  const v = detail.value;

  switch (v.type) {
    case 'string':
      return (
        <StringEditor
          key={detail.key}
          value={v.value}
          binary={v.binary}
          readOnly={readOnly}
          run={run}
        />
      );
    case 'other':
      return (
        <div className="p-4">
          <p className="mb-2 text-xs text-fg-muted">
            {v.redisType} is a module type. Use the console to work with it.
          </p>
          {v.value !== null && (
            <pre className="rounded-md border border-border bg-surface p-3 font-mono text-xs whitespace-pre-wrap text-fg">
              {prettyJson(v.value) ?? v.value}
            </pre>
          )}
        </div>
      );
    case 'hash':
      return (
        <RowTable
          columns={['Field', 'Value']}
          rows={v.fields.map((f) => ({ id: f.field, cells: [f.field, f.value] }))}
          readOnly={readOnly}
          addLabel="Add field"
          onAdd={() =>
            setForm({
              title: 'Add field',
              submitLabel: 'Add',
              fields: [
                { name: 'field', label: 'Field' },
                { name: 'value', label: 'Value', multiline: true, optional: true },
              ],
              onSubmit: ({ field = '', value = '' }) => submit({ op: 'hashSet', field, value }),
            })
          }
          onEdit={(row) =>
            setForm({
              title: 'Edit field',
              submitLabel: 'Save',
              fields: [
                { name: 'field', label: 'Field', initial: row.cells[0] },
                {
                  name: 'value',
                  label: 'Value',
                  multiline: true,
                  optional: true,
                  initial: row.cells[1],
                },
              ],
              onSubmit: ({ field = '', value = '' }) =>
                submit({ op: 'hashSet', field, value, oldField: row.id }),
            })
          }
          onDelete={(row) => run({ op: 'hashDelete', fields: [row.id] }, `Deleted field ${row.id}`)}
        />
      );
    case 'list':
      return (
        <RowTable
          columns={['Index', 'Value']}
          rows={v.items.map((item, i) => ({
            id: String(detail.offset + i),
            cells: [String(detail.offset + i), item],
          }))}
          readOnly={readOnly}
          addLabel="Push item"
          onAdd={() =>
            setForm({
              title: 'Push item',
              description:
                'Type “head” in Where to push to the front (LPUSH); anything else appends (RPUSH).',
              submitLabel: 'Push',
              fields: [
                { name: 'value', label: 'Value', multiline: true, optional: true },
                { name: 'end', label: 'Where', initial: 'tail', placeholder: 'head or tail' },
              ],
              onSubmit: ({ value = '', end = 'tail' }) =>
                submit({ op: 'listPush', value, end: end.trim() === 'head' ? 'head' : 'tail' }),
            })
          }
          onEdit={(row) =>
            setForm({
              title: `Edit item ${row.id}`,
              submitLabel: 'Save',
              fields: [
                {
                  name: 'value',
                  label: 'Value',
                  multiline: true,
                  optional: true,
                  initial: row.cells[1],
                },
              ],
              onSubmit: ({ value = '' }) => submit({ op: 'listSet', index: Number(row.id), value }),
            })
          }
          onDelete={(row) =>
            run(
              { op: 'listRemove', index: Number(row.id), value: row.cells[1] ?? '' },
              'Item removed',
            )
          }
        />
      );
    case 'set':
      return (
        <RowTable
          columns={['Member']}
          rows={v.members.map((m) => ({ id: m, cells: [m] }))}
          readOnly={readOnly}
          addLabel="Add member"
          onAdd={() =>
            setForm({
              title: 'Add members',
              description: 'One member per line.',
              submitLabel: 'Add',
              fields: [{ name: 'members', label: 'Members', multiline: true }],
              onSubmit: ({ members = '' }) =>
                submit({ op: 'setAdd', members: members.split(/\r?\n/).filter((m) => m !== '') }),
            })
          }
          onDelete={(row) => run({ op: 'setRemove', members: [row.id] }, 'Member removed')}
        />
      );
    case 'zset':
      return (
        <RowTable
          columns={['Score', 'Member']}
          rows={v.members.map((m) => ({ id: m.member, cells: [String(m.score), m.member] }))}
          readOnly={readOnly}
          addLabel="Add member"
          onAdd={() =>
            setForm({
              title: 'Add member',
              submitLabel: 'Add',
              fields: [
                { name: 'member', label: 'Member' },
                { name: 'score', label: 'Score', initial: '0', validate: numberField },
              ],
              onSubmit: ({ member = '', score = '0' }) =>
                submit({ op: 'zsetAdd', member, score: Number(score) }),
            })
          }
          onEdit={(row) =>
            setForm({
              title: 'Edit member',
              submitLabel: 'Save',
              fields: [
                { name: 'member', label: 'Member', initial: row.id },
                { name: 'score', label: 'Score', initial: row.cells[0], validate: numberField },
              ],
              onSubmit: ({ member = '', score = '0' }) =>
                submit({ op: 'zsetAdd', member, score: Number(score), oldMember: row.id }),
            })
          }
          onDelete={(row) => run({ op: 'zsetRemove', members: [row.id] }, 'Member removed')}
        />
      );
    case 'stream':
      return (
        <RowTable
          columns={['ID', 'Fields']}
          rows={v.entries.map((e) => ({
            id: e.id,
            cells: [
              e.id,
              Object.entries(e.fields)
                .map(([k, val]) => `${k}=${val}`)
                .join('\n'),
            ],
          }))}
          readOnly={readOnly}
          addLabel="Add entry"
          onAdd={() =>
            setForm({
              title: 'Add stream entry',
              description: 'One field=value per line, or a JSON object. The ID is generated (*).',
              submitLabel: 'Add',
              fields: [
                {
                  name: 'fields',
                  label: 'Fields',
                  multiline: true,
                  placeholder: 'event=login\nuser=42',
                  validate: (t) =>
                    parseFields(t) ? null : 'Enter field=value lines or a JSON object',
                },
              ],
              onSubmit: ({ fields = '' }) =>
                submit({ op: 'streamAdd', fields: parseFields(fields)! }),
            })
          }
          onDelete={(row) => run({ op: 'streamDelete', ids: [row.id] }, 'Entry deleted')}
        />
      );
  }
}

function StringEditor({
  value,
  binary,
  readOnly,
  run,
}: {
  value: string;
  binary: boolean;
  readOnly: boolean;
  run: (edit: Edit) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(value);
  const [base, setBase] = useState(value);
  const [saving, setSaving] = useState(false);
  if (base !== value) {
    // The value changed on the server (reload after an edit): take it unless the user is editing.
    setBase(value);
    if (draft === base) setDraft(value);
  }
  const pretty = useMemo(() => prettyJson(draft), [draft]);
  const dirty = draft !== value;
  const editable = !readOnly && !binary;

  const save = async () => {
    setSaving(true);
    await run({ op: 'setString', value: draft, keepTtl: true });
    setSaving(false);
  };

  return (
    <div className="flex h-full flex-col gap-2 p-4">
      {binary && (
        <p className="rounded-md bg-warning-muted px-3 py-2 text-xs text-warning">
          This value is binary or larger than 5 MB, so it is shown escaped and read-only. Use the
          console to change it.
        </p>
      )}
      <Textarea
        aria-label="String value"
        value={draft}
        readOnly={!editable}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 's' && (e.metaKey || e.ctrlKey) && dirty && editable) {
            e.preventDefault();
            void save();
          }
        }}
        className="min-h-40 flex-1 resize-none font-mono text-xs leading-relaxed"
      />
      {editable && (
        <div className="flex items-center justify-end gap-2">
          {pretty !== null && pretty !== draft && (
            <Button size="sm" variant="ghost" onClick={() => setDraft(pretty)}>
              <WandSparkles /> Format JSON
            </Button>
          )}
          {dirty && (
            <Button size="sm" variant="ghost" onClick={() => setDraft(value)}>
              Discard
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty}
            loading={saving}
            onClick={() => void save()}
          >
            <Save /> Save
          </Button>
        </div>
      )}
    </div>
  );
}

interface Row {
  id: string;
  cells: string[];
}

function RowTable({
  columns,
  rows,
  readOnly,
  addLabel,
  onAdd,
  onEdit,
  onDelete,
}: {
  columns: string[];
  rows: Row[];
  readOnly: boolean;
  addLabel: string;
  onAdd: () => void;
  onEdit?: (row: Row) => void;
  onDelete: (row: Row) => Promise<unknown>;
}) {
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? rows.filter((r) => r.cells.some((c) => c.toLowerCase().includes(q))) : rows;
  }, [rows, filter]);
  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-bg px-4 py-2">
        <Input
          aria-label="Filter values"
          placeholder="Filter this page…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-7 max-w-64 text-xs"
        />
        <span className="text-2xs text-fg-subtle">
          {shown.length === rows.length
            ? `${rows.length} shown`
            : `${shown.length} of ${rows.length}`}
        </span>
        <div className="flex-1" />
        {!readOnly && (
          <Button size="sm" onClick={onAdd}>
            <Plus /> {addLabel}
          </Button>
        )}
      </div>
      <table className="w-full table-fixed text-xs">
        <thead className="text-left text-2xs text-fg-subtle uppercase">
          <tr>
            {columns.map((c, i) => (
              <th
                key={c}
                className={cn(
                  'border-b border-border px-4 py-1.5 font-medium',
                  columns.length > 1 && i === 0 && 'w-1/3',
                )}
              >
                {c}
              </th>
            ))}
            {!readOnly && <th className="w-16 border-b border-border" aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="group align-top hover:bg-surface-hover">
              {row.cells.map((cell, i) => (
                <td
                  key={i}
                  className={cn(
                    'border-b border-border px-4 py-1.5 font-mono break-all whitespace-pre-wrap',
                    i === 0 && columns.length > 1 ? 'text-fg-muted' : 'text-fg',
                  )}
                >
                  {cell === '' ? <span className="text-fg-subtle italic">empty</span> : cell}
                </td>
              ))}
              {!readOnly && (
                <td className="border-b border-border px-1 py-1">
                  <span className="flex justify-end gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                    {onEdit && (
                      <IconButton label="Edit" onClick={() => onEdit(row)}>
                        <Pencil />
                      </IconButton>
                    )}
                    <IconButton label="Delete" danger onClick={() => void onDelete(row)}>
                      <Trash2 />
                    </IconButton>
                  </span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="px-4 py-6 text-center text-xs text-fg-muted">Empty.</p>}
    </div>
  );
}

export function TypeBadge({ type, className }: { type: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded px-1.5 font-mono text-[10px] font-semibold tracking-wide',
        TYPE_CLASS[type] ?? 'bg-surface-active text-fg-muted',
        className,
      )}
    >
      {TYPE_LABEL[type] ?? type.toUpperCase()}
    </span>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="font-mono text-fg">{children}</dd>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className={cn(danger && 'hover:text-danger')}
      >
        {children}
      </Button>
    </Tooltip>
  );
}
