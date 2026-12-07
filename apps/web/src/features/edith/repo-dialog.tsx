import type { GitJob } from '@jarvis/shared';
import { CircleAlert, Download, FolderOpen, FolderPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import { addRepo, cloneRepo } from '@/api/git';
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
import { SegmentedControl } from '@/components/ui/segmented-control';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useEdithStore, type RepoDialog } from './edith-store';
import { FolderBrowser } from './folder-browser';
import { lastBrowsedFolder } from './folder-memory';
import { JobOutput } from './job-output';

type Mode = RepoDialog['mode'];

/** E.D.I.T.H. works on repositories: open one, clone one, or create one with git init. */
const EDITH_MODES: { value: Mode; label: string; icon: typeof FolderOpen }[] = [
  { value: 'add', label: 'Open existing', icon: FolderOpen },
  { value: 'clone', label: 'Clone', icon: Download },
  { value: 'init', label: 'New repository', icon: FolderPlus },
];

/** F.R.I.D.A.Y. works on folders: it never runs git init (a workspace is not a repository). */
const FRIDAY_MODES: { value: Mode; label: string; icon: typeof FolderOpen }[] = [
  { value: 'add', label: 'Open folder', icon: FolderOpen },
  { value: 'clone', label: 'Clone', icon: Download },
  { value: 'create', label: 'New folder', icon: FolderPlus },
];

/** Add a repository or folder: an existing one, a clone of a URL, or a new one. */
export function RepoDialogHost() {
  const dialog = useEdithStore((s) => s.repoDialog);
  const open = useEdithStore((s) => s.openRepoDialog);
  return (
    <Dialog open={dialog !== null} onOpenChange={(next) => !next && open(null)}>
      <DialogContent className="top-[10%] max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
        {dialog && <RepoForm initial={dialog} onDone={() => open(null)} />}
      </DialogContent>
    </Dialog>
  );
}

