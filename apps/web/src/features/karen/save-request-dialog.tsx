import { useMemo, useState, type FormEvent } from 'react';
import { createKarenCollection } from '@/api/karen';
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
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useKarenStore } from './karen-store';
import { collectionPaths } from './model';

const NEW = '__new__';

/** "Save as": choose a collection (or make one) and a name. */
export function SaveRequestDialog() {
  const tabId = useKarenStore((s) => s.saveAs);
  const tab = useKarenStore((s) => s.tabs.find((t) => t.id === s.saveAs));
  const setSaveAs = useKarenStore((s) => s.setSaveAs);
  return (
    <Dialog open={tabId !== null && !!tab} onOpenChange={(o) => !o && setSaveAs(null)}>
      <DialogContent className="top-[14%] max-w-md">
        {tab && <SaveForm key={tab.id} tabId={tab.id} initialName={tab.draft.name} />}
      </DialogContent>
    </Dialog>
  );
}

function SaveForm({ tabId, initialName }: { tabId: string; initialName: string }) {
  const collections = useKarenStore((s) => s.collections?.collections ?? []);
  const saveTo = useKarenStore((s) => s.saveTo);
  const setSaveAs = useKarenStore((s) => s.setSaveAs);
  const loadCollections = useKarenStore((s) => s.loadCollections);
  const paths = useMemo(() => collectionPaths(collections), [collections]);
  const [name, setName] = useState(initialName || 'Untitled request');
  const [target, setTarget] = useState(paths[0]?.id ?? NEW);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('Give the request a name');
    if (target === NEW && !newName.trim()) return setError('Name the new collection');
    setBusy(true);
    try {
      let collectionId = target;
      if (target === NEW) {
        collectionId = (await createKarenCollection(newName.trim())).id;
        await loadCollections();
      }
      await saveTo(tabId, collectionId, name.trim());
      notify('success', `Saved ${name.trim()}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} aria-label="Save request">
      <DialogHeader>
        <DialogTitle>Save request</DialogTitle>
        <DialogDescription>
          Saved requests are encrypted by the S.T.A.R.K. server.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3.5">
        <Field label="Name" htmlFor="save-name">
          <Input
            id="save-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
          />
        </Field>
        <Field label="Collection" htmlFor="save-collection">
          <Select id="save-collection" value={target} onChange={(e) => setTarget(e.target.value)}>
            {paths.map((p) => (
              <option key={p.id} value={p.id}>
                {p.path}
              </option>
            ))}
            <option value={NEW}>New collection…</option>
          </Select>
        </Field>
        {target === NEW && (
          <Field label="New collection name" htmlFor="save-new-collection">
            <Input
              id="save-new-collection"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="My API"
              maxLength={120}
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
        <Button variant="ghost" onClick={() => setSaveAs(null)} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
