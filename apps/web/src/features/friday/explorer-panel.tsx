import {
  MessageSquarePlus,
  ChevronRight,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  ListCollapse,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useActiveStatus } from '../edith/edith-store';
import { PromptDialog } from '../edith/prompt-dialog';
import { addPathToChat } from './chat/chat-context';
import { useActiveTabs, useFridayStore } from './friday-store';
import { ExplorerSections } from './ide/explorer-sections';
import { shortcutHint } from './shortcuts';
import { PATH_DRAG_TYPE } from './terminal/terminal-io';
import { names } from '@/lib/names';

interface TreeNode {
  name: string;
  path: string;
  children: Map<string, TreeNode> | null;
}

function buildTree(files: readonly string[]): TreeNode {
  const root: TreeNode = { name: '', path: '', children: new Map() };
  for (const file of files) {
    const parts = file.split('/');
    let node = root;
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1;
      let child = node.children!.get(part);
      if (!child) {
        child = {
          name: part,
          path: parts.slice(0, i + 1).join('/'),
          children: isFile ? null : new Map(),
        };
        node.children!.set(part, child);
      }
      node = child;
    });
  }
  return root;
}

const sorted = (node: TreeNode) =>
  [...(node.children?.values() ?? [])].sort((a, b) =>
    !!a.children === !!b.children ? a.name.localeCompare(b.name) : a.children ? -1 : 1,
  );

const STATUS_TONE: Record<string, string> = {
  conflict: 'text-danger',
  untracked: 'text-success',
  modified: 'text-warning',
};

