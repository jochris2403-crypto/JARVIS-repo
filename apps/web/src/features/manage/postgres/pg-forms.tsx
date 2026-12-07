import {
  PG_FUNCTION_LANGUAGES,
  PG_PARAMETER_MODES,
  PG_SECURITY,
  PG_SIGNATURE_TYPE_PATTERN,
  PG_TRIGGER_EVENTS,
  PG_TRIGGER_LEVELS,
  PG_TRIGGER_TIMINGS,
  PG_VOLATILITY,
  pgNameIssue,
  type ManageApplyResult,
  type PgManageOperation,
  type PgSchemaObjects,
  type PgSequenceInfo,
  type PgViewInfo,
} from '@jarvis/shared';
import { Plus, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ChangeDialog } from '../change-dialog';

export interface DialogBaseProps {
  onClose: () => void;
  onApplied?: (result: ManageApplyResult) => void;
}

/** Client-side check of a new name (≤ 63 bytes); the server checks again. */
export function pgNameError(name: string): string | undefined {
  return name === '' ? undefined : (pgNameIssue(name) ?? undefined);
}

function typeError(type: string): string | undefined {
  if (type.trim() === '') return undefined;
  return PG_SIGNATURE_TYPE_PATTERN.test(type.trim())
    ? undefined
    : 'Use a type such as integer, varchar(80), text[] or timestamp with time zone';
}

const monoArea = 'min-h-40 font-mono text-xs leading-relaxed';

