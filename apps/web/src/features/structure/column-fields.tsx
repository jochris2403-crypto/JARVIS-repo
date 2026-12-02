import { mysqlTypeSpec, type TableInfo } from '@jarvis/shared';
import { useId, type ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { defaultChoices, retype, sizeHint, type ColumnDraft } from './column-draft';
import { typeOptions } from './type-options';

function Flag({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn('flex items-center gap-1.5 text-xs', disabled && 'text-fg-subtle')}>
      <Checkbox
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

function Row({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-2xs text-fg-muted">
        {label}
      </Label>
      {children}
    </div>
  );
}

export type PositionChoice = string;

/**
 * The full form for one column (add / modify). `position` is `default`, `first` or
 * `after:<column>`; it is offered when `table` is given.
 */
export function ColumnFields({
  draft,
  onChange,
  table,
  position,
  onPositionChange,
  positionDefaultLabel,
  exclude,
}: {
  draft: ColumnDraft;
  onChange: (draft: ColumnDraft) => void;
  table?: TableInfo;
  position?: PositionChoice;
  onPositionChange?: (position: PositionChoice) => void;
  positionDefaultLabel?: string;
  /** The column being edited, left out of the "after" choices. */
  exclude?: string;
}) {
  const id = useId();
  const spec = mysqlTypeSpec(draft.type);
  const hint = sizeHint(draft.type);
  const set = (patch: Partial<ColumnDraft>) => onChange({ ...draft, ...patch });
  const choices = defaultChoices(draft.type, draft.nullable);

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
      <Row label="Name" htmlFor={`${id}-name`}>
        <Input
          id={`${id}-name`}
          autoFocus
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
          className="h-7 font-mono text-xs"
        />
      </Row>
      <div className="grid grid-cols-2 gap-2">
        <Row label="Type">
          <Select
            aria-label="Type"
            value={draft.type}
            onChange={(e) => onChange(retype(draft, e.target.value))}
          >
            {typeOptions()}
          </Select>
        </Row>
        <Row label={spec?.param === 'values' ? 'Values' : 'Size'} htmlFor={`${id}-size`}>
          <Input
            id={`${id}-size`}
            aria-label={spec?.param === 'values' ? 'Values' : 'Size'}
            disabled={!hint}
            placeholder={hint ?? '—'}
            value={hint ? draft.size : ''}
            onChange={(e) => set({ size: e.target.value })}
            className="h-7 font-mono text-xs"
          />
        </Row>
      </div>

      <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <Flag
          label="Allow NULL"
          checked={draft.nullable}
          onChange={(nullable) =>
            set({
              nullable,
              defaultChoice:
                !nullable && draft.defaultChoice === 'null' ? 'none' : draft.defaultChoice,
            })
          }
        />
        <Flag
          label="Unsigned"
          checked={draft.unsigned}
          disabled={!spec?.numeric}
          onChange={(unsigned) => set({ unsigned })}
        />
        <Flag
          label="Zero fill"
          checked={draft.zerofill}
          disabled={!spec?.numeric}
          onChange={(zerofill) => set({ zerofill })}
        />
        <Flag
          label="Auto increment"
          checked={draft.autoIncrement}
          disabled={!spec?.integer}
          onChange={(autoIncrement) => set({ autoIncrement })}
        />
        <Flag
          label="On update CURRENT_TIMESTAMP"
          checked={draft.onUpdate}
          disabled={!spec?.temporal}
          onChange={(onUpdate) => set({ onUpdate })}
        />
        <Flag
          label="Invisible"
          checked={draft.invisible}
          onChange={(invisible) => set({ invisible })}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Row label="Default">
          <Select
            aria-label="Default"
            value={draft.defaultChoice}
            onChange={(e) => set({ defaultChoice: e.target.value })}
          >
            {choices.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Row>
        <Row label="Default value" htmlFor={`${id}-default`}>
          <Input
            id={`${id}-default`}
            disabled={draft.defaultChoice !== 'value'}
            value={draft.defaultChoice === 'value' ? draft.defaultValue : ''}
            onChange={(e) => set({ defaultValue: e.target.value })}
            className="h-7 font-mono text-xs"
          />
        </Row>
      </div>
      <Row label="Comment" htmlFor={`${id}-comment`}>
        <Input
          id={`${id}-comment`}
          value={draft.comment}
          onChange={(e) => set({ comment: e.target.value })}
          className="h-7 text-xs"
        />
      </Row>

      {spec?.text && (
        <div className="col-span-2 grid grid-cols-2 gap-3">
          <Row label="Character set (optional)" htmlFor={`${id}-charset`}>
            <Input
              id={`${id}-charset`}
              placeholder={exclude ? 'Keep current' : 'Table default'}
              value={draft.charset}
              onChange={(e) => set({ charset: e.target.value })}
              className="h-7 font-mono text-xs"
            />
          </Row>
          <Row label="Collation (optional)" htmlFor={`${id}-collation`}>
            <Input
              id={`${id}-collation`}
              placeholder={exclude ? 'Keep current' : 'Table default'}
              value={draft.collation}
              onChange={(e) => set({ collation: e.target.value })}
              className="h-7 font-mono text-xs"
            />
          </Row>
        </div>
      )}

      {table && onPositionChange && (
        <Row label="Position">
          <Select
            aria-label="Position"
            value={position ?? 'default'}
            onChange={(e) => onPositionChange(e.target.value)}
          >
            <option value="default">{positionDefaultLabel ?? 'At the end'}</option>
            <option value="first">First</option>
            {table.columns
              .filter((c) => c.name !== exclude)
              .map((c) => (
                <option key={c.name} value={`after:${c.name}`}>
                  After {c.name}
                </option>
              ))}
          </Select>
        </Row>
      )}
    </div>
  );
}
