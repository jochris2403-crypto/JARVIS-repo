import {
  CONDITION_OPERATORS,
  QUERY_MAX_CONDITION_DEPTH,
  isComparisonOperator,
  isListOperator,
  isNullOperator,
  isRangeOperator,
  type ConditionOperator,
  type DatabaseSchema,
} from '@jarvis/shared';
import { FolderPlus, Plus, SquarePen, X } from 'lucide-react';
import { useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { operatorLabel, useQueryDialect } from './engine';
import {
  ADVANCED_OPERATOR_LABEL,
  JSON_OPERATORS,
  SUBQUERY_OPERATORS,
  addCondition,
  addGroup,
  decodeOperand,
  encodeOperand,
  isExistsOperator,
  isJsonOperator,
  isSubqueryOperator,
  outputColumns,
  removeNode,
  setSubqueryOperator,
  updateCondition,
  updateGroup,
  type BuilderOperator,
  type BuilderState,
  type ConditionNode,
  type ConditionTree,
  type GroupNode,
  type TableNode,
  type ComputedFilter,
} from './model';
import { OperandSelect, RemoveButton } from './parts';
import { useBuilderScope, useScopeNavigation } from './scope';

const GROUP_OPTIONS = [
  { value: 'and', label: 'AND' },
  { value: 'or', label: 'OR' },
] as const;

const OPERATOR_HINT: Partial<Record<ConditionOperator, string>> = {
  like: '% matches any text, _ one character',
  notLike: '% matches any text, _ one character',
  regexp: 'Regular expression',
};

interface EditorContext {
  schema: DatabaseSchema;
  state: BuilderState;
  /** Tables whose columns can appear on the left of a condition. */
  tables: readonly TableNode[];
  includeAggregates: boolean;
  /** Which computed columns can be tested. */
  computed: ComputedFilter;
  /** Offer subquery and JSON operators (row filters only). */
  advanced: boolean;
  /** Word used on the add button: “filter”, “group filter”, “condition”. */
  label: string;
  /** Applies a change to the root group being edited. */
  change: (fn: (root: GroupNode) => GroupNode) => void;
}

/**
 * Visual editor for a WHERE or HAVING clause: a tree of AND/OR groups, each
 * holding conditions and further groups.
 */
export function ConditionEditor({
  tree,
  schema,
  tables,
  includeAggregates,
}: {
  tree: ConditionTree;
  schema: DatabaseSchema;
  tables: readonly TableNode[];
  includeAggregates: boolean;
}) {
  const { state, update } = useBuilderScope();
  const ctx: EditorContext = {
    schema,
    state,
    tables,
    includeAggregates,
    computed: tree === 'where' ? 'scalar' : 'aggregate',
    advanced: tree === 'where',
    label: tree === 'where' ? 'filter' : 'group filter',
    change: (fn) => update((b) => ({ ...b, [tree]: fn(b[tree]) })),
  };
  return <GroupEditor group={state[tree]} depth={0} ctx={ctx} />;
}

/** The same editor for a condition group held elsewhere, e.g. the WHEN of a CASE. */
export function ConditionGroupEditor({
  group,
  onChange,
  schema,
  state,
}: {
  group: GroupNode;
  onChange: (fn: (root: GroupNode) => GroupNode) => void;
  schema: DatabaseSchema;
  state: BuilderState;
}) {
  const ctx: EditorContext = {
    schema,
    state,
    tables: state.tables,
    includeAggregates: state.aggregates.length > 0,
    computed: 'aggregate',
    advanced: false,
    label: 'condition',
    change: onChange,
  };
  return <GroupEditor group={group} depth={0} ctx={ctx} />;
}

function GroupEditor({
  group,
  depth,
  ctx,
}: {
  group: GroupNode;
  depth: number;
  ctx: EditorContext;
}) {
  const { change, label } = ctx;
  const nested = depth > 0;

  return (
    <div
      role="group"
      aria-label={
        nested ? `Nested ${group.op.toUpperCase()} group` : `${group.op.toUpperCase()} group`
      }
      className={cn(
        'flex flex-col gap-1.5',
        nested && 'rounded-md border border-border-strong bg-surface-raised/50 p-2',
      )}
    >
      {(group.items.length > 1 || nested) && (
        <div className="flex items-center gap-2">
          <span className="text-2xs text-fg-subtle">Match</span>
          <SegmentedControl
            aria-label="Combine conditions with"
            value={group.op}
            onChange={(op) => change((root) => updateGroup(root, group.id, { op }))}
            options={GROUP_OPTIONS}
          />
          <span className="text-2xs text-fg-subtle">
            {group.op === 'and'
              ? 'every condition must be true'
              : 'at least one condition must be true'}
          </span>
          {nested && (
            <span className="ml-auto">
              <RemoveButton
                label="Remove group"
                onClick={() => change((root) => removeNode(root, group.id))}
              />
            </span>
          )}
        </div>
      )}

      {group.items.map((item) =>
        item.kind === 'group' ? (
          <GroupEditor key={item.id} group={item} depth={depth + 1} ctx={ctx} />
        ) : (
          <ConditionRow key={item.id} condition={item} ctx={ctx} />
        ),
      )}

      <div className="flex gap-1.5">
        <Button size="xs" onClick={() => change((root) => addCondition(root, group.id))}>
          <Plus /> Add {label}
        </Button>
        {depth < QUERY_MAX_CONDITION_DEPTH - 1 && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => change((root) => addGroup(root, group.id))}
          >
            <FolderPlus /> Add group
          </Button>
        )}
      </div>
    </div>
  );
}

