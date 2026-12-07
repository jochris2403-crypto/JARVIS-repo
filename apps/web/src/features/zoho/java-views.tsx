import { ChevronRight, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { EXTERNAL_FILES_REPO, fetchFile } from '@/api/git';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import {
  hierarchyChildren,
  openHierarchyItem,
  openLocation,
  useJavaNavStore,
  type HierarchyItem,
  type HierarchyMode,
  type JavaLocation,
} from './java-nav';

/*
 * The Output panel's Java tabs: References (Eclipse's Search view, for references and
 * implementations) and Hierarchy (Call Hierarchy and Type Hierarchy, expanded on demand).
 */

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** The text of a few files, for the line previews (read once per list). */
function useLines(files: string[]) {
  const [lines, setLines] = useState<Record<string, string[]>>({});
  const key = files.join('\n');
  useEffect(() => {
    let live = true;
    void Promise.all(
      files.slice(0, 60).map(async (file) => {
        try {
          const content = await fetchFile({ repoId: EXTERNAL_FILES_REPO, worktree: null }, file);
          return [
            file,
            content.binary || content.content === null ? [] : content.content.split(/\r?\n/),
          ] as const;
        } catch {
          return [file, []] as const;
        }
      }),
    ).then((entries) => live && setLines(Object.fromEntries(entries)));
    return () => {
      live = false;
    };
    // `key` stands for the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return lines;
}

export function ReferencesView() {
  const results = useJavaNavStore((s) => s.results);
  const groups = useMemo(() => {
    const byFile = new Map<string, JavaLocation[]>();
    for (const l of results?.locations ?? []) {
      const file = l.path ?? l.uri;
      byFile.set(file, [...(byFile.get(file) ?? []), l]);
    }
    return [...byFile].sort(([a], [b]) => baseName(a).localeCompare(baseName(b)));
  }, [results]);
  const lines = useLines(groups.map(([file]) => file).filter((f) => !f.startsWith('jdt:')));

  if (!results) {
    return (
      <p className="px-3 py-2 text-2xs text-fg-subtle">
        References (⌘⇧G) and implementations of a Java symbol show here.
      </p>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <p className="shrink-0 px-3 py-1 text-2xs text-fg-muted" role="status">
        {results.title}
      </p>
      {!results.locations.length ? (
        <p className="px-3 py-1 text-2xs text-fg-subtle">Nothing found.</p>
      ) : (
        <ul aria-label="Java references" className="min-h-0 flex-1 overflow-auto pb-1 text-xs">
          {groups.map(([file, items]) => (
            <li key={file}>
              <div className="flex h-6 items-center gap-1.5 px-3 text-fg" title={file}>
                <span className="truncate font-medium">{baseName(file.split('?')[0]!)}</span>
                <span className="truncate text-2xs text-fg-subtle">{file}</span>
                <span className="ml-auto rounded-full bg-surface-raised px-1.5 text-2xs text-fg-muted">
                  {items.length}
                </span>
              </div>
              <ul>
                {items.map((l) => (
                  <li key={`${l.line}:${l.character}`}>
                    <button
                      type="button"
                      onClick={() => void openLocation(l)}
                      className="flex min-h-6 w-full items-center gap-2 py-0.5 pr-3 pl-7 text-left hover:bg-surface-hover"
                    >
                      <span className="w-12 shrink-0 text-right font-mono text-2xs text-fg-subtle tabular-nums">
                        {l.line + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-fg">
                        <LinePreview text={lines[file]?.[l.line]} location={l} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LinePreview({ text, location }: { text: string | undefined; location: JavaLocation }) {
  if (text === undefined)
    return <span className="text-fg-subtle">Col {location.character + 1}</span>;
  const start = location.character;
  const end = location.endLine === location.line ? location.endCharacter : text.length;
  const lead = text.slice(0, start).trimStart();
  return (
    <>
      {lead}
      <mark className="rounded-sm bg-accent/25 text-fg">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

const MODES: Record<'call' | 'type', { value: HierarchyMode; label: string }[]> = {
  call: [
    { value: 'callers', label: 'Callers' },
    { value: 'callees', label: 'Callees' },
  ],
  type: [
    { value: 'subtypes', label: 'Subtypes' },
    { value: 'supertypes', label: 'Supertypes' },
  ],
};

export function HierarchyView() {
  const hierarchy = useJavaNavStore((s) => s.hierarchy);
  const setHierarchy = useJavaNavStore((s) => s.setHierarchy);
  if (!hierarchy) {
    return (
      <p className="px-3 py-2 text-2xs text-fg-subtle">
        Call Hierarchy (Ctrl+Alt+H) and Type Hierarchy (F4) of a Java method or type show here.
      </p>
    );
  }
  const family = hierarchy.mode === 'callers' || hierarchy.mode === 'callees' ? 'call' : 'type';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-1">
        <span className="text-2xs text-fg-muted">
          {family === 'call' ? 'Call hierarchy of' : 'Type hierarchy of'}{' '}
          <span className="font-mono text-fg">{hierarchy.root.name}</span>
        </span>
        <SegmentedControl
          aria-label="Hierarchy direction"
          className="ml-auto"
          value={hierarchy.mode}
          onChange={(mode) => setHierarchy({ ...hierarchy, mode })}
          options={MODES[family]}
        />
      </div>
      <ul
        role="tree"
        aria-label={family === 'call' ? 'Call hierarchy' : 'Type hierarchy'}
        className="min-h-0 flex-1 overflow-auto pb-1 text-xs"
        key={`${hierarchy.mode}:${hierarchy.root.uri}:${hierarchy.root.name}`}
      >
        <HierarchyNode item={hierarchy.root} mode={hierarchy.mode} depth={0} defaultOpen />
      </ul>
    </div>
  );
}

const KIND_LABEL: Record<number, string> = {
  5: 'class',
  6: 'method',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  23: 'record',
};

function HierarchyNode({
  item,
  mode,
  depth,
  ranges,
  defaultOpen = false,
}: {
  item: HierarchyItem;
  mode: HierarchyMode;
  depth: number;
  ranges?: { start: { line: number; character: number } }[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [result, setResult] = useState<{
    children?: Awaited<ReturnType<typeof hierarchyChildren>>;
    error?: string;
  } | null>(null);
  const children = result?.children ?? null;
  const error = result?.error ?? null;
  const loading = open && !result && depth <= 30;

  useEffect(() => {
    if (!open || result || depth > 30) return;
    let live = true;
    hierarchyChildren(item, mode).then(
      (list) => live && setResult({ children: list }),
      (e: unknown) => live && setResult({ error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [open, result, item, mode, depth]);

  const at = ranges?.[0];
  return (
    <li role="treeitem" aria-expanded={open} aria-selected={false}>
      <div
        className="group flex h-6 items-center gap-1 pr-3 hover:bg-surface-hover"
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        <button
          type="button"
          aria-label={open ? `Collapse ${item.name}` : `Expand ${item.name}`}
          onClick={() => setOpen(!open)}
          className="flex size-4 shrink-0 items-center justify-center text-fg-muted"
        >
          {loading ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
          )}
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          title={item.path ?? item.uri}
          onClick={() => void openHierarchyItem(item, at as never)}
          onDoubleClick={() => setOpen(!open)}
        >
          <span className="truncate font-mono text-fg">{item.name}</span>
          {item.detail && <span className="truncate text-2xs text-fg-subtle">{item.detail}</span>}
          <span className="ml-auto shrink-0 text-2xs text-fg-subtle">
            {KIND_LABEL[item.kind] ?? ''}
            {ranges && ranges.length > 1 ? ` · ${ranges.length} calls` : ''}
          </span>
        </button>
      </div>
      {open && (
        <ul role="group">
          {error && (
            <li className="py-0.5 text-2xs text-danger" style={{ paddingLeft: 30 + depth * 14 }}>
              {error}
            </li>
          )}
          {children?.length === 0 && (
            <li className="py-0.5 text-2xs text-fg-subtle" style={{ paddingLeft: 30 + depth * 14 }}>
              {mode === 'callers'
                ? 'No callers'
                : mode === 'callees'
                  ? 'No calls'
                  : mode === 'subtypes'
                    ? 'No subtypes'
                    : 'No supertypes'}
            </li>
          )}
          {children?.map((c, i) => (
            <HierarchyNode
              key={`${c.item.uri}:${c.item.name}:${i}`}
              item={c.item}
              mode={mode}
              depth={depth + 1}
              ranges={c.ranges}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
