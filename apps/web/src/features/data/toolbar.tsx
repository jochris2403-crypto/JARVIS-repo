import {
  isListOperator,
  isNullOperator,
  isRangeOperator,
  OPERATOR_SQL,
  type ConditionOperator,
  type TableInfo,
  type ExportFormat,
} from '@jarvis/shared';
import {
  Columns3,
  Download,
  EyeOff,
  Filter,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { newId } from '@/features/query/model';
import { filterItems } from '@/lib/filter-items';
import { formatCount } from '@/lib/utils';
import {
  operatorsFor,
  type ExportScope,
  type FilterIssue,
  type FilterRule,
  type FilterSet,
} from './spec';

// ── Filter builder ──────────────────────────────────────────────────────────

export function FilterBuilder({
  table,
  filters,
  issues,
  onChange,
}: {
  table: TableInfo;
  filters: FilterSet;
  issues: FilterIssue[];
  onChange: (filters: FilterSet) => void;
}) {
  const update = (id: string, patch: Partial<FilterRule>) =>
    onChange({
      ...filters,
      rules: filters.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    });
  const add = () => {
    const column = table.columns[0];
    if (!column) return;
    onChange({
      ...filters,
      rules: [
        ...filters.rules,
        {
          id: newId('f'),
          column: column.name,
          operator: operatorsFor(column)[0]!,
          value: '',
          value2: '',
          list: '',
        },
      ],
    });
  };
  const count = filters.rules.length;
  const problems = new Map(issues.map((i) => [i.source, i.message]));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant={count > 0 ? 'secondary' : 'ghost'}>
          <Filter /> Filters
          {count > 0 && (
            <Badge tone={problems.size > 0 ? 'danger' : 'accent'} className="font-mono">
              {count}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[38rem] max-w-[calc(100vw-2rem)] p-3">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-xs font-semibold">Filters</h2>
          {count > 1 && (
            <SegmentedControl
              aria-label="Combine filters with"
              value={filters.op}
              onChange={(op) => onChange({ ...filters, op })}
              options={[
                { value: 'and', label: 'Match all' },
                { value: 'or', label: 'Match any' },
              ]}
            />
          )}
          {count > 0 && (
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto"
              onClick={() => onChange({ ...filters, rules: [] })}
            >
              <Trash2 /> Clear all
            </Button>
          )}
        </div>
        {count === 0 && (
          <p className="mb-2 text-xs text-fg-muted">
            No filters. Add one, or type into the boxes under the column names.
          </p>
        )}
        <ul className="flex flex-col gap-1.5">
          {filters.rules.map((rule) => {
            const column = table.columns.find((c) => c.name === rule.column);
            const operators = column ? operatorsFor(column) : [];
            const problem = problems.get(rule.id);
            return (
              <li key={rule.id} className="flex flex-col gap-1">
                <div className="flex items-start gap-1.5">
                  <Select
                    aria-label="Column"
                    className="w-40 shrink-0"
                    value={rule.column}
                    onChange={(e) => {
                      const next = table.columns.find((c) => c.name === e.target.value);
                      const allowed = next ? operatorsFor(next) : [];
                      update(rule.id, {
                        column: e.target.value,
                        operator: allowed.includes(rule.operator) ? rule.operator : allowed[0]!,
                      });
                    }}
                  >
                    {table.columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Operator"
                    className="w-36 shrink-0"
                    value={rule.operator}
                    onChange={(e) =>
                      update(rule.id, { operator: e.target.value as ConditionOperator })
                    }
                  >
                    {operators.map((op) => (
                      <option key={op} value={op}>
                        {OPERATOR_SQL[op]}
                      </option>
                    ))}
                  </Select>
                  <RuleValue
                    rule={rule}
                    onChange={(patch) => update(rule.id, patch)}
                    invalid={!!problem}
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Remove filter"
                    onClick={() =>
                      onChange({ ...filters, rules: filters.rules.filter((r) => r.id !== rule.id) })
                    }
                  >
                    <X />
                  </Button>
                </div>
                {problem && (
                  <p role="alert" className="text-2xs text-danger">
                    {problem}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <Button size="sm" className="mt-2" onClick={add}>
          <Plus /> Add filter
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function RuleValue({
  rule,
  invalid,
  onChange,
}: {
  rule: FilterRule;
  invalid: boolean;
  onChange: (patch: Partial<FilterRule>) => void;
}) {
  if (isNullOperator(rule.operator)) return <span className="flex-1" />;
  if (isListOperator(rule.operator)) {
    return (
      <Textarea
        aria-label="Values"
        aria-invalid={invalid || undefined}
        rows={2}
        placeholder="One value per line, or comma-separated"
        value={rule.list}
        onChange={(e) => onChange({ list: e.target.value })}
        className="min-h-7 flex-1 font-mono text-xs"
      />
    );
  }
  if (isRangeOperator(rule.operator)) {
    return (
      <div className="flex flex-1 items-center gap-1">
        <Input
          aria-label="From"
          aria-invalid={invalid || undefined}
          value={rule.value}
          onChange={(e) => onChange({ value: e.target.value })}
          className="h-7 font-mono text-xs"
        />
        <span className="text-2xs text-fg-subtle">and</span>
        <Input
          aria-label="To"
          aria-invalid={invalid || undefined}
          value={rule.value2}
          onChange={(e) => onChange({ value2: e.target.value })}
          className="h-7 font-mono text-xs"
        />
      </div>
    );
  }
  return (
    <Input
      aria-label="Value"
      aria-invalid={invalid || undefined}
      value={rule.value}
      onChange={(e) => onChange({ value: e.target.value })}
      className="h-7 flex-1 font-mono text-xs"
    />
  );
}

// ── Column chooser ──────────────────────────────────────────────────────────

export function ColumnChooser({
  ordered,
  hidden,
  onToggle,
  keep,
  onShowAll,
  onHideAll,
  onReset,
}: {
  ordered: string[];
  hidden: ReadonlySet<string>;
  onToggle: (column: string, visible: boolean) => void;
  /** The columns "Hide all" leaves visible, since the grid needs at least one. */
  keep: readonly string[];
  onShowAll: () => void;
  onHideAll: () => void;
  onReset: () => void;
}) {
  const shown = ordered.length - hidden.size;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = useMemo(
    () =>
      filterItems(
        ordered.map((name) => ({ value: name, label: name })),
        query,
      ),
    [ordered, query],
  );
  const finish = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost">
          <Columns3 /> Columns
          {hidden.size > 0 && (
            <span className="font-mono text-2xs text-fg-subtle">
              {shown}/{ordered.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-border px-2.5">
          <Search aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
          <input
            autoFocus
            aria-label="Search columns"
            placeholder="Search columns…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="h-8 w-full min-w-0 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
          />
        </div>
        <div
          role="group"
          aria-label="Visible columns"
          className="max-h-64 overflow-y-auto overscroll-contain p-1"
        >
          {matches.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-fg-muted">No matching columns</p>
          ) : (
            matches.map(({ value: name }) => {
              const visible = !hidden.has(name);
              return (
                <label
                  key={name}
                  className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 font-mono text-xs hover:bg-surface-hover has-disabled:opacity-45"
                >
                  <Checkbox
                    checked={visible}
                    // At least one column stays visible.
                    disabled={visible && shown === 1}
                    onChange={(e) => onToggle(name, e.target.checked)}
                  />
                  <span className="truncate">{name}</span>
                </label>
              );
            })
          )}
        </div>
        <div className="flex flex-col border-t border-border p-1">
          <Button
            size="sm"
            variant="ghost"
            className="justify-start"
            disabled={hidden.size === 0}
            onClick={finish(onShowAll)}
          >
            <Columns3 /> Show all columns
          </Button>
          {/* Stays open: the next step is ticking the columns wanted. */}
          <Button
            size="sm"
            variant="ghost"
            className="justify-start"
            disabled={shown <= keep.length}
            title={`Keeps ${keep.join(', ')} visible`}
            onClick={onHideAll}
          >
            <EyeOff /> Hide all columns
          </Button>
          <Button size="sm" variant="ghost" className="justify-start" onClick={finish(onReset)}>
            <RotateCcw /> Reset order, widths and visibility
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ── Export ──────────────────────────────────────────────────────────────────

export function ExportMenu({
  selectedCount,
  canExportSelected,
  matching,
  onExport,
  busy,
  formats = ['csv', 'json'],
}: {
  selectedCount: number;
  /** Selected rows are exported by primary key; tables without one cannot. */
  canExportSelected: boolean;
  /** Matching rows, when known; null when only estimated. */
  matching: string | null;
  onExport: (scope: ExportScope, format: ExportFormat) => void;
  busy: boolean;
  /** File formats the engine can write. */
  formats?: readonly ExportFormat[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" loading={busy}>
          {!busy && <Download />} Export
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>All matching rows{matching ? ` (${matching})` : ''}</DropdownMenuLabel>
        {formats.map((format) => (
          <DropdownMenuItem key={`all-${format}`} onSelect={() => onExport('all', format)}>
            <Download /> {format.toUpperCase()}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>This page</DropdownMenuLabel>
        {formats.map((format) => (
          <DropdownMenuItem key={`page-${format}`} onSelect={() => onExport('page', format)}>
            <Download /> {format.toUpperCase()}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>
          Selected rows{selectedCount > 0 ? ` (${formatCount(selectedCount)})` : ''}
        </DropdownMenuLabel>
        {formats.map((format) => (
          <DropdownMenuItem
            key={`selected-${format}`}
            disabled={selectedCount === 0 || !canExportSelected}
            onSelect={() => onExport('selected', format)}
          >
            <Download /> {format.toUpperCase()}
          </DropdownMenuItem>
        ))}
        {!canExportSelected && (
          <p className="px-2 pb-1.5 text-2xs text-fg-subtle">
            Selected rows can be exported only from tables with a usable (non-binary) primary key.
          </p>
        )}
        <p className="border-t border-border px-2 pt-1.5 pb-1 text-2xs text-fg-subtle">
          Visible columns, in their order, with the current filters and sort. Binary as hex.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
