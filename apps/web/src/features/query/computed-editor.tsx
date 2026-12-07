import {
  ARITHMETIC_OPERATORS,
  CAST_MAX_SCALE,
  CAST_TYPES,
  DATE_FORMAT_PRESETS,
  OFFSET_WINDOW_FUNCTIONS,
  RANKING_WINDOW_FUNCTIONS,
  SCALAR_FUNCTIONS,
  SCALAR_FUNCTION_INFO,
  WINDOW_FUNCTIONS,
  castUnsupported,
  dateFormatUnsupported,
  type ArithmeticOperator,
  type CastType,
  type DatabaseSchema,
  type FunctionCategory,
  type ScalarFunction,
  type WindowFunction,
} from '@jarvis/shared';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ConditionGroupEditor } from './condition-editor';
import { useQueryDialect } from './engine';
import {
  COMPUTED_KIND_LABEL,
  decodeOperand,
  encodeOperand,
  functionExpr,
  newBranch,
  newId,
  newSlot,
  removeComputed,
  updateComputed,
  type ArgRef,
  type ComputedExpr,
  type ComputedPick,
  type ComputedFilter,
} from './model';
import { ArgSelect, OperandSelect, RemoveButton } from './parts';
import { useBuilderScope } from './scope';

const CATEGORY_LABEL: Record<FunctionCategory, string> = {
  text: 'Text',
  number: 'Numbers',
  date: 'Dates',
  null: 'NULL handling',
};
const ARITHMETIC_LABEL: Record<ArithmeticOperator, string> = {
  add: '+',
  subtract: '−',
  multiply: '×',
  divide: '÷',
};
const CAST_LABEL: Record<CastType, string> = {
  signed: 'Whole number',
  unsigned: 'Unsigned whole number',
  decimal: 'Decimal',
  char: 'Text',
  date: 'Date',
  datetime: 'Date and time',
  time: 'Time',
};
const WINDOW_LABEL: Record<WindowFunction, string> = {
  ROW_NUMBER: 'ROW_NUMBER — 1, 2, 3 …',
  RANK: 'RANK — ties share, gaps after',
  DENSE_RANK: 'DENSE_RANK — ties share, no gaps',
  LAG: 'LAG — value from an earlier row',
  LEAD: 'LEAD — value from a later row',
  SUM: 'SUM — running / partition total',
  AVG: 'AVG',
  COUNT: 'COUNT',
  MIN: 'MIN',
  MAX: 'MAX',
};

type Of<K extends ComputedExpr['kind']> = Extract<ComputedExpr, { kind: K }>;

/** Editor for one computed column. */
export function ComputedRow({
  pick,
  index,
  schema,
}: {
  pick: ComputedPick;
  index: number;
  schema: DatabaseSchema;
}) {
  const { state, update } = useBuilderScope();
  const name = pick.alias.trim() || `computed column ${index + 1}`;
  const setExpr = (fn: (expr: ComputedExpr) => ComputedExpr) =>
    update((b) => updateComputed(b, pick.id, (p) => ({ ...p, expr: fn(p.expr) })));
  const arg = (
    label: string,
    value: ArgRef | null,
    onChange: (ref: ArgRef | null) => void,
    options: { computed?: ComputedFilter; allowValue?: boolean; placeholder?: string } = {},
  ) => (
    <ArgSelect
      aria-label={`${label} of ${name}`}
      value={value}
      onChange={onChange}
      state={state}
      schema={schema}
      computedBefore={pick.id}
      computed={options.computed ?? 'window'}
      allowValue={options.allowValue}
      placeholder={options.placeholder}
      className="min-w-40 flex-1"
    />
  );

  return (
    <div
      role="group"
      aria-label={`Computed column ${name}`}
      className="flex flex-col gap-1.5 rounded-md border border-border bg-bg p-2"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone="accent">{COMPUTED_KIND_LABEL[pick.expr.kind]}</Badge>
        <Input
          aria-label={`Name of computed column ${index + 1}`}
          value={pick.alias}
          onChange={(e) =>
            update((b) => updateComputed(b, pick.id, (p) => ({ ...p, alias: e.target.value })))
          }
          placeholder="Name"
          maxLength={64}
          aria-invalid={pick.alias.trim() === '' ? true : undefined}
          className="h-7 min-w-28 flex-1 font-mono text-xs"
        />
        <label
          className="flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted"
          title="Untick to use it only for filtering or sorting"
        >
          <Checkbox
            checked={pick.output}
            onChange={(e) =>
              update((b) => updateComputed(b, pick.id, (p) => ({ ...p, output: e.target.checked })))
            }
          />
          In results
        </label>
        <RemoveButton
          label={`Remove computed column ${name}`}
          onClick={() => update((b) => removeComputed(b, pick.id))}
        />
      </div>
      <ExprEditor pick={pick} name={name} schema={schema} setExpr={setExpr} arg={arg} />
    </div>
  );
}

