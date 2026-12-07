import { getEngine, type ColumnInfo } from '@jarvis/shared';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { cn } from '@/lib/utils';
import type { Draft, DraftMode, FieldSpec } from './values';

const MONO_KINDS = new Set([
  'integer',
  'decimal',
  'float',
  'bit',
  'year',
  'date',
  'datetime',
  'time',
  'json',
  'binary',
]);

/** A small on/off chip for NULL / DEFAULT. */
function ModeChip({
  active,
  label,
  title,
  onToggle,
}: {
  active: boolean;
  label: string;
  title: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onToggle}
      className={cn(
        'h-6 shrink-0 rounded-sm border px-1.5 font-mono text-2xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        active
          ? 'border-accent bg-accent-muted text-accent'
          : 'border-border-strong bg-surface-raised text-fg-subtle hover:text-fg',
      )}
    >
      {label}
    </button>
  );
}

/**
 * The input for one column, chosen from its type, with NULL / DEFAULT toggles where the
 * column allows them. The caller owns the draft and validates it.
 */
export function FieldInput({
  id,
  column,
  spec,
  draft,
  onChange,
  error,
  allowDefault,
  keepLabel,
}: {
  id: string;
  column: ColumnInfo;
  spec: FieldSpec;
  draft: Draft;
  onChange: (draft: Draft) => void;
  error?: string;
  /** Offer "use the column default". */
  allowDefault: boolean;
  /** For values the grid only previews: what "keep" means, e.g. "2 KB, unchanged". */
  keepLabel?: string;
}) {
  const engineLabel = getEngine(useActiveEngine()).label;
  const setMode = (mode: DraftMode) => onChange({ ...draft, mode });
  const toggle = (mode: 'null' | 'default') => setMode(draft.mode === mode ? 'value' : mode);
  const typing = draft.mode === 'value';
  const describedBy = error ? `${id}-error` : undefined;
  const placeholder =
    draft.mode === 'null'
      ? 'NULL'
      : draft.mode === 'default'
        ? column.autoIncrement
          ? 'auto-increment'
          : `DEFAULT${column.defaultValue !== null ? ` (${column.defaultValue})` : ''}`
        : spec.placeholder;
  const mono = MONO_KINDS.has(spec.kind);
  const common = {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    disabled: !typing,
  } as const;

  let control;
  if (spec.kind === 'readonly') {
    control = <p className="py-1 text-2xs text-fg-subtle">{spec.readonlyReason}</p>;
  } else if (draft.mode === 'keep') {
    control = (
      <div className="flex h-7 items-center gap-2 text-2xs text-fg-muted">
        <span>{keepLabel ?? 'Unchanged'}</span>
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => onChange({ mode: 'value', text: '' })}
        >
          Replace…
        </button>
      </div>
    );
  } else if (spec.kind === 'boolean') {
    control = (
      <label className="flex h-7 items-center gap-2 text-xs">
        <Checkbox
          {...common}
          checked={typing && draft.text === '1'}
          onChange={(e) => onChange({ mode: 'value', text: e.target.checked ? '1' : '0' })}
        />
        <span className={cn('font-mono', !typing && 'text-fg-subtle')}>
          {typing
            ? draft.text === '1'
              ? 'true (1)'
              : draft.text === '0'
                ? 'false (0)'
                : draft.text
            : placeholder}
        </span>
      </label>
    );
  } else if (spec.kind === 'enum') {
    control = typing ? (
      <Select
        id={id}
        aria-label={column.name}
        aria-invalid={error ? true : undefined}
        className="h-7 w-full text-xs"
        value={draft.text}
        onChange={(e) => onChange({ mode: 'value', text: e.target.value })}
      >
        <option value="">Choose a value…</option>
        {spec.options.map((o) => (
          <option key={o} value={o}>
            {o === '' ? '(empty)' : o}
          </option>
        ))}
      </Select>
    ) : (
      <Input {...common} className="h-7 text-xs" value="" placeholder={placeholder} readOnly />
    );
  } else if (spec.kind === 'set') {
    const members = new Set(draft.text === '' ? [] : draft.text.split(','));
    control = (
      <div
        role="group"
        aria-label={column.name}
        aria-describedby={describedBy}
        className="flex flex-wrap gap-x-3 gap-y-1 py-1"
      >
        {spec.options.map((o) => (
          <label key={o} className="flex items-center gap-1.5 font-mono text-xs">
            <Checkbox
              disabled={!typing}
              checked={typing && members.has(o)}
              onChange={(e) => {
                const next = spec.options.filter((m) =>
                  m === o ? e.target.checked : members.has(m),
                );
                onChange({ mode: 'value', text: next.join(',') });
              }}
            />
            {o}
          </label>
        ))}
        {!typing && <span className="text-2xs text-fg-subtle">{placeholder}</span>}
      </div>
    );
  } else if (spec.kind === 'longtext' || spec.kind === 'json' || spec.kind === 'binary') {
    control = (
      <Textarea
        {...common}
        rows={spec.kind === 'binary' ? 2 : 3}
        spellCheck={spec.kind === 'longtext'}
        className={cn('min-h-0 text-xs', mono && 'font-mono')}
        value={typing ? draft.text : ''}
        placeholder={placeholder}
        onChange={(e) => onChange({ mode: 'value', text: e.target.value })}
      />
    );
  } else {
    const numeric = ['integer', 'decimal', 'float', 'bit', 'year'].includes(spec.kind);
    control = (
      <Input
        {...common}
        inputMode={
          numeric
            ? spec.kind === 'integer' || spec.kind === 'bit'
              ? 'numeric'
              : 'decimal'
            : undefined
        }
        className={cn('h-7 text-xs', mono && 'font-mono')}
        value={typing ? draft.text : ''}
        placeholder={placeholder}
        onChange={(e) => onChange({ mode: 'value', text: e.target.value })}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-start gap-1">
        <div className="min-w-0 flex-1">{control}</div>
        {spec.kind !== 'readonly' && column.nullable && (
          <ModeChip
            active={draft.mode === 'null'}
            label="NULL"
            title={`Set ${column.name} to NULL`}
            onToggle={() => toggle('null')}
          />
        )}
        {spec.kind !== 'readonly' && allowDefault && (
          <ModeChip
            active={draft.mode === 'default'}
            label="DEFAULT"
            title={
              column.autoIncrement
                ? `Let ${engineLabel} assign the next auto-increment value`
                : `Use the column default${column.defaultValue !== null ? `: ${column.defaultValue}` : ''}`
            }
            onToggle={() => toggle('default')}
          />
        )}
      </div>
      {error && (
        <p id={`${id}-error`} className="text-2xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
