import { Blocks, SquareTerminal } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { currentQuery, type CurrentQuery } from './current-query';
import { useSavedStore } from './saved-store';

const NEW_FOLDER = '__new__';

/** Save the query on screen (new, or over the saved query it was opened from), or edit a saved query's details. */
export function SaveQueryDialog() {
  const dialog = useSavedStore((s) => s.dialog);
  const setDialog = useSavedStore((s) => s.setDialog);
  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
      <DialogContent className="max-w-md">
        {dialog && (
          <SaveForm
            key={dialog.mode === 'edit' ? dialog.id : 'create'}
            editId={dialog.mode === 'edit' ? dialog.id : null}
            onDone={() => setDialog(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SaveForm({ editId, onDone }: { editId: string | null; onDone: () => void }) {
  const folders = useSavedStore((s) => s.folders);
  const queries = useSavedStore((s) => s.queries);
  const openedId = useSavedStore((s) => s.openedId);
  const ensureLoaded = useSavedStore((s) => s.ensureLoaded);
  useEffect(ensureLoaded, [ensureLoaded]);

  const editing = editId ? queries.find((q) => q.id === editId) : undefined;
  // Captured once, when the dialog opens.
  const [query] = useState<CurrentQuery | { problem: string } | null>(() =>
    editId ? null : currentQuery(),
  );
  const opened = !editId ? queries.find((q) => q.id === openedId) : undefined;
  const canUpdate =
    opened !== undefined &&
    query !== null &&
    !('problem' in query) &&
    opened.mode === query.mode &&
    opened.connectionId === query.connectionId &&
    opened.database === query.database;
  // Start from the saved query only when Save would update it.
  const prefill = canUpdate ? opened : undefined;

  const [name, setName] = useState(
    () =>
      editing?.name ??
      prefill?.name ??
      (query && 'suggestedName' in query ? query.suggestedName : ''),
  );
  const [description, setDescription] = useState(
    editing?.description ?? prefill?.description ?? '',
  );
  const [folderId, setFolderId] = useState(editing?.folderId ?? prefill?.folderId ?? '');
  const [newFolder, setNewFolder] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<'new' | 'update' | null>(null);

  const create = useSavedStore((s) => s.create);
  const update = useSavedStore((s) => s.update);
  const createFolder = useSavedStore((s) => s.createFolder);
  const setOpened = useSavedStore((s) => s.setOpened);

  if (editId && !editing) {
    return (
      <DialogBody>
        <DialogTitle>Saved query not found</DialogTitle>
      </DialogBody>
    );
  }
  if (query && 'problem' in query) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Nothing to save yet</DialogTitle>
          <DialogDescription>{query.problem}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onDone}>Close</Button>
        </DialogFooter>
      </>
    );
  }

  const resolveFolder = async (): Promise<string | null> => {
    if (folderId !== NEW_FOLDER) return folderId || null;
    return (await createFolder(newFolder)).id;
  };

  const submit = async (kind: 'new' | 'update') => {
    if (!name.trim()) return setError('Enter a name');
    if (folderId === NEW_FOLDER && !newFolder.trim())
      return setError('Enter a name for the new folder');
    setPending(kind);
    setError(null);
    try {
      const folder = await resolveFolder();
      if (folder !== (folderId || null)) setFolderId(folder ?? '');
      const details = { name, description, folderId: folder };
      if (editing) {
        await update(editing.id, details);
        notify('success', `Saved "${name.trim()}"`);
      } else if (query) {
        const content = {
          connectionId: query.connectionId,
          database: query.database,
          mode: query.mode,
          sql: query.sql,
          builder: query.builder,
        };
        const saved =
          kind === 'update' && opened
            ? await update(opened.id, { ...details, ...content })
            : await create({ ...details, ...content });
        setOpened(saved.id);
        notify('success', kind === 'update' ? `Updated "${saved.name}"` : `Saved "${saved.name}"`);
      }
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(null);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit('new');
  };

  const mode = editing?.mode ?? (query && 'mode' in query ? query.mode : 'sql');
  const database = editing?.database ?? (query && 'database' in query ? query.database : '');

  return (
    <form onSubmit={onSubmit} noValidate>
      <DialogHeader>
        <DialogTitle>{editing ? 'Edit saved query' : 'Save query'}</DialogTitle>
        <DialogDescription className="flex items-center gap-1.5">
          {mode === 'visual' ? (
            <Badge tone="accent">
              <Blocks className="size-2.5" /> Visual — reopens in the builder
            </Badge>
          ) : (
            <Badge>
              <SquareTerminal className="size-2.5" /> SQL
            </Badge>
          )}
          <span className="font-mono">{database}</span>
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <Field label="Name" htmlFor="saved-query-name">
          <Input
            id="saved-query-name"
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Description" htmlFor="saved-query-description" optional>
          <Textarea
            id="saved-query-description"
            rows={2}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field label="Folder" htmlFor="saved-query-folder">
          <Select
            id="saved-query-folder"
            value={folderId}
            onChange={(e) => setFolderId(e.target.value)}
          >
            <option value="">No folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
            <option value={NEW_FOLDER}>New folder…</option>
          </Select>
        </Field>
        {folderId === NEW_FOLDER && (
          <Field label="New folder name" htmlFor="saved-query-new-folder">
            <Input
              id="saved-query-new-folder"
              value={newFolder}
              maxLength={120}
              onChange={(e) => setNewFolder(e.target.value)}
            />
          </Field>
        )}
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone} disabled={pending !== null}>
          Cancel
        </Button>
        {canUpdate && (
          <Button
            type="button"
            loading={pending === 'update'}
            disabled={pending !== null}
            onClick={() => void submit('update')}
          >
            Update “{opened.name}”
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          loading={pending === 'new'}
          disabled={pending !== null}
        >
          {editing ? 'Save' : canUpdate ? 'Save as new' : 'Save query'}
        </Button>
      </DialogFooter>
    </form>
  );
}