function ConditionRow({ condition, ctx }: { condition: ConditionNode; ctx: EditorContext }) {
  const patch = (changes: Partial<ConditionNode>) =>
    ctx.change((root) => updateCondition(root, condition.id, changes));
  const op = condition.operator;
  const comparesColumns = isComparisonOperator(op) && condition.rightKind === 'column';
  const advanced = isSubqueryOperator(op) || isJsonOperator(op);
  const { engine } = useQueryDialect();

  return (
    <div
      role="group"
      aria-label="Condition"
      className="flex flex-wrap items-center gap-1.5 rounded-md bg-bg p-1.5"
    >
      {!isExistsOperator(op) && (
        <OperandSelect
          aria-label="Condition column"
          aria-invalid={condition.left === null ? true : undefined}
          value={encodeOperand(condition.left)}
          onChange={(encoded) => patch({ left: decodeOperand(encoded) })}
          tables={ctx.tables}
          schema={ctx.schema}
          state={ctx.state}
          includeAggregates={ctx.includeAggregates}
          computed={ctx.computed}
          placeholder="Column…"
          className="w-44"
        />
      )}
      <Select
        aria-label="Condition operator"
        value={op}
        onChange={(e) => patch(setSubqueryOperator(condition, e.target.value as BuilderOperator))}
        className={advanced ? 'w-36' : 'w-28'}
      >
        {CONDITION_OPERATORS.map((operator) => (
          <option key={operator} value={operator}>
            {operatorLabel(operator, engine)}
          </option>
        ))}
        {ctx.advanced && (
          <optgroup label="Subquery">
            {SUBQUERY_OPERATORS.map((operator) => (
              <option key={operator} value={operator}>
                {ADVANCED_OPERATOR_LABEL[operator]}
              </option>
            ))}
          </optgroup>
        )}
        {ctx.advanced && (
          <optgroup label="JSON">
            {JSON_OPERATORS.map((operator) => (
              <option key={operator} value={operator}>
                {ADVANCED_OPERATOR_LABEL[operator]}
              </option>
            ))}
          </optgroup>
        )}
      </Select>

      <div className="flex min-w-36 flex-1 items-center gap-1.5">
        {isSubqueryOperator(op) ? (
          <SubquerySummary condition={condition} schema={ctx.schema} />
        ) : isJsonOperator(op) ? (
          <>
            <Input
              aria-label="JSON to look for"
              value={condition.value}
              onChange={(e) => patch({ value: e.target.value })}
              placeholder='JSON, e.g. "dark" or 42'
              title='A JSON value: "text" in double quotes, a number, true/false, an array or an object'
              className="h-7 min-w-0 flex-1 font-mono text-xs"
            />
            <Input
              aria-label="JSON path"
              value={condition.jsonPath}
              onChange={(e) => patch({ jsonPath: e.target.value })}
              placeholder="at path (optional) $.a"
              className="h-7 w-32 font-mono text-xs"
            />
          </>
        ) : isNullOperator(op) ? null : isListOperator(op) ? (
          <ValueList values={condition.values} onChange={(values) => patch({ values })} />
        ) : isRangeOperator(op) ? (
          <>
            <Input
              aria-label="From value"
              value={condition.value}
              onChange={(e) => patch({ value: e.target.value })}
              placeholder="from"
              className="h-7 min-w-0 flex-1 text-xs"
            />
            <span className="text-2xs text-fg-subtle">and</span>
            <Input
              aria-label="To value"
              value={condition.value2}
              onChange={(e) => patch({ value2: e.target.value })}
              placeholder="to"
              className="h-7 min-w-0 flex-1 text-xs"
            />
          </>
        ) : comparesColumns ? (
          <OperandSelect
            aria-label="Compare with column"
            value={encodeOperand(condition.rightColumn)}
            onChange={(encoded) => {
              const ref = decodeOperand(encoded);
              patch({
                rightColumn:
                  ref?.kind === 'column' ? { tableId: ref.tableId, column: ref.column } : null,
              });
            }}
            tables={ctx.state.tables}
            schema={ctx.schema}
            state={ctx.state}
            placeholder="Column…"
            className="flex-1"
          />
        ) : (
          <Input
            aria-label="Condition value"
            value={condition.value}
            onChange={(e) => patch({ value: e.target.value })}
            placeholder={OPERATOR_HINT[op as ConditionOperator] ?? 'value'}
            title={OPERATOR_HINT[op as ConditionOperator]}
            className="h-7 min-w-0 flex-1 text-xs"
          />
        )}
        {isComparisonOperator(op) && (
          <Button
            size="xs"
            variant="ghost"
            aria-pressed={comparesColumns}
            title="Compare with another column instead of a value"
            onClick={() => patch({ rightKind: comparesColumns ? 'value' : 'column' })}
            className={cn('shrink-0', comparesColumns && 'bg-accent-muted text-accent')}
          >
            Column
          </Button>
        )}
      </div>

      <RemoveButton
        label="Remove condition"
        onClick={() => ctx.change((root) => removeNode(root, condition.id))}
      />
    </div>
  );
}

