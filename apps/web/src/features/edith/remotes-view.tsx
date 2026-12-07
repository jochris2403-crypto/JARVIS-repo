import type { GitRemote } from '@jarvis/shared';
import { ArrowDown, ArrowUp, Cloud, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  addRemote,
  fetchRemotes,
  removeRemote,
  startFetch,
  startPull,
  startPush,
  updateRemote,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useActiveStatus, useEdithStore } from './edith-store';
import { JobOutput } from './job-output';
import { PromptDialog } from './prompt-dialog';
import { ItemRow, Section } from './section';
import { useGitQuery } from './use-git-query';
import { ActorName } from '@/components/names';

/** Remotes, and the network commands: fetch, pull, push. */
export function RemotesView() {
  const status = useActiveStatus();
  const mutate = useEdithStore((s) => s.mutate);
  const startJob = useEdithStore((s) => s.startJob);
  const allJobs = useEdithStore((s) => s.jobs);
  const repoId = useEdithStore((s) => s.activeRepoId);
  const remotes = useGitQuery<GitRemote[]>((t) => fetchRemotes(t));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<GitRemote | null>(null);
  const [removing, setRemoving] = useState<GitRemote | null>(null);
  const jobs = allJobs.filter((j) => j.repoId === repoId);
  const list = remotes.data ?? [];

  return (
    <div className="h-full overflow-auto p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <div className="grid grid-cols-3 gap-3">
          <SyncCard
            icon={RefreshCw}
            title="Fetch"
            text="Download new commits and branches from every remote. Nothing local changes."
            action={() => void startJob((t) => startFetch(t, { prune: true }))}
            disabled={!list.length}
          />
          <SyncCard
            icon={ArrowDown}
            title={`Pull${status?.behind ? ` ${status.behind}` : ''}`}
            text={
              status?.upstream
                ? `Bring ${status.upstream} into ${status.branch} (fast-forward only).`
                : 'This branch has no upstream yet.'
            }
            action={() => void startJob((t) => startPull(t, { mode: 'ff-only' }))}
            disabled={!status?.upstream}
          />
          <SyncCard
            icon={ArrowUp}
            title={
              status?.branch && !status.upstream
                ? 'Publish'
                : `Push${status?.ahead ? ` ${status.ahead}` : ''}`
            }
            text={
              status?.branch
                ? status.upstream
                  ? `Send ${status.branch} to ${status.upstream}.`
                  : `Create ${status.branch} on the remote and track it.`
                : 'Check out a branch to push.'
            }
            action={() =>
              void startJob((t) =>
                startPush(t, { setUpstream: !!status?.branch && !status.upstream }),
              )
            }
            disabled={!list.length || !status?.branch}
          />
        </div>

        <Section
          title="Remotes"
          icon={Cloud}
          count={list.length}
          actions={
            <Button size="xs" variant="primary" onClick={() => setAdding(true)}>
              <Plus /> Add remote
            </Button>
          }
        >
          {remotes.loading && !remotes.data ? (
            <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading remotes…
            </div>
          ) : list.length === 0 ? (
            <EmptyState
              size="sm"
              icon={Cloud}
              title="No remotes"
              description="Add one (usually called origin) to push your work somewhere and pull others’."
              className="py-6"
            />
          ) : (
            <ul>
              {list.map((r) => (
                <ItemRow
                  key={r.name}
                  actions={
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void startJob((t) => startFetch(t, { remote: r.name }))}
                      >
                        <RefreshCw /> Fetch
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Edit ${r.name}`}
                        onClick={() => setEditing(r)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove ${r.name}`}
                        className="text-danger"
                        onClick={() => setRemoving(r)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  }
                >
                  <Cloud className="size-3.5 shrink-0 text-accent" />
                  <span className="font-mono font-medium text-fg">{r.name}</span>
                  <span className="min-w-0 truncate font-mono text-2xs text-fg-muted">
                    {r.fetchUrl}
                  </span>
                  {r.pushUrl !== r.fetchUrl && (
                    <span className="min-w-0 truncate font-mono text-2xs text-fg-subtle">
                      push: {r.pushUrl}
                    </span>
                  )}
                </ItemRow>
              ))}
            </ul>
          )}
        </Section>

        {jobs.length > 0 && (
          <Section title="Recent network commands" icon={RefreshCw}>
            <div className="flex flex-col gap-2 p-3">
              {jobs.map((j) => (
                <JobOutput key={j.id} job={j} />
              ))}
            </div>
          </Section>
        )}
        <p className="text-2xs text-fg-subtle">
          Pushing and pulling use the server machine’s own Git credentials (SSH keys or a credential
          helper). <ActorName id="edith" /> never asks for or stores passwords.
        </p>
      </div>

      <PromptDialog
        open={adding}
        onOpenChange={setAdding}
        title="Add a remote"
        fields={[
          { id: 'name', label: 'Name', initial: list.length ? '' : 'origin', mono: true },
          { id: 'url', label: 'URL', placeholder: 'git@github.com:org/repo.git', mono: true },
        ]}
        confirmLabel="Add remote"
        onSubmit={({ name, url }) =>
          mutate((t) => addRemote(t, { name: name!.trim(), url: url!.trim() }), `Added ${name}`)
        }
      />
      <PromptDialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={`Edit ${editing?.name ?? ''}`}
        fields={[
          { id: 'name', label: 'Name', initial: editing?.name, mono: true },
          { id: 'url', label: 'URL', initial: editing?.fetchUrl, mono: true },
        ]}
        confirmLabel="Save"
        onSubmit={({ name, url }) => {
          if (editing)
            return mutate(
              (t) =>
                updateRemote(t, {
                  name: editing.name,
                  newName: name!.trim() !== editing.name ? name!.trim() : undefined,
                  url: url!.trim() !== editing.fetchUrl ? url!.trim() : undefined,
                }),
              'Remote updated',
            );
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        destructive
        title={`Remove remote ${removing?.name ?? ''}?`}
        description="Its remote-tracking branches are removed from this repository. Nothing on the remote server changes."
        confirmLabel="Remove remote"
        onConfirm={() => {
          if (removing)
            return mutate((t) => removeRemote(t, removing.name), `Removed ${removing.name}`);
        }}
      />
    </div>
  );
}

function SyncCard({
  icon: Icon,
  title,
  text,
  action,
  disabled,
}: {
  icon: typeof Cloud;
  title: string;
  text: string;
  action: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={action}
      disabled={disabled}
      className="flex flex-col items-start gap-1.5 rounded-lg border border-border bg-surface p-3 text-left transition-colors hover:border-accent/60 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex items-center gap-2 text-sm font-semibold text-fg">
        <Icon className="size-4 text-accent" /> {title}
      </span>
      <span className="text-2xs text-fg-muted">{text}</span>
    </button>
  );
}
