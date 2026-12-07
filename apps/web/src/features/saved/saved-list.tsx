import type { SavedQuery, SavedQueryFolder } from '@jarvis/shared';
import {
  Blocks,
  Bookmark,
  ChevronRight,
  Copy,
  CopyPlus,
  Ellipsis,
  Folder,
  FolderInput,
  FolderPlus,
  Pencil,
  Play,
  RefreshCw,
  Search,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { copyText } from '@/lib/clipboard';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { NameDialog } from './name-dialog';
import { useSavedStore } from './saved-store';
import { useOpenQuery } from './use-open-query';
import { names } from '@/lib/names';

type Dialog =
  | { kind: 'rename-folder'; folder: SavedQueryFolder }
  | { kind: 'delete-folder'; folder: SavedQueryFolder }
  | { kind: 'rename-query'; query: SavedQuery }
  | { kind: 'delete-query'; query: SavedQuery };

function matches(query: SavedQuery, needle: string): boolean {
  return (
    query.name.toLowerCase().includes(needle) ||
    query.description.toLowerCase().includes(needle) ||
    query.database.toLowerCase().includes(needle) ||
    query.sql.toLowerCase().includes(needle)
  );
}

/** "New folder" button for the sidebar section header. */
export function NewFolderButton() {
  const [open, setOpen] = useState(false);
  const createFolder = useSavedStore((s) => s.createFolder);
  return (
    <>
      <Tooltip content="New folder" side="right">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="New folder"
          onClick={() => setOpen(true)}
        >
          <FolderPlus />
        </Button>
      </Tooltip>
      <NameDialog
        open={open}
        onOpenChange={setOpen}
        title="New folder"
        label="Folder name"
        submitLabel="Create folder"
        onSubmit={createFolder}
      />
    </>
  );
}

/** Sidebar list of saved queries, grouped by folder, with search and actions. */
export function SavedList() {
  const folders = useSavedStore((s) => s.folders);
  const queries = useSavedStore((s) => s.queries);
  const status = useSavedStore((s) => s.status);
  const error = useSavedStore((s) => s.error);
  const load = useSavedStore((s) => s.load);
  const ensureLoaded = useSavedStore((s) => s.ensureLoaded);
  const renameFolder = useSavedStore((s) => s.renameFolder);
  const deleteFolder = useSavedStore((s) => s.deleteFolder);
  const update = useSavedStore((s) => s.update);
  const remove = useSavedStore((s) => s.remove);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<Dialog | null>(null);
  useEffect(ensureLoaded, [ensureLoaded]);

  const needle = search.trim().toLowerCase();
  const visible = useMemo(
    () => (needle ? queries.filter((q) => matches(q, needle)) : queries),
    [queries, needle],
  );

  if (status === 'idle' || status === 'loading') {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" label="Loading saved queries" /> Loading saved queries…
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-2.5">
        <p className="text-xs text-danger">Could not load saved queries. {error}</p>
        <Button size="xs" onClick={() => void load()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }

  const unfiled = visible.filter((q) => !q.folderId || !folders.some((f) => f.id === q.folderId));
  const closeDialog = () => setDialog(null);

  return (
    <>
      {queries.length === 0 && folders.length === 0 ? (
        <EmptyState
          size="sm"
          icon={Bookmark}
          title="No saved queries"
          description={`Queries you save from the ${names().workspace('query')} are kept here.`}
        />
      ) : (
        <div className="flex flex-col gap-1 px-0.5 pb-1">
          {queries.length > 0 && (
            <label className="relative mx-1 flex items-center">
              <Search className="pointer-events-none absolute left-2 size-3 text-fg-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search saved queries"
                aria-label="Search saved queries"
                className="h-6 w-full rounded-md border border-border bg-surface-raised pr-2 pl-6 text-xs text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            </label>
          )}
          <ul aria-label="Saved queries" className="flex flex-col gap-px">
            {folders.map((folder) => {
              const items = visible.filter((q) => q.folderId === folder.id);
              if (needle && items.length === 0) return null;
              const open = needle ? true : !collapsed[folder.id];
              return (
                <li key={folder.id}>
                  <div className="group flex items-center rounded-md hover:bg-surface-hover">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setCollapsed((c) => ({ ...c, [folder.id]: open }))}
                      className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 pl-1.5 text-left text-xs text-fg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <ChevronRight
                        className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
                      />
                      <Folder className="size-3.5 shrink-0 text-fg-subtle" />
                      <span className="truncate">{folder.name}</span>
                      <span className="text-2xs text-fg-subtle tabular-nums">{items.length}</span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Actions for folder ${folder.name}`}
                          className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                        >
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-44">
                        <DropdownMenuItem
                          onSelect={() => setDialog({ kind: 'rename-folder', folder })}
                        >
                          <Pencil /> Rename…
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          destructive
                          onSelect={() => setDialog({ kind: 'delete-folder', folder })}
                        >
                          <Trash2 /> Delete folder…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {open && (
                    <ul className="flex flex-col gap-px pl-3">
                      {items.length === 0 ? (
                        <li className="py-1 pl-4 text-2xs text-fg-subtle">Empty folder</li>
                      ) : (
                        items.map((query) => (
                          <SavedRow key={query.id} query={query} onDialog={setDialog} />
                        ))
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
            {unfiled.map((query) => (
              <SavedRow key={query.id} query={query} onDialog={setDialog} />
            ))}
          </ul>
          {needle && visible.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-fg-subtle">No saved query matches “{search}”.</p>
          )}
        </div>
      )}

      <NameDialog
        open={dialog?.kind === 'rename-folder'}
        onOpenChange={(open) => !open && closeDialog()}
        title="Rename folder"
        label="Folder name"
        initialValue={dialog?.kind === 'rename-folder' ? dialog.folder.name : ''}
        submitLabel="Rename"
        onSubmit={(name) =>
          dialog?.kind === 'rename-folder'
            ? renameFolder(dialog.folder.id, name)
            : Promise.resolve()
        }
      />
      <NameDialog
        open={dialog?.kind === 'rename-query'}
        onOpenChange={(open) => !open && closeDialog()}
        title="Rename saved query"
        label="Name"
        initialValue={dialog?.kind === 'rename-query' ? dialog.query.name : ''}
        submitLabel="Rename"
        onSubmit={(name) =>
          dialog?.kind === 'rename-query' ? update(dialog.query.id, { name }) : Promise.resolve()
        }
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete-folder'}
        onOpenChange={(open) => !open && closeDialog()}
        destructive
        title={`Delete folder “${dialog?.kind === 'delete-folder' ? dialog.folder.name : ''}”?`}
        description="The folder is removed. The queries in it are kept and move out of the folder."
        confirmLabel="Delete folder"
        onConfirm={() =>
          dialog?.kind === 'delete-folder' ? deleteFolder(dialog.folder.id) : undefined
        }
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete-query'}
        onOpenChange={(open) => !open && closeDialog()}
        destructive
        title={`Delete saved query “${dialog?.kind === 'delete-query' ? dialog.query.name : ''}”?`}
        description="The saved query is removed from S.T.A.R.K.. Nothing in the database is changed."
        confirmLabel="Delete query"
        onConfirm={() => (dialog?.kind === 'delete-query' ? remove(dialog.query.id) : undefined)}
      />
    </>
  );
}

function SavedRow({ query, onDialog }: { query: SavedQuery; onDialog: (d: Dialog) => void }) {
  const folders = useSavedStore((s) => s.folders);
  const opened = useSavedStore((s) => s.openedId === query.id);
  const setSaveDialog = useSavedStore((s) => s.setDialog);
  const move = useSavedStore((s) => s.move);
  const duplicate = useSavedStore((s) => s.duplicate);
  const connectionName = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === query.connectionId)?.name,
  );
  const openQuery = useOpenQuery();
  const Icon = query.mode === 'visual' ? Blocks : SquareTerminal;

  const open = async (run = false) => {
    await openQuery({ ...query, label: query.name }, { run, savedId: query.id });
  };

  return (
    <li
      className={cn(
        'group flex items-center rounded-md transition-colors',
        opened ? 'bg-surface-active' : 'hover:bg-surface-hover',
      )}
    >
      <button
        type="button"
        onClick={() => void open()}
        title={query.description || undefined}
        aria-label={`Open ${query.name}`}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pr-1 pl-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Icon className="size-3.5 shrink-0 text-fg-subtle" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-xs text-fg">{query.name}</span>
          <span className="truncate font-mono text-2xs text-fg-subtle">
            {connectionName ?? 'deleted connection'} / {query.database}
          </span>
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Actions for ${query.name}`}
            className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          <DropdownMenuItem onSelect={() => void open()}>
            <Icon /> Open in builder
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void open(true)}>
            <Play /> Run
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              void copyText(query.sql).then((ok) =>
                notify(ok ? 'success' : 'error', ok ? 'SQL copied' : 'Could not copy the SQL'),
              )
            }
            disabled={!query.sql}
          >
            <Copy /> Copy SQL
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onDialog({ kind: 'rename-query', query })}>
            <Pencil /> Rename…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSaveDialog({ mode: 'edit', id: query.id })}>
            <Pencil /> Edit details…
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FolderInput /> Move to
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-44">
              <DropdownMenuItem
                disabled={query.folderId === null}
                onSelect={() => void move(query.id, null)}
              >
                No folder
              </DropdownMenuItem>
              {folders.map((f) => (
                <DropdownMenuItem
                  key={f.id}
                  disabled={query.folderId === f.id}
                  onSelect={() => void move(query.id, f.id)}
                >
                  <Folder /> {f.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => void duplicate(query.id)}>
            <CopyPlus /> Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={() => onDialog({ kind: 'delete-query', query })}>
            <Trash2 /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