/** The repository's files as a tree: open, create, rename, delete. */
export function ExplorerPanel() {
  const files = useFridayStore((s) => s.files);
  const loading = useFridayStore((s) => s.filesLoading);
  const error = useFridayStore((s) => s.filesError);
  const loadFiles = useFridayStore((s) => s.loadFiles);
  const open = useFridayStore((s) => s.open);
  const createFile = useFridayStore((s) => s.createFile);
  const renamePath = useFridayStore((s) => s.renamePath);
  const deletePath = useFridayStore((s) => s.deletePath);
  // Alt+N from anywhere in F.R.I.D.A.Y. leaves a request here.
  const newFilePending = useFridayStore((s) => s.newFilePending);
  const clearNewFile = useFridayStore((s) => s.clearNewFile);
  const buffers = useFridayStore((s) => s.buffers);
  const { key, active } = useActiveTabs();
  const status = useActiveStatus();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles, key]);

  const tree = useMemo(() => buildTree(files?.list ?? []), [files]);
  const activePath = active ? buffers[active]?.path : undefined;

  // Reveal the active file's folders (adjusting state while rendering, once per file).
  const [revealed, setRevealed] = useState<string | undefined>(undefined);
  if (activePath !== revealed) {
    setRevealed(activePath);
    if (activePath) {
      const parts = activePath.split('/');
      const next = new Set(expanded);
      for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/'));
      if (next.size !== expanded.size) setExpanded(next);
    }
  }

  const tone = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of status?.entries ?? []) {
      const kind =
        e.kind === 'conflict' ? 'conflict' : e.kind === 'untracked' ? 'untracked' : 'modified';
      map.set(e.path, STATUS_TONE[kind]!);
      // Folders take the colour of a changed file inside them.
      const parts = e.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!map.has(dir) || kind === 'conflict') map.set(dir, STATUS_TONE[kind]!);
      }
    }
    return map;
  }, [status]);

  const dirty = useMemo(
    () =>
      new Set(
        Object.values(buffers)
          .filter((b) => b.dirty && b.key === key)
          .map((b) => b.path),
      ),
    [buffers, key],
  );

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const activeDir = activePath?.includes('/') ? activePath.replace(/\/[^/]*$/, '/') : '';

  const render = (node: TreeNode, depth: number): React.ReactNode =>
    sorted(node).map((child) => {
      const isDir = !!child.children;
      const isOpen = expanded.has(child.path);
      return (
        <li key={child.path} role="treeitem" aria-expanded={isDir ? isOpen : undefined}>
          <div
            className={cn(
              'group flex h-6 items-center gap-1 pr-1 text-xs',
              child.path === activePath ? 'bg-accent-muted text-fg' : 'hover:bg-surface-hover',
            )}
            style={{ paddingLeft: 6 + depth * 12 }}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
              onClick={() => (isDir ? toggle(child.path) : void open(child.path))}
              title={child.path}
              draggable
              onDragStart={(e) => {
                // Dropped on a terminal, this types the path.
                e.dataTransfer.setData(PATH_DRAG_TYPE, child.path);
                e.dataTransfer.setData('text/plain', child.path);
                e.dataTransfer.effectAllowed = 'copy';
              }}
            >
              {isDir ? (
                <>
                  <ChevronRight
                    className={cn(
                      'size-3 shrink-0 text-fg-subtle transition-transform',
                      isOpen && 'rotate-90',
                    )}
                  />
                  {isOpen ? (
                    <FolderOpen className="size-3.5 shrink-0 text-accent" />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-accent" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3 shrink-0" />
                  <File className="size-3.5 shrink-0 text-fg-subtle" />
                </>
              )}
              <span className={cn('truncate', tone.get(child.path) ?? 'text-fg')}>
                {child.name}
              </span>
              {dirty.has(child.path) && (
                <span className="ml-1 size-1.5 shrink-0 rounded-full bg-fg-muted" />
              )}
            </button>
            {!isDir && (
              <span className="flex shrink-0 items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Add ${child.path} to the chat`}
                  title="Add to the chat"
                  onClick={() => addPathToChat(child.path)}
                >
                  <MessageSquarePlus />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Rename ${child.path}`}
                  onClick={() => setRenaming(child.path)}
                >
                  <Pencil />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="text-danger"
                  aria-label={`Delete ${child.path}`}
                  onClick={() => setDeleting(child.path)}
                >
                  <Trash2 />
                </Button>
              </span>
            )}
          </div>
          {isDir && isOpen && <ul role="group">{render(child, depth + 1)}</ul>}
        </li>
      );
    });

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2">
        <span className="text-2xs font-semibold tracking-wide text-fg-subtle uppercase">Files</span>
        <span className="ml-auto flex items-center">
          <Tooltip content={`New file (${shortcutHint('newFile')})`}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="New file"
              onClick={() => setCreating(true)}
            >
              <FilePlus />
            </Button>
          </Tooltip>
          <Tooltip content="Refresh">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Refresh files"
              onClick={() => void loadFiles(true)}
            >
              <RefreshCw className={cn(loading && 'animate-spin')} />
            </Button>
          </Tooltip>
          <Tooltip content="Collapse all">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Collapse all"
              onClick={() => setExpanded(new Set())}
            >
              <ListCollapse />
            </Button>
          </Tooltip>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1">
        {error ? (
          <p className="p-3 text-xs text-danger">{error}</p>
        ) : !files && loading ? (
          <p className="flex items-center gap-2 p-3 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Reading files…
          </p>
        ) : (
          <ul role="tree" aria-label="Files">
            {render(tree, 0)}
          </ul>
        )}
        {files?.truncated && (
          <p className="p-3 text-2xs text-fg-subtle">
            Only the first {files.list.length.toLocaleString()} files are listed. Use{' '}
            {shortcutHint('quickOpen')} or search to reach the rest.
          </p>
        )}
      </div>
      <ExplorerSections />

      <PromptDialog
        open={creating || newFilePending}
        onOpenChange={(o) => {
          setCreating(o);
          if (!o) clearNewFile();
        }}
        title="New file"
        description="A path inside the repository; missing folders are created."
        fields={[
          {
            id: 'path',
            label: 'Path',
            initial: activeDir,
            placeholder: 'src/new-file.ts',
            mono: true,
          },
        ]}
        confirmLabel="Create"
        onSubmit={async ({ path }) => {
          const clean = (path ?? '').trim().replace(/^\/+/, '');
          if (clean) await createFile(clean);
        }}
      />
      <PromptDialog
        open={renaming !== null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title="Rename or move"
        fields={[{ id: 'path', label: 'New path', initial: renaming ?? '', mono: true }]}
        confirmLabel="Rename"
        onSubmit={async ({ path }) => {
          const to = (path ?? '').trim().replace(/^\/+/, '');
          if (renaming && to && to !== renaming) await renamePath(renaming, to);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        destructive
        title={`Delete ${deleting ?? ''}?`}
        description={`The file is removed from disk. If it is tracked, ${names().module('edith')} shows the deletion as a change you can still discard; an untracked file is gone for good.`}
        confirmLabel="Delete"
        onConfirm={async () => {
          if (deleting) await deletePath(deleting);
        }}
      />
    </div>
  );
}