/** A checkbox with its label. */
export function CheckField({
  checked,
  onChange,
  children,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 text-xs text-fg">
      <Checkbox checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
      <span className="flex flex-col gap-0.5">
        {children}
        {hint && <span className="text-2xs text-fg-subtle">{hint}</span>}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Generic: a new name, a drop with CASCADE
// ---------------------------------------------------------------------------

export function PgNameDialog({
  onClose,
  onApplied,
  title,
  description,
  label,
  initial,
  build,
}: DialogBaseProps & {
  title: string;
  description?: ReactNode;
  label: string;
  initial: string;
  build: (name: string) => PgManageOperation;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const error = pgNameError(name);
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

/** Drop something, RESTRICT by default; CASCADE drops what depends on it as well. */
export function PgDropDialog({
  onClose,
  onApplied,
  title,
  build,
  children,
}: DialogBaseProps & {
  title: string;
  build: (cascade: boolean) => PgManageOperation;
  children?: ReactNode;
}) {
  const [cascade, setCascade] = useState(false);
  return (
    <ChangeDialog
      title={title}
      operation={build(cascade)}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-xl"
    >
      {children}
      <CheckField
        checked={cascade}
        onChange={setCascade}
        hint="Without it PostgreSQL refuses if views, foreign keys or other objects depend on this."
      >
        CASCADE: also drop everything that depends on it
      </CheckField>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export function CreateSchemaDialog({
  onClose,
  onApplied,
  roles,
  currentUser,
}: DialogBaseProps & { roles: readonly string[]; currentUser: string }) {
  const id = useId();
  const [name, setName] = useState('');
  const [owner, setOwner] = useState('');
  const error =
    pgNameError(name) ?? (/^pg_/i.test(name) ? 'Names starting with pg_ are reserved' : undefined);
  return (
    <ChangeDialog
      title="New schema"
      description="A namespace for tables, views, functions and types in this database."
      operation={name && !error ? { action: 'createSchema', name, owner: owner || null } : null}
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
        />
      </Field>
      <Field
        label="Owner"
        htmlFor={`${id}-owner`}
        optional
        hint={`AUTHORIZATION: the role that owns it. Default: ${currentUser}.`}
      >
        <Select id={`${id}-owner`} value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{currentUser} (you)</option>
          {roles
            .filter((r) => r !== currentUser)
            .map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
        </Select>
      </Field>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export function CopyTableDialog({
  onClose,
  onApplied,
  schema,
  table,
}: DialogBaseProps & { schema: string; table: string }) {
  const id = useId();
  const [name, setName] = useState(`${table}_copy`);
  const [withData, setWithData] = useState(false);
  const error = pgNameError(name);
  return (
    <ChangeDialog
      title={`Copy table ${table}`}
      description="CREATE TABLE … (LIKE … INCLUDING ALL): columns, defaults, constraints and indexes. Foreign keys and triggers are not copied."
      operation={
        name && !error
          ? { action: 'pgCopyTable', database: schema, table, newName: name, withData }
          : null
      }
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field label="New table" htmlFor={`${id}-name`} error={error}>
        <Input
          id={`${id}-name`}
          value={name}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <CheckField
        checked={withData}
        onChange={setWithData}
        hint="INSERT … SELECT, in the same transaction."
      >
        Copy the rows too
      </CheckField>
    </ChangeDialog>
  );
}

export function TruncateDialog({
  onClose,
  onApplied,
  schema,
  table,
}: DialogBaseProps & { schema: string; table: string }) {
  const [restartIdentity, setRestartIdentity] = useState(false);
  const [cascade, setCascade] = useState(false);
  return (
    <ChangeDialog
      title={`Truncate table ${table}`}
      operation={{ action: 'pgTruncateTable', database: schema, table, restartIdentity, cascade }}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-xl"
    >
      <CheckField
        checked={restartIdentity}
        onChange={setRestartIdentity}
        hint="Identity and serial counters start again from their first value."
      >
        RESTART IDENTITY
      </CheckField>
      <CheckField
        checked={cascade}
        onChange={setCascade}
        hint="Also empty every table with a foreign key to this one."
      >
        CASCADE
      </CheckField>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export function PgViewDialog({
  onClose,
  onApplied,
  schema,
  materialized,
  existing,
}: DialogBaseProps & { schema: string; materialized: boolean; existing?: PgViewInfo }) {
  const id = useId();
  const [name, setName] = useState(existing?.name ?? '');
  const [select, setSelect] = useState(existing?.definition.trim() ?? '');
  const [withData, setWithData] = useState(true);
  const error = existing ? undefined : pgNameError(name);
  const kind = materialized ? 'materialized view' : 'view';
  const operation: PgManageOperation | null =
    name && !error && select.trim()
      ? materialized
        ? { action: 'pgCreateMaterializedView', database: schema, name, select, withData }
        : { action: 'pgCreateView', database: schema, name, select, orReplace: !!existing }
      : null;
  return (
    <ChangeDialog
      title={existing ? `Edit view ${existing.name}` : `New ${kind}`}
      description={
        <>
          One read-only SELECT. Unqualified names are looked up in{' '}
          <span className="font-mono text-fg">{schema}</span> first, then public.
          {materialized && ' Its rows are stored and change only when refreshed.'}
        </>
      }
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      {!existing && (
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      )}
      <Field
        label="SELECT"
        htmlFor={`${id}-select`}
        hint={existing ? 'CREATE OR REPLACE: columns may only be added at the end.' : undefined}
      >
        <Textarea
          id={`${id}-select`}
          value={select}
          spellCheck={false}
          className={monoArea}
          placeholder="SELECT id, name FROM customers WHERE active"
          onChange={(e) => setSelect(e.target.value)}
        />
      </Field>
      {materialized && (
        <CheckField
          checked={withData}
          onChange={setWithData}
          hint="Off: WITH NO DATA — reading it fails until the first refresh."
        >
          Fill it now (WITH DATA)
        </CheckField>
      )}
    </ChangeDialog>
  );
}

export function RefreshDialog({
  onClose,
  onApplied,
  schema,
  view,
}: DialogBaseProps & { schema: string; view: PgViewInfo }) {
  const [concurrently, setConcurrently] = useState(false);
  const canConcurrently = view.hasUniqueIndex && view.populated;
  return (
    <ChangeDialog
      title={`Refresh ${view.name}`}
      operation={{
        action: 'pgRefreshMaterializedView',
        database: schema,
        name: view.name,
        concurrently: concurrently && canConcurrently,
      }}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <CheckField
        checked={concurrently && canConcurrently}
        onChange={setConcurrently}
        hint={
          canConcurrently
            ? 'Keeps the view readable while it refreshes.'
            : 'Needs a unique index (without WHERE) and a view that has been filled once.'
        }
      >
        CONCURRENTLY
      </CheckField>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Functions and procedures
// ---------------------------------------------------------------------------

interface ParamDraft {
  key: number;
  name: string;
  mode: (typeof PG_PARAMETER_MODES)[number];
  type: string;
}

const PLPGSQL_TEMPLATE = 'BEGIN\n  RETURN NULL;\nEND';
const TRIGGER_TEMPLATE = 'BEGIN\n  NEW.updated_at := now();\n  RETURN NEW;\nEND';

export function PgFunctionDialog({
  onClose,
  onApplied,
  schema,
}: DialogBaseProps & { schema: string }) {
  const id = useId();
  const [kind, setKind] = useState<'function' | 'procedure'>('function');
  const [name, setName] = useState('');
  const [orReplace, setOrReplace] = useState(false);
  const [params, setParams] = useState<ParamDraft[]>([]);
  const [nextKey, setNextKey] = useState(1);
  const [returns, setReturns] = useState('integer');
  const [language, setLanguage] = useState<(typeof PG_FUNCTION_LANGUAGES)[number]>('plpgsql');
  const [volatility, setVolatility] = useState<(typeof PG_VOLATILITY)[number]>('VOLATILE');
  const [security, setSecurity] = useState<(typeof PG_SECURITY)[number]>('INVOKER');
  const [body, setBody] = useState(PLPGSQL_TEMPLATE);
  const error = pgNameError(name);
  const procedure = kind === 'procedure';
  const returnsError = procedure ? undefined : typeError(returns);
  const paramErrors = params.map(
    (p) => (p.name ? pgNameError(p.name) : undefined) ?? typeError(p.type),
  );
  const valid =
    name &&
    !error &&
    body.trim() &&
    (procedure || (returns.trim() && !returnsError)) &&
    params.every((p, i) => p.type.trim() && !paramErrors[i]);
  const operation: PgManageOperation | null = valid
    ? {
        action: 'pgCreateFunction',
        database: schema,
        kind,
        name,
        orReplace,
        parameters: params.map((p) => ({ name: p.name, mode: p.mode, type: p.type.trim() })),
        returns: procedure ? null : returns.trim(),
        language,
        volatility,
        security,
        body,
      }
    : null;
  const update = (key: number, patch: Partial<ParamDraft>) =>
    setParams((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  return (
    <ChangeDialog
      title={`New ${kind}`}
      description={
        <>
          In <span className="font-mono text-fg">{schema}</span>. JARVIS writes the body between
          dollar quotes it chooses, so write it as it is, without $$.
        </>
      }
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      <div className="grid grid-cols-[1fr_2fr] gap-3">
        <Field label="Kind" htmlFor={`${id}-kind`}>
          <Select
            id={`${id}-kind`}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="function">Function</option>
            <option value="procedure">Procedure</option>
          </Select>
        </Field>
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium">Parameters</span>
        {params.map((p, i) => (
          <div key={p.key} className="flex items-center gap-1.5">
            <Select
              aria-label={`Mode of parameter ${i + 1}`}
              className="w-24"
              value={p.mode}
              onChange={(e) => update(p.key, { mode: e.target.value as ParamDraft['mode'] })}
            >
              {PG_PARAMETER_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
            <Input
              aria-label={`Name of parameter ${i + 1}`}
              placeholder="name"
              value={p.name}
              spellCheck={false}
              className="h-7 font-mono text-xs"
              onChange={(e) => update(p.key, { name: e.target.value })}
            />
            <Input
              aria-label={`Type of parameter ${i + 1}`}
              placeholder="integer"
              value={p.type}
              spellCheck={false}
              aria-invalid={paramErrors[i] ? true : undefined}
              className="h-7 font-mono text-xs"
              onChange={(e) => update(p.key, { type: e.target.value })}
            />
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove parameter ${i + 1}`}
              onClick={() => setParams((list) => list.filter((x) => x.key !== p.key))}
            >
              <X />
            </Button>
          </div>
        ))}
        {paramErrors.find(Boolean) && (
          <p role="alert" className="text-2xs text-danger">
            {paramErrors.find(Boolean)}
          </p>
        )}
        <Button
          size="xs"
          className="self-start"
          onClick={() => {
            setParams((list) => [...list, { key: nextKey, name: '', mode: 'IN', type: 'integer' }]);
            setNextKey((k) => k + 1);
          }}
        >
          <Plus /> Add parameter
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {!procedure && (
          <Field
            label="Returns"
            htmlFor={`${id}-returns`}
            error={returnsError}
            hint="void, trigger, integer, SETOF table…"
          >
            <Input
              id={`${id}-returns`}
              value={returns}
              spellCheck={false}
              className="font-mono"
              onChange={(e) => {
                setReturns(e.target.value);
                if (e.target.value.trim() === 'trigger' && body === PLPGSQL_TEMPLATE) {
                  setBody(TRIGGER_TEMPLATE);
                }
              }}
            />
          </Field>
        )}
        <Field label="Language" htmlFor={`${id}-language`}>
          <Select
            id={`${id}-language`}
            value={language}
            onChange={(e) => setLanguage(e.target.value as typeof language)}
          >
            {PG_FUNCTION_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        {!procedure && (
          <Field label="Volatility" htmlFor={`${id}-volatility`}>
            <Select
              id={`${id}-volatility`}
              value={volatility}
              onChange={(e) => setVolatility(e.target.value as typeof volatility)}
            >
              {PG_VOLATILITY.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Security" htmlFor={`${id}-security`}>
          <Select
            id={`${id}-security`}
            value={security}
            onChange={(e) => setSecurity(e.target.value as typeof security)}
          >
            {PG_SECURITY.map((v) => (
              <option key={v} value={v}>
                {v}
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
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
      <CheckField
        checked={orReplace}
        onChange={setOrReplace}
        hint="CREATE OR REPLACE, for the same argument types."
      >
        Replace if it exists
      </CheckField>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

export function PgTriggerDialog({
  onClose,
  onApplied,
  objects,
  initialTable,
}: DialogBaseProps & { objects: PgSchemaObjects; initialTable?: string }) {
  const id = useId();
  const functions = objects.functions.filter(
    (f) => f.returns === 'trigger' && f.identityArguments === '',
  );
  const targets = [
    ...objects.tables.map((t) => ({ name: t.name, view: false })),
    ...objects.views.filter((v) => !v.materialized).map((v) => ({ name: v.name, view: true })),
  ];
  const [table, setTable] = useState(initialTable ?? targets[0]?.name ?? '');
  const [name, setName] = useState('');
  const [timing, setTiming] = useState<(typeof PG_TRIGGER_TIMINGS)[number]>('BEFORE');
  const [events, setEvents] = useState<(typeof PG_TRIGGER_EVENTS)[number][]>(['INSERT']);
  const [forEach, setForEach] = useState<(typeof PG_TRIGGER_LEVELS)[number]>('ROW');
  const [when, setWhen] = useState('');
  const [fn, setFn] = useState(functions[0]?.name ?? '');
  const error = pgNameError(name);
  const operation: PgManageOperation | null =
    name && !error && table && fn && events.length > 0
      ? {
          action: 'pgCreateTrigger',
          database: objects.schema,
          name,
          table,
          timing,
          events,
          forEach,
          when: when.trim() || null,
          function: fn,
        }
      : null;
  return (
    <ChangeDialog
      title="New trigger"
      description="Runs a trigger function (RETURNS trigger, no parameters) of this schema on every write."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
    >
      {functions.length === 0 && (
        <p className="text-xs text-warning">
          This schema has no trigger function yet. Create a function that RETURNS trigger first.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Table or view" htmlFor={`${id}-table`}>
          <Select id={`${id}-table`} value={table} onChange={(e) => setTable(e.target.value)}>
            {targets.map((t) => (
              <option key={t.name} value={t.name}>
                {t.view ? `${t.name} (view)` : t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="When" htmlFor={`${id}-timing`}>
          <Select
            id={`${id}-timing`}
            value={timing}
            onChange={(e) => setTiming(e.target.value as typeof timing)}
          >
            {PG_TRIGGER_TIMINGS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="For each" htmlFor={`${id}-level`}>
          <Select
            id={`${id}-level`}
            value={forEach}
            onChange={(e) => setForEach(e.target.value as typeof forEach)}
          >
            {PG_TRIGGER_LEVELS.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1.5 text-xs font-medium">Events</legend>
        {PG_TRIGGER_EVENTS.map((ev) => (
          <CheckField
            key={ev}
            checked={events.includes(ev)}
            onChange={(on) =>
              setEvents((list) => (on ? [...list, ev] : list.filter((x) => x !== ev)))
            }
          >
            {ev}
          </CheckField>
        ))}
      </fieldset>
      <Field label="Function" htmlFor={`${id}-function`}>
        <Select id={`${id}-function`} value={fn} onChange={(e) => setFn(e.target.value)}>
          <option value="">Choose a trigger function…</option>
          {functions.map((f) => (
            <option key={f.name} value={f.name}>
              {f.name}()
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Condition (WHEN)"
        htmlFor={`${id}-when`}
        optional
        hint="One boolean expression on OLD / NEW, e.g. NEW.total > 0. No semicolons or comments."
      >
        <Input
          id={`${id}-when`}
          value={when}
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setWhen(e.target.value)}
        />
      </Field>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Sequences
// ---------------------------------------------------------------------------

const intText = (s: string) => /^-?\d{1,19}$/.test(s.trim());

export function SequenceDialog({
  onClose,
  onApplied,
  schema,
  existing,
}: DialogBaseProps & { schema: string; existing?: PgSequenceInfo }) {
  const id = useId();
  const [name, setName] = useState(existing?.name ?? '');
  const [increment, setIncrement] = useState(existing?.increment ?? '1');
  const [start, setStart] = useState(existing ? '' : '');
  const [min, setMin] = useState(existing?.minValue ?? '');
  const [max, setMax] = useState(existing?.maxValue ?? '');
  const [cycle, setCycle] = useState(existing?.cycle ?? false);
  const error = existing ? undefined : pgNameError(name);
  const numbersOk = [increment, start, min, max].every((v) => v.trim() === '' || intText(v));
  const trimmed = (v: string) => (v.trim() === '' ? null : v.trim());
  let operation: PgManageOperation | null = null;
  if (name && !error && numbersOk && intText(increment)) {
    operation = existing
      ? {
          action: 'pgAlterSequence',
          database: schema,
          name,
          ...(increment.trim() !== existing.increment ? { increment: increment.trim() } : {}),
          ...(min.trim() !== existing.minValue ? { minValue: trimmed(min) } : {}),
          ...(max.trim() !== existing.maxValue ? { maxValue: trimmed(max) } : {}),
          ...(start.trim() ? { restartWith: start.trim() } : {}),
          ...(cycle !== existing.cycle ? { cycle } : {}),
        }
      : {
          action: 'pgCreateSequence',
          database: schema,
          name,
          increment: increment.trim(),
          start: trimmed(start),
          minValue: trimmed(min),
          maxValue: trimmed(max),
          cycle,
        };
  }
  const field = (label: string, value: string, set: (v: string) => void, hint?: string) => (
    <Field
      label={label}
      htmlFor={`${id}-${label}`}
      hint={hint}
      error={value.trim() && !intText(value) ? 'Enter a whole number' : undefined}
    >
      <Input
        id={`${id}-${label}`}
        value={value}
        inputMode="numeric"
        className="font-mono"
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );
  return (
    <ChangeDialog
      title={existing ? `Change sequence ${existing.name}` : 'New sequence'}
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      {!existing && (
        <Field label="Name" htmlFor={`${id}-name`} error={error}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        {field('Increment', increment, setIncrement)}
        {field(
          existing ? 'Restart with' : 'Start',
          start,
          setStart,
          existing ? 'Empty: keep counting.' : 'Empty: the minimum.',
        )}
        {field('Minimum', min, setMin, 'Empty: no minimum (1).')}
        {field('Maximum', max, setMax, 'Empty: no maximum.')}
      </div>
      <CheckField
        checked={cycle}
        onChange={setCycle}
        hint="After the maximum, start again from the minimum."
      >
        CYCLE
      </CheckField>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Enum types
// ---------------------------------------------------------------------------

export function EnumDialog({ onClose, onApplied, schema }: DialogBaseProps & { schema: string }) {
  const id = useId();
  const [name, setName] = useState('');
  const [values, setValues] = useState('');
  const list = values
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean);
  const error = pgNameError(name);
  const valueError = list.map((v) => pgNameError(v)).find(Boolean);
  return (
    <ChangeDialog
      title="New enum type"
      description="A fixed list of values, usable as a column type. Values can be added and renamed later, not removed."
      operation={
        name && !error && list.length > 0 && !valueError
          ? { action: 'pgCreateEnum', database: schema, name, values: list }
          : null
      }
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
        />
      </Field>
      <Field label="Values, one per line, in order" htmlFor={`${id}-values`} error={valueError}>
        <Textarea
          id={`${id}-values`}
          value={values}
          spellCheck={false}
          className="min-h-28 font-mono text-xs"
          placeholder={'new\nactive\ndone'}
          onChange={(e) => setValues(e.target.value)}
        />
      </Field>
    </ChangeDialog>
  );
}

export function EnumValueDialog({
  onClose,
  onApplied,
  schema,
  type,
  values,
  rename,
}: DialogBaseProps & { schema: string; type: string; values: readonly string[]; rename?: string }) {
  const id = useId();
  const [value, setValue] = useState(rename ?? '');
  const [after, setAfter] = useState('');
  const error = pgNameError(value);
  const operation: PgManageOperation | null =
    value && !error && value !== rename
      ? rename !== undefined
        ? {
            action: 'pgRenameEnumValue',
            database: schema,
            name: type,
            value: rename,
            newValue: value,
          }
        : { action: 'pgAddEnumValue', database: schema, name: type, value, after: after || null }
      : null;
  return (
    <ChangeDialog
      title={rename !== undefined ? `Rename "${rename}" of ${type}` : `Add a value to ${type}`}
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field
        label={rename !== undefined ? 'New name' : 'Value'}
        htmlFor={`${id}-value`}
        error={error}
      >
        <Input
          id={`${id}-value`}
          value={value}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      {rename === undefined && (
        <Field label="Position" htmlFor={`${id}-after`}>
          <Select id={`${id}-after`} value={after} onChange={(e) => setAfter(e.target.value)}>
            <option value="">At the end</option>
            {values.map((v) => (
              <option key={v} value={v}>
                After {v}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </ChangeDialog>
  );
}
