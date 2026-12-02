import {
  objectNameSchema,
  PARAMETER_MODES,
  ROUTINE_DATA_ACCESS,
  routineDataTypeSchema,
  SQL_SECURITY_TYPES,
  TRIGGER_EVENTS,
  TRIGGER_TIMINGS,
  VIEW_ALGORITHMS,
  VIEW_CHECK_OPTIONS,
  type CharsetList,
  type DatabaseSchema,
  type ManageApplyResult,
  type ManageOperation,
} from '@jarvis/shared';
import { Plus, X } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { listCharsets } from '@/api/manage';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useConnectionStore } from '@/stores/connection-store';
import { ChangeDialog } from './change-dialog';
import { describeError } from './describe-error';

interface DialogBaseProps {
  onClose: () => void;
  onApplied?: (result: ManageApplyResult) => void;
}

/** Client-side check of a new name with the shared rules; the server checks again. */
function nameError(name: string): string | undefined {
  if (name === '') return undefined;
  const result = objectNameSchema.safeParse(name);
  return result.success ? undefined : result.error.issues[0]?.message;
}

function typeError(type: string): string | undefined {
  if (type.trim() === '') return undefined;
  const result = routineDataTypeSchema.safeParse(type);
  return result.success ? undefined : result.error.issues[0]?.message;
}

const monoArea = 'min-h-40 font-mono text-xs leading-relaxed';

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------

