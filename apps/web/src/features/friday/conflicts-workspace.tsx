import { CodeXml, GitMerge, PartyPopper } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { fridayViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { usePanelWidth } from '@/hooks/use-panel-width';
import { keyOf, selectFridayTarget, useActiveStatus, useEdithStore } from '../edith/edith-store';
import { ConflictsPanel } from './conflicts-panel';
import { EditorPane } from './editor-pane';
import { bufferId, useFridayStore } from './friday-store';
import { useExtensionRuntime } from './extensions/use-extension-runtime';
import { SymbolPicker } from './symbol-picker';
import { useDiskSync, useUnsavedGuard } from './use-editor-lifecycle';
import { useFridayShortcuts } from './use-friday-shortcuts';
import { names } from '@/lib/names';
import { ModuleName } from '@/components/names';

/**
 * E.D.I.T.H.'s Conflicts view: every conflicted file on the left, the selected
 * one in a full editor on the right (F.R.I.D.A.Y.'s, without tabs).
 * `?file=<path>&line=<n>` picks the file and the line to start on.
 */
export function ConflictsWorkspace() {
  const status = useActiveStatus();
  const key = useEdithStore((s) => keyOf(selectFridayTarget(s)));
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const panel = usePanelWidth('edith.conflicts', 320, 240, 640);
  const conflicted = status?.entries.filter((e) => e.kind === 'conflict').map((e) => e.path) ?? [];
  const requested = params.get('file');
  const [picked, setPicked] = useState<string | null>(null);
  // The file the user picked while it is still conflicted; else the one asked for in the URL;
  // else the first one. Marking a file resolved moves on to the next.
  const selected =
    (picked && conflicted.includes(picked) && picked) ||
    (requested && conflicted.includes(requested) && requested) ||
    conflicted[0] ||
    null;
  const id = key && selected ? bufferId(key, selected) : null;
  const idRef = useRef(id);
  useEffect(() => {
    idRef.current = id;
  }, [id]);

  // The URL's line applies once, to the file it names.
  const startLine = useRef(
    requested && params.get('line') ? { path: requested, line: Number(params.get('line')) } : null,
  );

  useEffect(() => {
    if (!key || !selected) return;
    const store = useFridayStore.getState();
    const at = startLine.current?.path === selected ? { line: startLine.current.line } : undefined;
    startLine.current = null;
    store.openBuffer(selected, at);
    return () => useFridayStore.getState().release(bufferId(key, selected));
  }, [key, selected]);

  useFridayShortcuts({ mode: 'file', bufferId: () => idRef.current });
  useExtensionRuntime();
  useDiskSync();
  useUnsavedGuard();

  const header = selected ? (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-xs">
      <GitMerge className="size-3.5 text-danger" />
      <span className="truncate font-mono text-fg" title={selected}>
        {selected}
      </span>
      <Button
        size="xs"
        variant="ghost"
        className="ml-auto"
        title={`Open this file as a tab in ${names().module('friday')}`}
        onClick={() => {
          void useFridayStore.getState().open(selected);
          void navigate(fridayViewPath('explorer'));
        }}
      >
        <CodeXml /> Open in <ModuleName id="friday" />
      </Button>
    </div>
  ) : null;

  return (
    <div className="flex h-full min-h-0">
      <aside
        aria-label="Conflicted files"
        className="flex shrink-0 flex-col border-r border-border bg-surface"
        style={{ width: panel.width }}
      >
        <ConflictsPanel
          selected={selected}
          onOpen={(path, line) => {
            setPicked(path);
            useFridayStore.getState().openBuffer(path, line ? { line } : undefined);
          }}
        />
      </aside>
      <ResizeHandle
        label="Resize the conflicted files list"
        width={panel.width}
        min={panel.min}
        max={panel.max}
        onResize={panel.setWidth}
        onReset={panel.reset}
      />
      <EditorPane
        bufferId={id}
        header={header}
        empty={
          <div className="absolute inset-0 flex items-center justify-center bg-bg">
            <EmptyState
              icon={status?.operation ? PartyPopper : GitMerge}
              title={status?.operation ? 'Nothing left to resolve' : 'No conflicts'}
              description={
                status?.operation
                  ? `Finish the ${status.operation} with Continue in the banner above.`
                  : 'Conflicted files open here when a merge, rebase, cherry-pick or stash stops.'
              }
            />
          </div>
        }
      />
      <SymbolPicker />
    </div>
  );
}
