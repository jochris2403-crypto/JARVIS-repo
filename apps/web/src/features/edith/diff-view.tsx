import type { GitDiffFile, GitDiffHunk, GitDiffLine } from '@jarvis/shared';
import { Columns2, FileWarning, Minus, Plus, Rows2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { cn } from '@/lib/utils';
import { useEdithStore } from './edith-store';
import { buildHunkPatch, isChangeLine, pairLines } from './model';

/** What a hunk's buttons do, depending on which side of the index the diff shows. */
export interface HunkActions {
  /** Stage (unstaged diff) or unstage (staged diff): returns the patch's apply mode. */
  primary?: { label: string; icon: 'plus' | 'minus'; apply: (patch: string) => void };
  /** Discard (unstaged diff only). */
  discard?: (patch: string) => void;
}

export function DiffView({
  file,
  actions,
  reverseForPrimary = false,
  className,
}: {
  file: GitDiffFile;
  actions?: HunkActions;
  /** True when the primary action applies the patch in reverse (unstaging). */
  reverseForPrimary?: boolean;
  className?: string;
}) {
  if (file.binary) {
    return (
      <div className={cn('flex items-center gap-2 p-4 text-xs text-fg-muted', className)}>
        <FileWarning className="size-4" /> Binary file — no text diff to show.
      </div>
    );
  }
  if (file.hunks.length === 0) {
    return (
      <div className={cn('p-4 text-xs text-fg-muted', className)}>
        {file.status === 'renamed'
          ? `Renamed from ${file.oldPath} without content changes.`
          : 'No content changes (mode or metadata only).'}
      </div>
    );
  }
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {file.hunks.map((hunk, i) => (
        <HunkView
          key={`${hunk.header}-${i}`}
          file={file}
          hunk={hunk}
          actions={actions}
          reverseForPrimary={reverseForPrimary}
        />
      ))}
    </div>
  );
}

function HunkView({
  file,
  hunk,
  actions,
  reverseForPrimary,
}: {
  file: GitDiffFile;
  hunk: GitDiffHunk;
  actions?: HunkActions;
  reverseForPrimary: boolean;
}) {
  const layout = useEdithStore((s) => s.diffLayout);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const canPick = !!actions?.primary || !!actions?.discard;
  const some = selected.size > 0;

  const toggle = (index: number, range: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (range && anchor !== null) {
        const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
        for (let i = from; i <= to; i++) if (isChangeLine(hunk.lines[i]!.type)) next.add(i);
      } else if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    setAnchor(index);
  };

  const patch = (reverse: boolean) =>
    buildHunkPatch(file, hunk, some ? selected : undefined, reverse);
  const scope = some ? `${selected.size} line${selected.size === 1 ? '' : 's'}` : 'hunk';

  return (
    <section className="overflow-hidden rounded-md border border-border bg-surface">
      <header className="flex items-center gap-2 border-b border-border bg-surface-raised px-2 py-1">
        <code className="truncate font-mono text-2xs text-fg-subtle">{hunk.header}</code>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {some && (
            <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear selection
            </Button>
          )}
          {actions?.discard && (
            <Button
              size="xs"
              variant="ghost"
              className="text-danger"
              onClick={() => {
                actions.discard!(patch(true));
                setSelected(new Set());
              }}
            >
              <Undo2 /> Discard {scope}
            </Button>
          )}
          {actions?.primary && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                actions.primary!.apply(patch(reverseForPrimary));
                setSelected(new Set());
              }}
            >
              {actions.primary.icon === 'plus' ? <Plus /> : <Minus />} {actions.primary.label}{' '}
              {scope}
            </Button>
          )}
        </div>
      </header>
      {layout === 'horizontal' ? (
        <SplitLines lines={hunk.lines} canPick={canPick} selected={selected} onPick={toggle} />
      ) : (
        <UnifiedLines lines={hunk.lines} canPick={canPick} selected={selected} onPick={toggle} />
      )}
      {canPick && !some && (
        <p className="border-t border-border px-2 py-1 text-2xs text-fg-subtle">
          Click changed lines to pick them (Shift-click for a range); the buttons then act on just
          those lines.
        </p>
      )}
    </section>
  );
}

interface LinesProps {
  lines: readonly GitDiffLine[];
  canPick: boolean;
  selected: ReadonlySet<number>;
  onPick: (index: number, range: boolean) => void;
}

const lineTone = (type: GitDiffLine['type']) =>
  type === 'add' ? 'bg-success-muted' : type === 'del' ? 'bg-danger-muted' : undefined;
const NUMBER_CELL =
  'w-10 border-r border-border px-1.5 text-right align-top text-fg-subtle select-none';