export function CreateDatabaseDialog({ onClose, onApplied }: DialogBaseProps) {
  const id = useId();
  const connectionId = useConnectionStore((s) => s.activeId);
  const [name, setName] = useState('');
  const [charset, setCharset] = useState('');
  const [collation, setCollation] = useState('');
  const [list, setList] = useState<CharsetList | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    listCharsets(connectionId, controller.signal).then(setList, (error: unknown) => {
      if (!controller.signal.aborted) setListError(describeError(error));
    });
    return () => controller.abort();
  }, [connectionId]);

  const effectiveCharset = charset || list?.defaultCharset || '';
  const collations = useMemo(
    () => (list?.collations ?? []).filter((c) => c.charset === effectiveCharset),
    [list, effectiveCharset],
  );
  const error = nameError(name);
  const operation: ManageOperation | null =
    name && !error
      ? {
          action: 'createDatabase',
          name,
          ...(charset ? { charset } : {}),
          ...(collation ? { collation } : {}),
        }
      : null;

  return (
    <ChangeDialog
      title="New database"
      description="Creates an empty database on this server."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field label="Name" htmlFor={`${id}-name`} error={error}>
        <Input
          id={`${id}-name`}
          value={name}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
          aria-invalid={error ? true : undefined}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Character set"
          htmlFor={`${id}-charset`}
          optional
          hint={listError ?? undefined}
        >
          <Select
            id={`${id}-charset`}
            value={charset}
            aria-label="Character set"
            disabled={!list}
            onChange={(e) => {
              setCharset(e.target.value);
              setCollation('');
            }}
          >
            <option value="">
              Server default{list?.defaultCharset ? ` (${list.defaultCharset})` : ''}
            </option>
            {list?.charsets.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} — {c.description}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Collation" htmlFor={`${id}-collation`} optional>
          <Select
            id={`${id}-collation`}
            value={collation}
            aria-label="Collation"
            disabled={!list}
            onChange={(e) => setCollation(e.target.value)}
          >
            <option value="">Default for {effectiveCharset || 'the character set'}</option>
            {collations.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
                {c.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Tables (copy) and views
// ---------------------------------------------------------------------------

/** A single new name: copy table structure, rename view. */
export function NameDialog({
  onClose,
  onApplied,
  title,
  description,
  label,
  initial,
  build,
}: DialogBaseProps & {
  title: string;
  description: string;
  label: string;
  initial: string;
  build: (name: string) => ManageOperation;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const error = nameError(name);
  return (
    <ChangeDialog
      title={title}
      description={description}
      operation={name && !error && name !== initial ? build(name) : null}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field label={label} htmlFor={`${id}-name`} error={error}>
        <Input
          id={`${id}-name`}
          value={name}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
          aria-invalid={error ? true : undefined}
        />
      </Field>
    </ChangeDialog>
  );
}

export function ViewDialog({
  onClose,
  onApplied,
  database,
}: DialogBaseProps & { database: string }) {
  const id = useId();
  const [name, setName] = useState('');
  const [select, setSelect] = useState('');
  const [orReplace, setOrReplace] = useState(false);
  const [algorithm, setAlgorithm] = useState<(typeof VIEW_ALGORITHMS)[number]>('UNDEFINED');
  const [security, setSecurity] = useState<(typeof SQL_SECURITY_TYPES)[number]>('DEFINER');
  const [checkOption, setCheckOption] = useState<(typeof VIEW_CHECK_OPTIONS)[number]>('NONE');
  const error = nameError(name);
  const operation: ManageOperation | null =
    name && !error && select.trim()
      ? {
          action: 'createView',
          database,
          name,
          select,
          orReplace,
          algorithm,
          security,
          checkOption,
        }
      : null;

  return (
    <ChangeDialog
      title="New view"
      description={
        <>
          A saved SELECT in <span className="font-mono text-fg">{database}</span>. Table names
          without a database refer to {database}.
        </>
      }
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      <div className="grid grid-cols-[1fr_auto] items-end gap-3">
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
          />
        </Field>
        <label className="flex h-8 items-center gap-2 text-xs text-fg">
          <Checkbox checked={orReplace} onChange={(e) => setOrReplace(e.target.checked)} />
          Or replace an existing view
        </label>
      </div>
      <Field
        label="SELECT statement"
        htmlFor={`${id}-select`}
        hint="Exactly one read-only SELECT (WITH … SELECT is fine). No trailing statements."
      >
        <Textarea
          id={`${id}-select`}
          value={select}
          spellCheck={false}
          className={monoArea}
          placeholder="SELECT id, name FROM customers WHERE active = 1"
          onChange={(e) => setSelect(e.target.value)}
        />
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="Algorithm" htmlFor={`${id}-algorithm`}>
          <Select
            id={`${id}-algorithm`}
            value={algorithm}
            aria-label="Algorithm"
            onChange={(e) => setAlgorithm(e.target.value as typeof algorithm)}
          >
            {VIEW_ALGORITHMS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="SQL security" htmlFor={`${id}-security`}>
          <Select
            id={`${id}-security`}
            value={security}
            aria-label="SQL security"
            onChange={(e) => setSecurity(e.target.value as typeof security)}
          >
            {SQL_SECURITY_TYPES.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Check option" htmlFor={`${id}-check`}>
          <Select
            id={`${id}-check`}
            value={checkOption}
            aria-label="Check option"
            onChange={(e) => setCheckOption(e.target.value as typeof checkOption)}
          >
            {VIEW_CHECK_OPTIONS.map((a) => (
              <option key={a} value={a}>
                {a === 'NONE' ? 'None' : `WITH ${a} CHECK OPTION`}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Procedures and functions
// ---------------------------------------------------------------------------

interface ParameterDraft {
  key: number;
  mode: (typeof PARAMETER_MODES)[number];
  name: string;
  type: string;
}

export function RoutineDialog({
  onClose,
  onApplied,
  database,
  kind,
}: DialogBaseProps & { database: string; kind: 'procedure' | 'function' }) {
  const id = useId();
  const isFunction = kind === 'function';
  const [name, setName] = useState('');
  const [parameters, setParameters] = useState<ParameterDraft[]>([]);
  const [nextKey, setNextKey] = useState(1);
  const [returns, setReturns] = useState('');
  const [deterministic, setDeterministic] = useState(false);
  const [dataAccess, setDataAccess] = useState<(typeof ROUTINE_DATA_ACCESS)[number]>(
    isFunction ? 'READS SQL DATA' : 'CONTAINS SQL',
  );
  const [security, setSecurity] = useState<(typeof SQL_SECURITY_TYPES)[number]>('DEFINER');
  const [comment, setComment] = useState('');
  const [body, setBody] = useState('');

  const error = nameError(name);
  const returnsError = typeError(returns);
  const parameterErrors = parameters.map((p) => nameError(p.name) ?? typeError(p.type));
  const parametersComplete = parameters.every(
    (p, i) => p.name !== '' && p.type.trim() !== '' && !parameterErrors[i],
  );
  const complete =
    name !== '' &&
    !error &&
    parametersComplete &&
    body.trim() !== '' &&
    (!isFunction || (returns.trim() !== '' && !returnsError));
  const operation: ManageOperation | null = complete
    ? {
        action: 'createRoutine',
        database,
        kind,
        name,
        parameters: parameters.map((p) => ({ name: p.name, mode: p.mode, type: p.type })),
        ...(isFunction ? { returns } : {}),
        deterministic,
        dataAccess,
        security,
        comment,
        body,
      }
    : null;

  const update = (key: number, patch: Partial<ParameterDraft>) =>
    setParameters((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  return (
    <ChangeDialog
      title={isFunction ? 'New function' : 'New procedure'}
      description={
        <>
          Stored in <span className="font-mono text-fg">{database}</span>. The body is one statement
          or a BEGIN … END block; no DELIMITER is needed.
        </>
      }
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      <div className={isFunction ? 'grid grid-cols-2 gap-3' : ''}>
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
          />
        </Field>
        {isFunction && (
          <Field label="Returns" htmlFor={`${id}-returns`} error={returnsError}>
            <Input
              id={`${id}-returns`}
              value={returns}
              spellCheck={false}
              placeholder="DECIMAL(10,2)"
              className="font-mono"
              onChange={(e) => setReturns(e.target.value)}
              aria-invalid={returnsError ? true : undefined}
            />
          </Field>
        )}
      </div>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-xs font-medium text-fg">Parameters</legend>
        {parameters.length === 0 && <p className="text-2xs text-fg-subtle">No parameters.</p>}
        {parameters.map((p, index) => (
          <div key={p.key} className="flex items-start gap-1.5">
            {!isFunction && (
              <Select
                value={p.mode}
                aria-label={`Mode of parameter ${index + 1}`}
                className="w-24"
                onChange={(e) => update(p.key, { mode: e.target.value as ParameterDraft['mode'] })}
              >
                {PARAMETER_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            )}
            <Input
              value={p.name}
              placeholder="name"
              spellCheck={false}
              aria-label={`Name of parameter ${index + 1}`}
              className="h-7 font-mono text-xs"
              onChange={(e) => update(p.key, { name: e.target.value })}
              aria-invalid={p.name && nameError(p.name) ? true : undefined}
            />
            <Input
              value={p.type}
              placeholder="INT"
              spellCheck={false}
              aria-label={`Type of parameter ${index + 1}`}
              className="h-7 font-mono text-xs"
              onChange={(e) => update(p.key, { type: e.target.value })}
              aria-invalid={typeError(p.type) ? true : undefined}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove parameter ${index + 1}`}
              onClick={() => setParameters((ps) => ps.filter((x) => x.key !== p.key))}
            >
              <X />
            </Button>
          </div>
        ))}
        {parameterErrors.some(Boolean) && (
          <p className="text-2xs text-danger">{parameterErrors.find(Boolean)}</p>
        )}
        <Button
          size="xs"
          className="self-start"
          onClick={() => {
            setParameters((ps) => [...ps, { key: nextKey, mode: 'IN', name: '', type: '' }]);
            setNextKey((k) => k + 1);
          }}
        >
          <Plus /> Add parameter
        </Button>
      </fieldset>

      <div className="grid grid-cols-[auto_1fr_1fr] items-end gap-3">
        <label className="flex h-8 items-center gap-2 text-xs text-fg">
          <Checkbox checked={deterministic} onChange={(e) => setDeterministic(e.target.checked)} />
          Deterministic
        </label>
        <Field label="Data access" htmlFor={`${id}-access`}>
          <Select
            id={`${id}-access`}
            value={dataAccess}
            aria-label="Data access"
            onChange={(e) => setDataAccess(e.target.value as typeof dataAccess)}
          >
            {ROUTINE_DATA_ACCESS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="SQL security" htmlFor={`${id}-security`}>
          <Select
            id={`${id}-security`}
            value={security}
            aria-label="SQL security"
            onChange={(e) => setSecurity(e.target.value as typeof security)}
          >
            {SQL_SECURITY_TYPES.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Comment" htmlFor={`${id}-comment`} optional>
        <Input
          id={`${id}-comment`}
          value={comment}
          maxLength={1024}
          onChange={(e) => setComment(e.target.value)}
        />
      </Field>
      <Field label="Body" htmlFor={`${id}-body`}>
        <Textarea
          id={`${id}-body`}
          value={body}
          spellCheck={false}
          className={monoArea}
          placeholder={
            isFunction ? 'RETURN amount * 1.2' : 'BEGIN\n  SELECT COUNT(*) FROM orders;\nEND'
          }
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export function TriggerDialog({
  onClose,
  onApplied,
  schema,
  initialTable,
}: DialogBaseProps & { schema: DatabaseSchema; initialTable?: string }) {
  const id = useId();
  const tables = schema.tables.filter((t) => t.type === 'table').map((t) => t.name);
  const [name, setName] = useState('');
  const [table, setTable] = useState(initialTable ?? tables[0] ?? '');
  const [timing, setTiming] = useState<(typeof TRIGGER_TIMINGS)[number]>('BEFORE');
  const [event, setEvent] = useState<(typeof TRIGGER_EVENTS)[number]>('INSERT');
  const [body, setBody] = useState('');
  const error = nameError(name);
  const operation: ManageOperation | null =
    name && !error && table && body.trim()
      ? { action: 'createTrigger', database: schema.database, name, table, timing, event, body }
      : null;

  return (
    <ChangeDialog
      title="New trigger"
      description="Runs for each row the chosen statement changes. Use NEW and OLD for the row's values."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
          />
        </Field>
        <Field label="Table" htmlFor={`${id}-table`}>
          <Select
            id={`${id}-table`}
            value={table}
            aria-label="Table"
            onChange={(e) => setTable(e.target.value)}
          >
            {tables.length === 0 && <option value="">No tables</option>}
            {tables.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Timing" htmlFor={`${id}-timing`}>
          <Select
            id={`${id}-timing`}
            value={timing}
            aria-label="Timing"
            onChange={(e) => setTiming(e.target.value as typeof timing)}
          >
            {TRIGGER_TIMINGS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Event" htmlFor={`${id}-event`}>
          <Select
            id={`${id}-event`}
            value={event}
            aria-label="Event"
            onChange={(e) => setEvent(e.target.value as typeof event)}
          >
            {TRIGGER_EVENTS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Body" htmlFor={`${id}-body`}>
        <Textarea
          id={`${id}-body`}
          value={body}
          spellCheck={false}
          className={monoArea}
          placeholder="SET NEW.updated_at = NOW()"
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
    </ChangeDialog>
  );
}
