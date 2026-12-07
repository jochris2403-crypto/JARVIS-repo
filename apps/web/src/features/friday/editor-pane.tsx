import { EditorView } from '@codemirror/view';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  FileWarning,
  GitMerge,
  Lock,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { resolveConflict } from '@/api/git';
import { fridayViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useActiveStatus, useEdithStore } from '../edith/edith-store';
import {
  acceptAllConflicts,
  conflictsOf,
  currentConflictIndex,
  gotoConflict,
} from './editor/conflicts';
import { languageName } from './editor/setup';
import {
  editorStates,
  getActiveView,
  setActiveView,
  useActiveTabs,
  useFridayStore,
  type Buffer,
} from './friday-store';
import { formatBytes, hasTextPreview, previewKind } from './binary-preview';
import { BinaryViewer, ImageViewer } from './binary-viewer';
import { formatterFor, formatView } from './extensions/format';
import { useExtensionsStore } from './extensions/extensions-store';
import { shortcutHint } from './shortcuts';
import { Breadcrumbs } from './ide/breadcrumbs';
import { EditorMenu } from './ide/editor-menu';
import { MarkdownBar, MarkdownPreview } from './ide/markdown-preview';
import { useMarkdownView } from './ide/use-markdown-view';

const fileName = (path: string) => path.split('/').pop() ?? path;

/**
 * Tabs, the editor, and the status line. One CodeMirror view shows whichever buffer is active.
 * E.D.I.T.H.'s Conflicts view passes `bufferId` and a `header` instead: one file, no tabs.
 */
