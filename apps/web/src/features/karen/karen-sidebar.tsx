import type { KarenCollection, KarenSavedRequest } from '@jarvis/shared';
import {
  ChevronRight,
  CopyPlus,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  createKarenCollection,
  deleteKarenCollection,
  deleteKarenRequest,
  duplicateKarenRequest,
  updateKarenCollection,
  updateKarenRequest,
} from '@/api/karen';
import { karenViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { FormDialog, type FormDialogSpec } from '@/components/ui/form-dialog';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { selectActiveTab, useKarenStore } from './karen-store';
import { emptyDraft, METHOD_CLASS } from './model';

// One dialog for the whole sidebar, opened from the header button or any row.
let openForm: (spec: FormDialogSpec) => void = () => undefined;

const nameField = (initial = '') => ({
  name: 'name',
  label: 'Name',
  initial,
  validate: (v: string) => (v.trim() ? null : 'Enter a name'),
});

function newCollectionSpec(parentId: string | null): FormDialogSpec {
  return {
    title: parentId ? 'New folder' : 'New collection',
    submitLabel: 'Create',
    fields: [nameField()],
    onSubmit: async ({ name = '' }) => {
      await createKarenCollection(name.trim(), parentId);
      await useKarenStore.getState().loadCollections();
    },
  };
}

/** Sidebar header action: a new collection. */
export function NewCollectionButton() {
  return (
    <Tooltip content="New collection" side="right">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="New collection"
        onClick={() => openForm(newCollectionSpec(null))}
      >
        <Plus />
      </Button>
    </Tooltip>
  );
}

/** Sidebar tree of collections, folders and saved requests. */
export function KarenCollections() {
  const data = useKarenStore((s) => s.collections);
  const loadError = useKarenStore((s) => s.loadError);
  const loadCollections = useKarenStore((s) => s.loadCollections);
  const [form, setForm] = useState<FormDialogSpec | null>(null);
  const [removing, setRemoving] = useState<
    | { kind: 'collection'; item: KarenCollection }
    | { kind: 'request'; item: KarenSavedRequest }
    | null
  >(null);

  useEffect(() => {
    openForm = setForm;
    return () => {
      openForm = () => undefined;
    };
  }, []);
  useEffect(() => {
    if (!data) void loadCollections();
  }, [data, loadCollections]);

  const children = useMemo(() => {
    const map = new Map<string | null, KarenCollection[]>();
    for (const c of data?.collections ?? []) {
      const list = map.get(c.parentId) ?? [];
      list.push(c);
      map.set(c.parentId, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [data]);
  const requests = useMemo(() => {
    const map = new Map<string, KarenSavedRequest[]>();
    for (const r of data?.requests ?? []) {
      const list = map.get(r.collectionId) ?? [];
      list.push(r);
      map.set(r.collectionId, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [data]);

  let body;
  if (!data) {
    body = loadError ? (
      <div className="flex flex-col items-start gap-2 px-3 py-2.5">
        <p className="text-xs text-danger">Could not load collections. {loadError}</p>
        <Button size="xs" onClick={() => void loadCollections()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    ) : (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" /> Loading collections…
      </div>
    );
  } else if (data.collections.length === 0) {
    body = (
      <EmptyState
        size="sm"
        icon={FolderOpen}
        title="No collections"
        description="Group saved requests into collections and folders."
        actions={
          <Button size="xs" variant="primary" onClick={() => setForm(newCollectionSpec(null))}>
            <Plus /> New collection
          </Button>
        }
      />
    );
  } else {
    body = (
      <ul className="flex flex-col gap-px px-0.5" role="tree" aria-label="Collections">
        {(children.get(null) ?? []).map((c) => (
          <CollectionNode
            key={c.id}
            collection={c}
            depth={0}
            folders={children}
            requests={requests}
            onForm={setForm}
            onRemove={setRemoving}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      {body}
      <FormDialog spec={form} onClose={() => setForm(null)} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete ${removing?.item.name ?? ''}?`}
        description={
          removing?.kind === 'collection'
            ? 'The collection, its folders and every request saved in them are deleted.'
            : 'The saved request is deleted. An open tab keeps its contents as an unsaved draft.'
        }
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            if (removing.kind === 'collection') {
              const gone = new Set(
                (data?.requests ?? [])
                  .filter((r) =>
                    isWithin(r.collectionId, removing.item.id, data?.collections ?? []),
                  )
                  .map((r) => r.id),
              );
              await deleteKarenCollection(removing.item.id);
              for (const id of gone) useKarenStore.getState().forgetSaved(id);
            } else {
              await deleteKarenRequest(removing.item.id);
              useKarenStore.getState().forgetSaved(removing.item.id);
            }
            await loadCollections();
          } catch (err) {
            notify('error', 'Could not delete', { description: errorMessage(err) });
          }
        }}
      />
    </>
  );
}

function isWithin(
  collectionId: string,
  ancestor: string,
  all: readonly KarenCollection[],
): boolean {
  let cur: string | null = collectionId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === ancestor) return true;
    seen.add(cur);
    cur = all.find((c) => c.id === cur)?.parentId ?? null;
  }
  return false;
}

function CollectionNode({
  collection,
  depth,
  folders,
  requests,
  onForm,
  onRemove,
}: {
  collection: KarenCollection;
  depth: number;
  folders: Map<string | null, KarenCollection[]>;
  requests: Map<string, KarenSavedRequest[]>;
  onForm: (spec: FormDialogSpec) => void;
  onRemove: (
    r: { kind: 'collection'; item: KarenCollection } | { kind: 'request'; item: KarenSavedRequest },
  ) => void;
}) {
  const [open, setOpen] = useState(depth === 0);
  const sub = folders.get(collection.id) ?? [];
  const items = requests.get(collection.id) ?? [];
  const Icon = open ? FolderOpen : Folder;
  const loadCollections = useKarenStore((s) => s.loadCollections);
  const newTab = useKarenStore((s) => s.newTab);
  const setSaveAs = useKarenStore((s) => s.setSaveAs);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const newRequest = () => {
    const id = newTab(emptyDraft());
    if (pathname !== karenViewPath('requests')) void navigate(karenViewPath('requests'));
    // Saved into this collection on first save.
    void useKarenStore
      .getState()
      .saveTo(id, collection.id, 'Untitled request')
      .catch((err: unknown) => {
        setSaveAs(id);
        notify('error', 'Could not save', { description: errorMessage(err) });
      });
  };

  return (
    <li role="treeitem" aria-expanded={open} aria-selected={false}>
      <div className="group relative">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          style={{ paddingLeft: 6 + depth * 12 }}
          className="flex h-7 w-full items-center gap-1.5 rounded-md pr-7 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
        >
          <ChevronRight
            className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <Icon className="size-3.5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate font-medium">{collection.name}</span>
          <span className="text-2xs text-fg-subtle group-hover:hidden">{items.length || ''}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Actions for ${collection.name}`}
              className="absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="right">
            <DropdownMenuItem onSelect={newRequest}>
              <Plus /> New request
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onForm(newCollectionSpec(collection.id))}>
              <FolderPlus /> New folder
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                onForm({
                  title: 'Rename',
                  submitLabel: 'Rename',
                  fields: [nameField(collection.name)],
                  onSubmit: async ({ name = '' }) => {
                    await updateKarenCollection(collection.id, { name: name.trim() });
                    await loadCollections();
                  },
                })
              }
            >
              <Pencil /> Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-danger"
              onSelect={() => onRemove({ kind: 'collection', item: collection })}
            >
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <ul role="group">
          {sub.map((c) => (
            <CollectionNode
              key={c.id}
              collection={c}
              depth={depth + 1}
              folders={folders}
              requests={requests}
              onForm={onForm}
              onRemove={onRemove}
            />
          ))}
          {items.map((r) => (
            <RequestNode
              key={r.id}
              request={r}
              depth={depth + 1}
              onForm={onForm}
              onRemove={onRemove}
            />
          ))}
          {sub.length === 0 && items.length === 0 && (
            <li style={{ paddingLeft: 30 + depth * 12 }} className="py-1 text-2xs text-fg-subtle">
              Empty
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function RequestNode({
  request,
  depth,
  onForm,
  onRemove,
}: {
  request: KarenSavedRequest;
  depth: number;
  onForm: (spec: FormDialogSpec) => void;
  onRemove: (r: { kind: 'request'; item: KarenSavedRequest }) => void;
}) {
  const openSaved = useKarenStore((s) => s.openSaved);
  const loadCollections = useKarenStore((s) => s.loadCollections);
  const active = useKarenStore((s) => selectActiveTab(s)?.savedId === request.id);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <li role="treeitem" aria-selected={active} className="group relative">
      <button
        type="button"
        onClick={() => {
          openSaved(request);
          if (pathname !== karenViewPath('requests')) void navigate(karenViewPath('requests'));
        }}
        style={{ paddingLeft: 18 + depth * 12 }}
        title={request.request.url}
        className={cn(
          'flex h-6 w-full items-center gap-2 rounded-md pr-7 text-left text-xs',
          active
            ? 'bg-surface-active text-fg'
            : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
        )}
      >
        <span
          className={cn(
            'w-9 shrink-0 text-right font-mono text-[9px] font-semibold',
            METHOD_CLASS[request.request.method],
          )}
        >
          {request.request.method === 'DELETE'
            ? 'DEL'
            : request.request.method === 'OPTIONS'
              ? 'OPT'
              : request.request.method}
        </span>
        <span className="min-w-0 flex-1 truncate">{request.name}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Actions for ${request.name}`}
            className="absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right">
          <DropdownMenuItem
            onSelect={() =>
              onForm({
                title: 'Rename request',
                submitLabel: 'Rename',
                fields: [nameField(request.name)],
                onSubmit: async ({ name = '' }) => {
                  await updateKarenRequest(request.id, { name: name.trim() });
                  await loadCollections();
                  // An open tab of this request takes the new name, staying clean.
                  useKarenStore.setState((s) => ({
                    tabs: s.tabs.map((t) =>
                      t.savedId === request.id
                        ? (() => {
                            const draft = { ...t.draft, name: name.trim() };
                            const wasClean = t.baseSig === JSON.stringify(t.draft);
                            return {
                              ...t,
                              draft,
                              baseSig: wasClean ? JSON.stringify(draft) : t.baseSig,
                            };
                          })()
                        : t,
                    ),
                  }));
                },
              })
            }
          >
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              void duplicateKarenRequest(request.id).then(
                () => loadCollections(),
                (err: unknown) =>
                  notify('error', 'Could not duplicate', { description: errorMessage(err) }),
              )
            }
          >
            <CopyPlus /> Duplicate
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-danger"
            onSelect={() => onRemove({ kind: 'request', item: request })}
          >
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