function Sign({ type }: { type: GitDiffLine['type'] }) {
  return (
    <td
      className={cn(
        'w-4 text-center align-top select-none',
        type === 'add' && 'text-success',
        type === 'del' && 'text-danger',
      )}
    >
      {type === 'add' ? '+' : type === 'del' ? '−' : ''}
    </td>
  );
}

/** Vertical: old and new lines stacked in one column, as `git diff` prints them. */
function UnifiedLines({ lines, canPick, selected, onPick }: LinesProps) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse font-mono text-2xs leading-[1.6]">
        <tbody>
          {lines.map((line, i) => {
            const pickable = canPick && isChangeLine(line.type);
            const isSelected = selected.has(i);
            return (
              <tr
                key={i}
                onClick={pickable ? (e) => onPick(i, e.shiftKey) : undefined}
                aria-selected={pickable ? isSelected : undefined}
                className={cn(
                  lineTone(line.type),
                  pickable && 'cursor-pointer hover:brightness-125',
                  isSelected && 'outline outline-1 -outline-offset-1 outline-accent',
                )}
              >
                <td className={NUMBER_CELL}>{line.oldNumber ?? ''}</td>
                <td className={NUMBER_CELL}>{line.newNumber ?? ''}</td>
                <Sign type={line.type} />
                <td
                  className={cn(
                    'pr-3 whitespace-pre',
                    line.type === 'note' ? 'text-fg-subtle italic' : 'text-fg',
                  )}
                >
                  {line.content || ' '}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal: the old file on the left, the new file on the right. */
function SplitLines({ lines, canPick, selected, onPick }: LinesProps) {
  const side = (index: number | null, which: 'left' | 'right') => {
    if (index === null) {
      return <td colSpan={3} className="bg-surface-raised/60" aria-hidden />;
    }
    const line = lines[index]!;
    const pickable = canPick && isChangeLine(line.type);
    const isSelected = selected.has(index);
    const cellProps = {
      onClick: pickable ? (e: React.MouseEvent) => onPick(index, e.shiftKey) : undefined,
      className: cn(
        lineTone(line.type),
        pickable && 'cursor-pointer hover:brightness-125',
        isSelected && 'outline outline-1 -outline-offset-1 outline-accent',
      ),
    };
    return (
      <>
        <td {...cellProps} className={cn(NUMBER_CELL, cellProps.className)}>
          {which === 'left' ? line.oldNumber : line.newNumber}
        </td>
        <td {...cellProps} className={cn('w-4', cellProps.className)}>
          <span
            className={cn(
              'block text-center select-none',
              line.type === 'add' && 'text-success',
              line.type === 'del' && 'text-danger',
            )}
          >
            {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ''}
          </span>
        </td>
        <td
          {...cellProps}
          aria-selected={pickable ? isSelected : undefined}
          className={cn(
            'pr-3 align-top break-all whitespace-pre-wrap text-fg',
            which === 'left' && 'border-r border-border',
            cellProps.className,
          )}
        >
          {line.content || ' '}
        </td>
      </>
    );
  };
  return (
    <table className="w-full table-fixed border-collapse font-mono text-2xs leading-[1.6]">
      <colgroup>
        <col className="w-10" />
        <col className="w-4" />
        <col />
        <col className="w-10" />
        <col className="w-4" />
        <col />
      </colgroup>
      <tbody>
        {pairLines(lines).map((row, r) =>
          row.kind === 'note' ? (
            <tr key={r}>
              <td colSpan={6} className="px-2 text-fg-subtle italic">
                {lines[row.index]!.content}
              </td>
            </tr>
          ) : (
            <tr key={r}>
              {side(row.left, 'left')}
              {side(row.right, 'right')}
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/** Switches every diff between the stacked (vertical) and side-by-side (horizontal) layout. */
export function DiffLayoutToggle({ className }: { className?: string }) {
  const layout = useEdithStore((s) => s.diffLayout);
  const setLayout = useEdithStore((s) => s.setDiffLayout);
  return (
    <SegmentedControl
      aria-label="Diff layout"
      className={className}
      value={layout}
      onChange={setLayout}
      options={[
        { value: 'vertical', label: 'Vertical', icon: Rows2 },
        { value: 'horizontal', label: 'Horizontal', icon: Columns2 },
      ]}
    />
  );
}

/** A compact summary of a file's change counts. */
export function ChangeCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-2xs">
      {additions > 0 && <span className="text-success">+{additions}</span>}
      {deletions > 0 && <span className="text-danger">−{deletions}</span>}
    </span>
  );
}