export function EditorPane({
  bufferId,
  header,
  empty,
}: {
  bufferId?: string | null;
  header?: React.ReactNode;
  empty?: React.ReactNode;
} = {}) {
  const tabs = useActiveTabs();
  const single = bufferId !== undefined;
  const active = single ? bufferId : tabs.active;
  const buffer = useFridayStore((s) => (active ? s.buffers[active] : undefined));
  const [closing, setClosing] = useState<string | null>(null);
  /** Text files shown rendered (SVG), by buffer. */
  const [previewing, setPreviewing] = useState<Record<string, string>>({});
  const ensureLoaded = useFridayStore((s) => s.ensureLoaded);
  const status = buffer?.status;
  const markdown = useMarkdownView(buffer);
  useEffect(() => {
    if (active) ensureLoaded(active);
  }, [active, status, ensureLoaded]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {single ? (
        header
      ) : (
        <TabBar tabs={tabs.tabs} active={active} onClose={(id) => setClosing(id)} />
      )}
      {buffer && buffer.status === 'ready' && <BufferBanners buffer={buffer} />}
      {buffer && buffer.status === 'ready' && !buffer.binary && hasTextPreview(buffer.path) && (
        <PreviewToggle
          on={buffer.id in previewing}
          onChange={(on) =>
            setPreviewing(({ [buffer.id]: _dropped, ...rest }) =>
              on
                ? { ...rest, [buffer.id]: editorStates.get(buffer.id)?.doc.toString() ?? '' }
                : rest,
            )
          }
        />
      )}
      {buffer && markdown && <MarkdownBar buffer={buffer} view={markdown} />}
      {buffer && buffer.status === 'ready' && <ConflictBar buffer={buffer} />}
      {buffer && buffer.status === 'ready' && !single && <Breadcrumbs buffer={buffer} />}
      <div className="flex min-h-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">
          <EditorHost bufferId={buffer?.status === 'ready' && !buffer.binary ? buffer.id : null} />
          {buffer?.status === 'ready' && buffer.binary && (
            <BinaryViewer
              key={buffer.id}
              target={buffer.target}
              path={buffer.path}
              size={buffer.size}
              version={buffer.hash}
            />
          )}
          {buffer?.status === 'ready' && !buffer.binary && buffer.id in previewing && (
            <div className="absolute inset-0 flex flex-col bg-bg">
              <ImageViewer
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewing[buffer.id]!)}`}
                name={fileName(buffer.path)}
                size={0}
              />
            </div>
          )}
          {buffer && markdown === 'preview' && <MarkdownPreview buffer={buffer} full />}
          {!buffer && (empty ?? <Welcome />)}
          {buffer?.status === 'loading' && (
            <Overlay>
              <Spinner className="size-3.5" /> Opening {buffer.path}…
            </Overlay>
          )}
          {buffer?.status === 'error' && (
            <Overlay>
              <span className="text-danger">{buffer.error}</span>
            </Overlay>
          )}
        </div>
        {buffer && markdown === 'split' && <MarkdownPreview buffer={buffer} full={false} />}
      </div>
      <StatusLine buffer={buffer} />
      {!single && <CloseDialog id={closing} onDone={() => setClosing(null)} />}
    </div>
  );
}

function Overlay({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-2 bg-bg text-xs text-fg-muted">
      {children}
    </div>
  );
}

function Welcome() {
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-bg">
      <EmptyState
        icon={FileWarning}
        title="No file open"
        description={`Pick one in the explorer, press ${shortcutHint('quickOpen')} to open a file by name, or ${shortcutHint('searchFiles')} to search inside every file.`}
      />
    </div>
  );
}

function TabBar({
  tabs,
  active,
  onClose,
}: {
  tabs: string[];
  active: string | null;
  onClose: (id: string) => void;
}) {
  const buffers = useFridayStore((s) => s.buffers);
  const setActive = useFridayStore((s) => s.setActive);
  const close = useFridayStore((s) => s.close);
  const keepTab = useFridayStore((s) => s.keepTab);
  const previewId = useFridayStore((s) => {
    const first = tabs[0] ? s.buffers[tabs[0]] : undefined;
    return first ? (s.preview[first.key] ?? null) : null;
  });
  const status = useActiveStatus();
  const conflicted = new Set(
    status?.entries.filter((e) => e.kind === 'conflict').map((e) => e.path) ?? [],
  );
  const requestClose = (id: string) => {
    if (!close(id)) onClose(id);
  };
  if (!tabs.length) {
    return (
      <div className="flex h-8 shrink-0 justify-end border-b border-border bg-surface">
        <EditorMenu />
      </div>
    );
  }
  return (
    <div className="flex h-8 shrink-0 border-b border-border bg-surface">
      <div role="tablist" aria-label="Open files" className="flex min-w-0 flex-1 overflow-x-auto">
        {tabs.map((id) => {
          const b = buffers[id];
          if (!b) return null;
          const selected = id === active;
          return (
            <div
              key={id}
              role="tab"
              aria-selected={selected}
              title={id === previewId ? `${b.path} — preview (double-click to keep)` : b.path}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(id)}
              onDoubleClick={() => keepTab(id)}
              onAuxClick={(e) => {
                if (e.button === 1) requestClose(id);
              }}
              className={cn(
                'group flex max-w-56 shrink-0 items-center gap-1.5 border-r border-border pr-1 pl-3 text-xs',
                selected
                  ? 'bg-bg text-fg shadow-[inset_0_2px_0_var(--accent)]'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              <span
                className={cn(
                  'truncate',
                  conflicted.has(b.path) && 'text-danger',
                  id === previewId && 'italic',
                )}
              >
                {fileName(b.path)}
              </span>
              <button
                type="button"
                aria-label={b.dirty ? `Close ${b.path} (unsaved)` : `Close ${b.path}`}
                onClick={(e) => {
                  e.stopPropagation();
                  requestClose(id);
                }}
                className="flex size-5 items-center justify-center rounded-sm hover:bg-surface-active"
              >
                {b.dirty ? (
                  <span className="size-2 rounded-full bg-fg-muted group-hover:hidden" />
                ) : null}
                <X className={cn('size-3', b.dirty && 'hidden group-hover:block')} />
              </button>
            </div>
          );
        })}
      </div>
      <EditorMenu />
    </div>
  );
}

/** The single CodeMirror view; swaps in each buffer's saved state so undo history survives tab switches. */
function EditorHost({ bufferId }: { bufferId: string | null }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const reveal = useFridayStore((s) => s.reveal);
  const clearReveal = useFridayStore((s) => s.clearReveal);
  const status = useFridayStore((s) => (bufferId ? s.buffers[bufferId]?.status : undefined));

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({ parent: hostRef.current });
    viewRef.current = view;
    setActiveView(view);
    return () => {
      setActiveView(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !bufferId) return;
    const state = editorStates.get(bufferId);
    if (state && view.state !== state) {
      view.setState(state);
      // A preview from the search list keeps the focus in the list.
      const r = useFridayStore.getState().reveal;
      if (!(r && r.id === bufferId && r.focus === false)) view.focus();
    }
  }, [bufferId, status]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !reveal || reveal.id !== bufferId || view.state !== editorStates.get(bufferId)) {
      return;
    }
    const doc = view.state.doc;
    const line = doc.line(Math.min(Math.max(1, reveal.line), doc.lines));
    const from = Math.min(line.from + Math.max(0, (reveal.column ?? 1) - 1), line.to);
    const to = Math.min(from + (reveal.length ?? 0), doc.length);
    view.dispatch({
      selection: { anchor: from, head: to },
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    });
    if (reveal.focus !== false) view.focus();
    clearReveal();
  }, [reveal, bufferId, status, clearReveal]);

  return (
    <div
      ref={hostRef}
      className={cn('absolute inset-0', !bufferId && 'invisible')}
      data-testid="friday-editor"
    />
  );
}

function BufferBanners({ buffer }: { buffer: Buffer }) {
  const reload = useFridayStore((s) => s.reload);
  const keepMine = useFridayStore((s) => s.keepMine);
  const save = useFridayStore((s) => s.save);
  const close = useFridayStore((s) => s.close);
  if (buffer.binary) return null;
  if (!buffer.utf8) {
    return (
      <Banner tone="muted" icon={Lock}>
        This file is not UTF-8. It is shown read-only so saving cannot change bytes you did not
        edit.
      </Banner>
    );
  }
  if (buffer.deleted) {
    return (
      <Banner tone="warning" icon={CircleAlert}>
        {buffer.path} does not exist on disk.
        <Button size="xs" variant="outline" onClick={() => void save(buffer.id)}>
          <Save /> Save to create it
        </Button>
        <Button size="xs" variant="ghost" onClick={() => close(buffer.id, true)}>
          Close
        </Button>
      </Banner>
    );
  }
  if (buffer.diskChanged) {
    return (
      <Banner tone="warning" icon={CircleAlert}>
        {buffer.path} changed on disk while you were editing it.
        <Button size="xs" variant="outline" onClick={() => void reload(buffer.id)}>
          <RotateCcw /> Reload from disk (discard mine)
        </Button>
        <Button size="xs" variant="ghost" onClick={() => void keepMine(buffer.id)}>
          Keep mine — next save overwrites
        </Button>
      </Banner>
    );
  }
  return null;
}

/** Switches an SVG between its code and the rendered image (of the text being edited). */
function PreviewToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-surface px-2 text-2xs">
      <span className="mr-1 text-fg-subtle">View</span>
      <Button
        size="xs"
        variant={on ? 'ghost' : 'secondary'}
        aria-pressed={!on}
        onClick={() => onChange(false)}
      >
        Code
      </Button>
      <Button
        size="xs"
        variant={on ? 'secondary' : 'ghost'}
        aria-pressed={on}
        onClick={() => onChange(true)}
      >
        Preview
      </Button>
    </div>
  );
}

function Banner({
  tone,
  icon: Icon,
  children,
}: {
  tone: 'warning' | 'muted';
  icon: typeof Lock;
  children: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs',
        tone === 'warning'
          ? 'border-warning/40 bg-warning-muted text-fg'
          : 'border-border bg-surface text-fg-muted',
      )}
    >
      <Icon className={cn('size-3.5', tone === 'warning' ? 'text-warning' : 'text-fg-subtle')} />
      {children}
    </div>
  );
}

/** Shown while the active file has conflict markers: navigation, bulk accept, and "mark resolved". */
function ConflictBar({ buffer }: { buffer: Buffer }) {
  useFridayStore((s) => s.editVersion);
  useFridayStore((s) => s.cursor);
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const save = useFridayStore((s) => s.save);
  const state = editorStates.get(buffer.id);
  const regions = state ? conflictsOf(state) : [];
  const unmerged = status?.entries.some((e) => e.kind === 'conflict' && e.path === buffer.path);
  if (!regions.length && !unmerged) return null;
  const index = state ? currentConflictIndex(state) : -1;
  const view = () => viewOf(buffer.id);

  const markResolved = async () => {
    if (buffer.dirty && !(await save(buffer.id))) return;
    await run((t) => resolveConflict(t, { path: buffer.path, strategy: 'mark-resolved' }), {
      success: `${buffer.path} marked as resolved`,
    });
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning/40 bg-warning-muted px-3 py-1 text-xs">
      <GitMerge className="size-3.5 text-warning" />
      {regions.length ? (
        <>
          <span className="font-medium text-fg">
            {regions.length} conflict{regions.length === 1 ? '' : 's'}
          </span>
          <span className="text-fg-muted">
            {index >= 0 ? `— at ${index + 1} of ${regions.length}` : ''}
          </span>
          <Tooltip content={`Previous conflict (${shortcutHint('prevConflict')})`}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Previous conflict"
              onClick={() => {
                const v = view();
                if (v) gotoConflict(v, -1);
              }}
            >
              <ChevronUp />
            </Button>
          </Tooltip>
          <Tooltip content={`Next conflict (${shortcutHint('nextConflict')})`}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Next conflict"
              onClick={() => {
                const v = view();
                if (v) gotoConflict(v, 1);
              }}
            >
              <ChevronDown />
            </Button>
          </Tooltip>
          <span className="mx-1 h-4 w-px bg-border" />
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const v = view();
              if (v) acceptAllConflicts(v, 'ours');
            }}
          >
            Accept all current
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const v = view();
              if (v) acceptAllConflicts(v, 'theirs');
            }}
          >
            Accept all incoming
          </Button>
        </>
      ) : (
        <span className="text-fg">
          No conflict markers left{buffer.dirty ? ' — save, then mark the file resolved.' : '.'}
        </span>
      )}
      {unmerged && (
        <Tooltip
          content={
            regions.length
              ? 'Resolve every conflict first'
              : 'Saves the file and stages it (git add), telling git the conflict is resolved'
          }
        >
          <span className="ml-auto">
            <Button
              size="xs"
              variant={regions.length > 0 ? 'outline' : 'primary'}
              disabled={regions.length > 0}
              onClick={() => void markResolved()}
            >
              <Save /> {buffer.dirty ? 'Save and mark resolved' : 'Mark resolved'}
            </Button>
          </span>
        </Tooltip>
      )}
    </div>
  );
}

function viewOf(id: string): EditorView | null {
  const view = getActiveView();
  return view && view.state === editorStates.get(id) ? view : null;
}

function StatusLine({ buffer }: { buffer: Buffer | undefined }) {
  const cursor = useFridayStore((s) => s.cursor);
  if (!buffer || buffer.status !== 'ready') {
    return <div className="h-6 shrink-0 border-t border-border bg-surface" />;
  }
  return (
    <div
      aria-label="Editor status"
      className="flex h-6 shrink-0 items-center gap-4 overflow-hidden border-t border-border bg-surface px-3 font-mono text-2xs whitespace-nowrap text-fg-muted [&>*]:shrink-0 [&>.truncate]:min-w-0 [&>.truncate]:shrink"
    >
      <span className="truncate">{buffer.path}</span>
      {buffer.binary ? (
        // No text cursor, line endings or encoding to report for a binary file.
        <span className="ml-auto">
          {formatBytes(buffer.size)} ·{' '}
          {previewKind(buffer.path) === 'hex' ? 'binary' : previewKind(buffer.path)}
        </span>
      ) : (
        <TextStatus buffer={buffer} cursor={cursor} />
      )}
    </div>
  );
}

function TextStatus({
  buffer,
  cursor,
}: {
  buffer: Buffer;
  cursor: { line: number; column: number; selected: number };
}) {
  return (
    <>
      {buffer.dirty && <span className="text-warning">● unsaved</span>}
      <span className="ml-auto">
        Ln {cursor.line}, Col {cursor.column}
        {cursor.selected ? ` (${cursor.selected} selected)` : ''}
      </span>
      <FormatterBadge buffer={buffer} />
      <span>{languageName(buffer.path)}</span>
      <span>{buffer.eol === '\r\n' ? 'CRLF' : 'LF'}</span>
      <span>
        {buffer.utf8 ? 'UTF-8' : 'not UTF-8'}
        {buffer.bom ? ' with BOM' : ''}
      </span>
    </>
  );
}

/** Which formatter handles this file: click to format, or to go and enable one. */
function FormatterBadge({ buffer }: { buffer: Buffer }) {
  useExtensionsStore((s) => s.enabled);
  const navigate = useNavigate();
  const { enabled, available } = formatterFor(buffer.path);
  if (!available.length || buffer.binary || !buffer.utf8) return null;
  return enabled ? (
    <button
      type="button"
      className="hover:text-fg"
      title={`Format document with ${enabled.name} (${shortcutHint('formatDocument')})`}
      onClick={() => {
        const view = viewOf(buffer.id);
        if (view) void formatView(view, buffer.path);
      }}
    >
      {enabled.name}
    </button>
  ) : (
    <button
      type="button"
      className="text-fg-subtle hover:text-fg"
      title={`Enable ${available[0]!.name} in Extensions to format this file`}
      onClick={() => void navigate(fridayViewPath('extensions'))}
    >
      No formatter
    </button>
  );
}

/** Asked before closing a tab with unsaved changes. */
function CloseDialog({ id, onDone }: { id: string | null; onDone: () => void }) {
  const buffer = useFridayStore((s) => (id ? s.buffers[id] : undefined));
  const save = useFridayStore((s) => s.save);
  const close = useFridayStore((s) => s.close);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={!!buffer} onOpenChange={(open) => !open && !busy && onDone()}>
      <DialogContent showClose={false} className="max-w-md" role="alertdialog">
        <DialogBody className="flex flex-col gap-1.5 pt-5">
          <DialogTitle>Save changes to {buffer ? fileName(buffer.path) : ''}?</DialogTitle>
          <DialogDescription>Your changes are lost if you close without saving.</DialogDescription>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onDone} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="ghost"
            className="text-danger"
            disabled={busy}
            onClick={() => {
              if (id) close(id, true);
              onDone();
            }}
          >
            Don’t save
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              if (!id) return;
              setBusy(true);
              void save(id).then((ok) => {
                setBusy(false);
                if (ok) {
                  close(id, true);
                  onDone();
                }
              });
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