type ArgFactory = (
  label: string,
  value: ArgRef | null,
  onChange: (ref: ArgRef | null) => void,
  options?: { computed?: ComputedFilter; allowValue?: boolean; placeholder?: string },
) => ReactNode;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-16 shrink-0 text-right text-2xs text-fg-subtle">{label}</span>
      {children}
    </div>
  );
}

function ExprEditor({
  pick,
  name,
  schema,
  setExpr,
  arg,
}: {
  pick: ComputedPick;
  name: string;
  schema: DatabaseSchema;
  setExpr: (fn: (expr: ComputedExpr) => ComputedExpr) => void;
  arg: ArgFactory;
}) {
  const { state } = useBuilderScope();
  const { engine, label: engineLabel } = useQueryDialect();
  const expr = pick.expr;

  switch (expr.kind) {
    case 'function': {
      const info = SCALAR_FUNCTION_INFO[expr.fn];
      const set = (fn: (e: Of<'function'>) => Of<'function'>) =>
        setExpr((e) => (e.kind === 'function' ? fn(e) : e));
      return (
        <>
          <Row label="Function">
            <Select
              aria-label={`Function of ${name}`}
              value={expr.fn}
              onChange={(e) =>
                set((x) => functionExpr(e.target.value as ScalarFunction, x.args) as typeof x)
              }
              className="w-56"
            >
              {(Object.keys(CATEGORY_LABEL) as FunctionCategory[]).map((category) => (
                <optgroup key={category} label={CATEGORY_LABEL[category]}>
                  {SCALAR_FUNCTIONS.filter(
                    (fn) => SCALAR_FUNCTION_INFO[fn].category === category,
                  ).map((fn) => (
                    <option key={fn} value={fn}>
                      {fn} — {SCALAR_FUNCTION_INFO[fn].description}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Row>
          {expr.args.map((slot, i) => {
            const label = info.args[Math.min(i, info.args.length - 1)] ?? 'argument';
            const setSlot = (ref: ArgRef | null) =>
              set((x) => ({
                ...x,
                args: x.args.map((s) => (s.id === slot.id ? { ...s, ref } : s)),
              }));
            return (
              <Row key={slot.id} label={i === 0 ? 'of' : ''}>
                {i === info.formatArg ? (
                  <Select
                    aria-label={`Date format of ${name}`}
                    value={slot.ref?.kind === 'value' ? slot.ref.value : ''}
                    onChange={(e) => setSlot({ kind: 'value', value: e.target.value })}
                    className="w-56"
                  >
                    {DATE_FORMAT_PRESETS.map((p) => {
                      const unsupported = dateFormatUnsupported(engine, p.format);
                      return (
                        <option
                          key={p.format}
                          value={p.format}
                          disabled={unsupported !== null}
                          title={unsupported ?? undefined}
                        >
                          {p.format} → {p.label}
                        </option>
                      );
                    })}
                  </Select>
                ) : (
                  arg(`${label} (argument ${i + 1})`, slot.ref, setSlot)
                )}
                {i >= info.minArgs && (
                  <RemoveButton
                    label={`Remove argument ${i + 1} of ${name}`}
                    onClick={() =>
                      set((x) => ({ ...x, args: x.args.filter((s) => s.id !== slot.id) }))
                    }
                  />
                )}
              </Row>
            );
          })}
          {expr.args.length < info.maxArgs && (
            <Row label="">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => set((x) => ({ ...x, args: [...x.args, newSlot()] }))}
              >
                <Plus /> Add{' '}
                {info.args[Math.min(expr.args.length, info.args.length - 1)] ?? 'argument'}
              </Button>
            </Row>
          )}
          {info.maxArgs === 0 && (
            <Row label="">
              <span className="text-2xs text-fg-subtle">Takes no arguments.</span>
            </Row>
          )}
        </>
      );
    }

    case 'arithmetic': {
      const set = (patch: Partial<Of<'arithmetic'>>) =>
        setExpr((e) => (e.kind === 'arithmetic' ? { ...e, ...patch } : e));
      return (
        <Row label="">
          {arg('Left operand', expr.left, (left) => set({ left }))}
          <Select
            aria-label={`Operator of ${name}`}
            value={expr.op}
            onChange={(e) => set({ op: e.target.value as ArithmeticOperator })}
            className="w-14"
          >
            {ARITHMETIC_OPERATORS.map((op) => (
              <option key={op} value={op}>
                {ARITHMETIC_LABEL[op]}
              </option>
            ))}
          </Select>
          {arg('Right operand', expr.right, (right) => set({ right }))}
        </Row>
      );
    }

    case 'cast': {
      const set = (patch: Partial<Of<'cast'>>) =>
        setExpr((e) => (e.kind === 'cast' ? { ...e, ...patch } : e));
      return (
        <Row label="Convert">
          {arg('Value to convert', expr.arg, (a) => set({ arg: a }))}
          <span className="text-2xs text-fg-subtle">to</span>
          <Select
            aria-label={`Type of ${name}`}
            value={expr.as}
            onChange={(e) => set({ as: e.target.value as CastType })}
            className="w-44"
          >
            {CAST_TYPES.map((t) => {
              // Shown but disabled, with the reason as its tooltip; the issue list explains
              // a draft that already uses it (e.g. reopened from a MySQL connection).
              const unsupported = castUnsupported(engine, t);
              return (
                <option
                  key={t}
                  value={t}
                  disabled={unsupported !== null && t !== expr.as}
                  title={unsupported ?? undefined}
                >
                  {CAST_LABEL[t]}
                  {unsupported ? ` — not available in ${engineLabel}` : ''}
                </option>
              );
            })}
          </Select>
          {expr.as === 'decimal' && (
            <Input
              aria-label={`Decimal places of ${name}`}
              inputMode="numeric"
              value={expr.scale}
              onChange={(e) => set({ scale: e.target.value })}
              title={`Decimal places, 0–${CAST_MAX_SCALE}`}
              className="h-7 w-14 font-mono text-xs"
            />
          )}
        </Row>
      );
    }

    case 'case': {
      const set = (fn: (e: Of<'case'>) => Of<'case'>) =>
        setExpr((e) => (e.kind === 'case' ? fn(e) : e));
      return (
        <>
          {expr.branches.map((branch, i) => (
            <div
              key={branch.id}
              className="flex flex-col gap-1.5 rounded-md border border-border p-1.5"
            >
              <div className="flex items-center gap-1.5">
                <span className="text-2xs font-medium text-fg-subtle">WHEN</span>
                {expr.branches.length > 1 && (
                  <span className="ml-auto">
                    <RemoveButton
                      label={`Remove WHEN ${i + 1} of ${name}`}
                      onClick={() =>
                        set((x) => ({
                          ...x,
                          branches: x.branches.filter((b) => b.id !== branch.id),
                        }))
                      }
                    />
                  </span>
                )}
              </div>
              <ConditionGroupEditor
                group={branch.when}
                schema={schema}
                state={state}
                onChange={(fn) =>
                  set((x) => ({
                    ...x,
                    branches: x.branches.map((b) =>
                      b.id === branch.id ? { ...b, when: fn(b.when) } : b,
                    ),
                  }))
                }
              />
              <Row label="THEN">
                {arg(`THEN result ${i + 1}`, branch.then, (then) =>
                  set((x) => ({
                    ...x,
                    branches: x.branches.map((b) => (b.id === branch.id ? { ...b, then } : b)),
                  })),
                )}
              </Row>
            </div>
          ))}
          <Row label="ELSE">
            {arg('ELSE result', expr.else, (otherwise) => set((x) => ({ ...x, else: otherwise })), {
              placeholder: 'NULL',
            })}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => set((x) => ({ ...x, branches: [...x.branches, newBranch()] }))}
            >
              <Plus /> Add WHEN
            </Button>
          </Row>
        </>
      );
    }

    case 'json': {
      const set = (patch: Partial<Of<'json'>>) =>
        setExpr((e) => (e.kind === 'json' ? { ...e, ...patch } : e));
      return (
        <Row label="From">
          <OperandSelect
            aria-label={`JSON column of ${name}`}
            aria-invalid={expr.source === null ? true : undefined}
            value={encodeOperand(expr.source)}
            onChange={(encoded) => {
              const ref = decodeOperand(encoded);
              set({
                source:
                  ref?.kind === 'column' ? { tableId: ref.tableId, column: ref.column } : null,
              });
            }}
            tables={state.tables}
            schema={schema}
            state={state}
            placeholder="JSON column…"
            className="min-w-40 flex-1"
          />
          <Input
            aria-label={`JSON path of ${name}`}
            value={expr.path}
            onChange={(e) => set({ path: e.target.value })}
            placeholder="$.a.b[0]"
            spellCheck={false}
            className="h-7 w-36 font-mono text-xs"
          />
          <label
            className="flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted"
            title="JSON_UNQUOTE: strings without their quotes"
          >
            <Checkbox checked={expr.unquote} onChange={(e) => set({ unquote: e.target.checked })} />
            As text
          </label>
          <span className="basis-full pl-[4.375rem] text-2xs text-fg-subtle">
            Extracted values are text; to compare them as numbers, add a Convert type column that
            uses this one.
          </span>
        </Row>
      );
    }

    case 'window': {
      const set = (fn: (e: Of<'window'>) => Of<'window'>) =>
        setExpr((e) => (e.kind === 'window' ? fn(e) : e));
      const ranking = RANKING_WINDOW_FUNCTIONS.includes(expr.fn);
      return (
        <>
          <Row label="Function">
            <Select
              aria-label={`Window function of ${name}`}
              value={expr.fn}
              onChange={(e) => set((x) => ({ ...x, fn: e.target.value as WindowFunction }))}
              className="w-60"
            >
              {WINDOW_FUNCTIONS.map((fn) => (
                <option key={fn} value={fn}>
                  {WINDOW_LABEL[fn]}
                </option>
              ))}
            </Select>
            {OFFSET_WINDOW_FUNCTIONS.includes(expr.fn) && (
              <Input
                aria-label={`Row offset of ${name}`}
                inputMode="numeric"
                value={expr.offset}
                onChange={(e) => set((x) => ({ ...x, offset: e.target.value }))}
                placeholder="1 row"
                className="h-7 w-20 font-mono text-xs"
              />
            )}
          </Row>
          {!ranking && (
            <Row label="of">
              {arg(`Value for ${expr.fn}`, expr.arg, (a) => set((x) => ({ ...x, arg: a })), {
                computed: 'aggregate',
                placeholder: expr.fn === 'COUNT' ? '* (all rows)' : 'Column…',
              })}
            </Row>
          )}
          {expr.partitionBy.map((slot, i) => (
            <Row key={slot.id} label={i === 0 ? 'Partition' : ''}>
              {arg(
                `Partition column ${i + 1}`,
                slot.ref,
                (ref) =>
                  set((x) => ({
                    ...x,
                    partitionBy: x.partitionBy.map((s) => (s.id === slot.id ? { ...s, ref } : s)),
                  })),
                { computed: 'aggregate', allowValue: false, placeholder: 'Column…' },
              )}
              <RemoveButton
                label={`Remove partition column ${i + 1} of ${name}`}
                onClick={() =>
                  set((x) => ({ ...x, partitionBy: x.partitionBy.filter((s) => s.id !== slot.id) }))
                }
              />
            </Row>
          ))}
          {expr.orderBy.map((key, i) => (
            <Row key={key.id} label={i === 0 ? 'Order by' : ''}>
              {arg(
                `Window order column ${i + 1}`,
                key.target,
                (target) =>
                  set((x) => ({
                    ...x,
                    orderBy: x.orderBy.map((o) => (o.id === key.id ? { ...o, target } : o)),
                  })),
                { computed: 'aggregate', allowValue: false, placeholder: 'Column…' },
              )}
              <Select
                aria-label={`Window order direction ${i + 1}`}
                value={key.direction}
                onChange={(e) =>
                  set((x) => ({
                    ...x,
                    orderBy: x.orderBy.map((o) =>
                      o.id === key.id ? { ...o, direction: e.target.value as 'asc' | 'desc' } : o,
                    ),
                  }))
                }
                className="w-28"
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </Select>
              <RemoveButton
                label={`Remove window order column ${i + 1} of ${name}`}
                onClick={() =>
                  set((x) => ({ ...x, orderBy: x.orderBy.filter((o) => o.id !== key.id) }))
                }
              />
            </Row>
          ))}
          <Row label="">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => set((x) => ({ ...x, partitionBy: [...x.partitionBy, newSlot()] }))}
            >
              <Plus /> Partition by
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                set((x) => ({
                  ...x,
                  orderBy: [...x.orderBy, { id: newId('o'), target: null, direction: 'asc' }],
                }))
              }
            >
              <Plus /> Order by
            </Button>
          </Row>
        </>
      );
    }
  }
}
