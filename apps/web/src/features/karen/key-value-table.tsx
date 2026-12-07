import type { KarenKeyValue } from '@jarvis/shared';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { newRow, rowId } from './model';
import { VariableText } from './variable-text';

/**
 * An editable table of key/value rows (params, headers, form fields). A blank
 * row at the end becomes a real row as soon as something is typed into it.
 */
export function KeyValueTable({
  rows,
  onChange,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  label,
  variables,
}: {
  rows: KarenKeyValue[];
  onChange: (rows: KarenKeyValue[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  label: string;
  /** Defined variable names, to flag `{{unknown}}` ones. */
  variables: Set<string>;
}) {
  const edit = (id: string, patch: Partial<KarenKeyValue>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  // The blank row's id becomes the real row's id when typed into, so React keeps the
  // same input (and the focus) while the next blank row appears below it.
  const [ghostId, setGhostId] = useState(rowId);
  const all = [...rows, { ...newRow(), id: ghostId }];

  return (
    <table className="w-full table-fixed text-xs" aria-label={label}>
      <thead className="text-left text-2xs text-fg-subtle uppercase">
        <tr>
          <th className="w-8 border-b border-border" aria-label="Enabled" />
          <th className="w-[38%] border-b border-border px-2 py-1 font-medium">Key</th>
          <th className="border-b border-border px-2 py-1 font-medium">Value</th>
          <th className="w-8 border-b border-border" aria-label="Remove" />
        </tr>
      </thead>
      <tbody>
        {all.map((row) => {
          const ghost = row.id === ghostId;
          const commit = (patch: Partial<KarenKeyValue>) => {
            if (ghost) {
              onChange([...rows, { ...newRow(), id: ghostId, ...patch }]);
              setGhostId(rowId());
            } else edit(row.id, patch);
          };
          return (
            <tr key={row.id} className={cn('group', !row.enabled && !ghost && 'opacity-55')}>
              <td className="border-b border-border pl-2 align-middle">
                {!ghost && (
                  <Checkbox
                    checked={row.enabled}
                    onChange={(e) => edit(row.id, { enabled: e.target.checked })}
                    aria-label={`Enable ${row.key || 'row'}`}
                  />
                )}
              </td>
              <td className="border-b border-l border-border p-0">
                <VariableText
                  value={row.key}
                  onChange={(key) => commit({ key })}
                  placeholder={keyPlaceholder}
                  ariaLabel={`${label} key`}
                  variables={variables}
                />
              </td>
              <td className="border-b border-l border-border p-0">
                <VariableText
                  value={row.value}
                  onChange={(value) => commit({ value })}
                  placeholder={valuePlaceholder}
                  ariaLabel={`${label} value`}
                  variables={variables}
                />
              </td>
              <td className="border-b border-border text-center">
                {!ghost && (
                  <button
                    type="button"
                    aria-label={`Remove ${row.key || 'row'}`}
                    onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                    className="rounded p-1 text-fg-subtle opacity-0 group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