/** What a subquery condition's subquery reads, and the button that opens it. */
function SubquerySummary({
  condition,
  schema,
}: {
  condition: ConditionNode;
  schema: DatabaseSchema;
}) {
  const { open } = useScopeNavigation();
  const sub = condition.subquery;
  const tables = sub?.query.tables ?? [];
  const parts =
    tables.length === 0
      ? ['no table yet']
      : [
          `from ${tables.map((t) => t.alias).join(', ')}`,
          ...(isExistsOperator(condition.operator)
            ? []
            : [
                (() => {
                  const n = outputColumns(sub!.query, schema).length;
                  return `${n} column${n === 1 ? '' : 's'}`;
                })(),
              ]),
          sub!.correlate.length > 0
            ? `linked by ${sub!.correlate.length} column${sub!.correlate.length === 1 ? '' : 's'}`
            : 'not linked to this query',
        ];
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-2xs text-fg-muted">{parts.join(' · ')}</span>
      <Button
        size="xs"
        onClick={() => open({ kind: 'subquery', id: condition.id })}
        className="shrink-0"
      >
        <SquarePen /> Edit subquery
      </Button>
    </>
  );
}

/** Tag-style input for IN lists: Enter or comma adds a value; pasting lines adds several. */
function ValueList({
  values,
  onChange,
}: {
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [draft, setDraft] = useState('');

  const commit = (text: string) => {
    const additions = text
      .split(/[\n,]/)
      .map((v) => v.trim())
      .filter((v) => v !== '' && !values.includes(v));
    if (additions.length > 0) onChange([...values, ...additions]);
    setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit(draft);
    } else if (event.key === 'Backspace' && draft === '' && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (/[\n,]/.test(text)) {
      event.preventDefault();
      commit(draft + text);
    }
  };

  return (
    <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface-raised px-1.5 py-0.5 shadow-raised focus-within:border-accent focus-within:ring-2 focus-within:ring-ring">
      {values.map((value) => (
        <span
          key={value}
          className="flex items-center gap-1 rounded-sm bg-surface-active py-px pr-0.5 pl-1.5 font-mono text-2xs text-fg"
        >
          {value}
          <button
            type="button"
            aria-label={`Remove value ${value}`}
            onClick={() => onChange(values.filter((v) => v !== value))}
            className="rounded-sm text-fg-subtle hover:text-danger focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        aria-label="Add value to list"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => draft.trim() && commit(draft)}
        placeholder={values.length === 0 ? 'Type a value, press Enter' : ''}
        className="h-5 min-w-24 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
      />
    </div>
  );
}