function RepoForm({ initial, onDone }: { initial: RepoDialog; onDone: () => void }) {
  const friday = useLocation().pathname.startsWith('/friday');
  const modes = friday ? FRIDAY_MODES : EDITH_MODES;
  const info = useEdithStore((s) => s.info);
  const repoAdded = useEdithStore((s) => s.repoAdded);
  const trackJob = useEdithStore((s) => s.trackJob);
  // F.R.I.D.A.Y. has no "New repository": asked for one, it offers a new folder.
  const [mode, setMode] = useState<Mode>(
    friday && initial.mode === 'init'
      ? 'create'
      : !friday && initial.mode === 'create'
        ? 'init'
        : initial.mode,
  );
  const home = info?.homeDir ?? '';
  const [folder, setFolder] = useState('');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<GitJob | null>(null);
  const [browsing, setBrowsing] = useState(false);

  // Suggest a destination for a clone from the URL's last segment.
  const suggested = (() => {
    const tail = url.trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
    const base = tail.replace(/\.git$/, '');
    return base && home ? `${home}/${base}` : '';
  })();

  useEffect(() => {
    // Live progress of a running clone comes from the store's job list.
    if (!job || job.status !== 'running') return;
    return useEdithStore.subscribe((s) => {
      const latest = s.jobs.find((j) => j.id === job.id);
      if (latest && latest !== job) setJob(latest);
    });
  }, [job]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'clone') {
        const started = await cloneRepo({
          url: url.trim(),
          path: (folder.trim() || suggested).trim(),
          name: name.trim() || undefined,
          branch: branch.trim() || undefined,
        });
        setJob(started);
        const finished = await trackJob(started);
        setJob(finished);
        if (finished.status === 'succeeded' && finished.repo) {
          repoAdded(finished.repo);
          onDone();
        } else if (finished.status === 'failed') setError(finished.error ?? 'The clone failed');
      } else {
        const repo = await addRepo({
          path: folder.trim(),
          name: name.trim() || undefined,
          init: mode === 'init',
          create: mode === 'create',
        });
        repoAdded(repo);
        notify(
          'success',
          mode === 'init' || mode === 'create' ? `Created ${repo.name}` : `Opened ${repo.name}`,
        );
        onDone();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const cloning = job?.status === 'running';

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <DialogHeader>
        <DialogTitle>{friday ? 'Open a folder' : 'Add a repository'}</DialogTitle>
        <DialogDescription>
          {friday ? 'Folders' : 'Repositories'} live on the machine that runs the STARK server
          {home ? (
            <>
              {' '}
              (home: <code className="font-mono text-fg-muted">{home}</code>)
            </>
          ) : null}
          . Removing one from the list later never deletes its folder.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        <SegmentedControl
          aria-label="How to add"
          value={mode}
          onChange={(m) => {
            setMode(m);
            setError(null);
          }}
          options={modes}
          className="self-start"
        />
        {mode === 'clone' && (
          <Field
            label="Repository URL"
            htmlFor="repo-url"
            hint="https, ssh (git@host:org/repo.git) or a local path"
          >
            <Input
              id="repo-url"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/org/project.git"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              disabled={cloning}
            />
          </Field>
        )}
        <Field
          label={mode === 'clone' ? 'Clone into' : 'Folder'}
          htmlFor="repo-folder"
          hint={
            mode === 'add'
              ? friday
                ? 'Any folder: a repository, a project, or a workspace of several. No git init is run.'
                : 'Any folder inside the repository; its top level is added.'
              : mode === 'init'
                ? 'Created if it does not exist, then initialised with git init.'
                : mode === 'create'
                  ? 'Created if it does not exist. It stays a plain folder (no git init).'
                  : 'A new or empty folder.'
          }
        >
          <div className="flex gap-2">
            <Input
              id="repo-folder"
              autoFocus={mode !== 'clone'}
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder={
                mode === 'clone' ? suggested || `${home}/project` : `${home}/projects/my-app`
              }
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 font-mono"
              disabled={cloning}
            />
            <Button
              type="button"
              variant="secondary"
              aria-expanded={browsing}
              disabled={cloning}
              onClick={() => setBrowsing(!browsing)}
            >
              <FolderOpen /> Browse…
            </Button>
          </div>
        </Field>
        {browsing && (
          <FolderBrowser
            start={folder.trim().startsWith('/') ? folder.trim() : lastBrowsedFolder()}
            onCancel={() => setBrowsing(false)}
            onChoose={(path) => {
              // A clone or a new folder goes inside the chosen one.
              const leaf = mode === 'clone' && suggested ? suggested.split('/').pop() : undefined;
              setFolder(leaf ? `${path.replace(/\/$/, '')}/${leaf}` : path);
              setBrowsing(false);
              setError(null);
            }}
          />
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Display name" htmlFor="repo-name" optional>
            <Input
              id="repo-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={cloning}
            />
          </Field>
          {mode === 'clone' && (
            <Field label="Branch" htmlFor="repo-branch" optional>
              <Input
                id="repo-branch"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="default"
                className="font-mono"
                disabled={cloning}
              />
            </Field>
          )}
        </div>
        {job && <JobOutput job={job} />}
        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md bg-danger-muted px-3 py-2 text-xs text-danger"
          >
            <CircleAlert className="mt-px size-3.5 shrink-0" />
            <span className="whitespace-pre-wrap">{error}</span>
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        {cloning ? (
          <Button
            type="button"
            onClick={() => job && void useEdithStore.getState().cancelJob(job.id)}
          >
            Cancel clone
          </Button>
        ) : (
          <Button type="button" variant="ghost" onClick={onDone}>
            Close
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={
            busy ||
            (mode === 'clone' ? !url.trim() || !(folder.trim() || suggested) : !folder.trim())
          }
        >
          {mode === 'clone'
            ? 'Clone'
            : mode === 'init'
              ? 'Create repository'
              : mode === 'create'
                ? 'Create folder'
                : friday
                  ? 'Open folder'
                  : 'Open repository'}
        </Button>
      </DialogFooter>
    </form>
  );
}
