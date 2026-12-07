import type { GitBranch, GitRefs, GitRemoteBranch, GitTag } from '@jarvis/shared';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  Ellipsis,
  GitBranch as BranchIcon,
  GitBranchPlus,
  GitCompareArrows,
  GitMerge,
  GitPullRequestArrow,
  LogIn,
  Pencil,
  Search,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState } from 'react';
import {
  checkout,
  createBranch,
  createTag,
  deleteBranch,
  deleteTag,
  fetchRefs,
  fetchRemotes,
  merge,
  pushTag,
  renameBranch,
  setUpstream,
  startPush,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { formatRelativeTime } from '@/lib/utils';
import { useNavigate } from 'react-router';
import { useActiveStatus, useEdithStore } from './edith-store';
import { shortSha } from './model';
import { PromptDialog } from './prompt-dialog';
import { openRebaseOnto } from './rebase-onto-store';
import { ItemRow, Section } from './section';
import { fullDiffHref } from './full-diff-model';
import { useGitQuery } from './use-git-query';

type Pending =
  | { kind: 'create'; from?: string }
  | { kind: 'rename'; branch: GitBranch }
  | { kind: 'delete'; branch: GitBranch }
  | { kind: 'merge'; ref: string }
  | { kind: 'upstream'; branch: GitBranch }
  | { kind: 'tag' }
  | { kind: 'delete-tag'; tag: GitTag }
  | { kind: 'delete-remote'; branch: GitRemoteBranch }
  | null;

/** Local branches, remote branches and tags — and everything you can do with them. */
export function BranchesView() {
  const navigate = useNavigate();
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const startJob = useEdithStore((s) => s.startJob);
  const refs = useGitQuery<GitRefs>((t, signal) => fetchRefs(t, signal));
  const remotes = useGitQuery((t) => fetchRemotes(t));
  const [filter, setFilter] = useState('');
  const [pending, setPending] = useState<Pending>(null);
  const [mergeMode, setMergeMode] = useState<'ff' | 'no-ff' | 'ff-only' | 'squash'>('ff');
  const close = () => setPending(null);
  const current = status?.branch ?? null;

  const match = (name: string) => !filter || name.toLowerCase().includes(filter.toLowerCase());
  const data = refs.data;
  const branches = data?.branches.filter((b) => match(b.name)) ?? [];
  const remoteBranches = data?.remoteBranches.filter((b) => match(b.name)) ?? [];
  const tags = [...(data?.tags.filter((t) => match(t.name)) ?? [])].reverse();
  const firstRemote = remotes.data?.[0]?.name;

  const switchTo = (ref: string) =>
    void run((t) => checkout(t, { ref }), { success: `Switched to ${ref}` });

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        {refs.error ? (
          <span className="text-danger">{refs.error}</span>
        ) : (
          <>
            <Spinner className="size-3.5" /> Reading branches…
          </>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <div className="flex items-center gap-2">
          <div className="relative w-72">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
            <Input
              aria-label="Filter branches and tags"
              placeholder="Filter…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-7 pl-7 text-xs"
            />
          </div>
          <Button
            size="sm"
            variant="primary"
            className="ml-auto"
            onClick={() => setPending({ kind: 'create' })}
          >
            <GitBranchPlus /> New branch
          </Button>
          <Button
            size="sm"
            disabled={!current}
            title="git rebase <branch>"
            onClick={() => openRebaseOnto()}
          >
            <GitPullRequestArrow /> Rebase onto…
          </Button>
          <Button size="sm" onClick={() => setPending({ kind: 'tag' })}>
            <Tag /> New tag
          </Button>
        </div>

        <Section title="Local branches" icon={BranchIcon} count={branches.length}>
          <ul>
            {branches.map((b) => (
              <ItemRow
                key={b.name}
                highlight={b.head}
                actions={
                  <>
                    {!b.head && !b.worktreePath && (
                      <Button size="xs" variant="ghost" onClick={() => switchTo(b.name)}>
                        <LogIn /> Switch
                      </Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="icon-xs" variant="ghost" aria-label={`Actions for ${b.name}`}>
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-72">
                        {!b.head && current && (
                          <>
                            <DropdownMenuItem
                              onSelect={() => setPending({ kind: 'merge', ref: b.name })}
                            >
                              <GitMerge /> Merge {b.name} into {current}…
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => openRebaseOnto(b.name)}>
                              <GitPullRequestArrow /> Rebase {current} onto {b.name}…
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                navigate(
                                  fullDiffHref({
                                    source: 'range',
                                    from: current,
                                    to: b.name,
                                    mergeBase: true,
                                  }),
                                )
                              }
                            >
                              <GitCompareArrows /> Compare {b.name} with {current}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuItem
                          onSelect={() => setPending({ kind: 'create', from: b.name })}
                        >
                          <GitBranchPlus /> New branch from here…
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => setPending({ kind: 'rename', branch: b })}
                        >
                          <Pencil /> Rename…
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => setPending({ kind: 'upstream', branch: b })}
                        >
                          <Cloud /> {b.upstream ? 'Change upstream…' : 'Set upstream…'}
                        </DropdownMenuItem>
                        {firstRemote && (
                          <DropdownMenuItem
                            onSelect={() =>
                              void startJob((t) =>
                                startPush(t, { branch: b.name, setUpstream: !b.upstream }),
                              )
                            }
                          >
                            <Upload /> {b.upstream ? 'Push' : 'Publish'} {b.name}
                          </DropdownMenuItem>
                        )}
                        {!b.head && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-danger"
                              onSelect={() => setPending({ kind: 'delete', branch: b })}
                            >
                              <Trash2 /> Delete…
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                }
              >
                {b.head ? (
                  <Check className="size-3.5 shrink-0 text-accent" />
                ) : (
                  <BranchIcon className="size-3.5 shrink-0 text-fg-subtle" />
                )}
                <span className="font-mono font-medium text-fg">{b.name}</span>
                {b.upstream && (
                  <span className="flex items-center gap-1 font-mono text-2xs text-fg-subtle">
                    → {b.upstream}
                    {b.upstreamGone && <span className="text-danger">(gone)</span>}
                    {b.ahead > 0 && (
                      <span className="flex items-center text-success">
                        <ArrowUp className="size-3" />
                        {b.ahead}
                      </span>
                    )}
                    {b.behind > 0 && (
                      <span className="flex items-center text-warning">
                        <ArrowDown className="size-3" />
                        {b.behind}
                      </span>
                    )}
                  </span>
                )}
                {b.worktreePath && (
                  <span className="truncate text-2xs text-warning">
                    checked out in {b.worktreePath}
                  </span>
                )}
                <span className="ml-auto min-w-0 truncate text-2xs text-fg-muted">{b.subject}</span>
                <span className="w-20 shrink-0 text-right text-2xs text-fg-subtle">
                  {b.date ? formatRelativeTime(Date.parse(b.date)) : ''}
                </span>
              </ItemRow>
            ))}
          </ul>
        </Section>

        <Section title="Remote branches" icon={Cloud} count={remoteBranches.length}>
          {remoteBranches.length === 0 ? (
            <p className="px-3 py-3 text-2xs text-fg-subtle">
              No remote branches. Add a remote and fetch, or publish a branch.
            </p>
          ) : (
            <ul>
              {remoteBranches.map((b) => (
                <ItemRow
                  key={b.name}
                  actions={
                    <>
                      <Button size="xs" variant="ghost" onClick={() => switchTo(b.name)}>
                        <LogIn /> Check out
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={`Actions for ${b.name}`}
                          >
                            <Ellipsis />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-72">
                          {current && (
                            <>
                              <DropdownMenuItem
                                onSelect={() => setPending({ kind: 'merge', ref: b.name })}
                              >
                                <GitMerge /> Merge into {current}…
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => openRebaseOnto(b.name)}>
                                <GitPullRequestArrow /> Rebase {current} onto it…
                              </DropdownMenuItem>
                            </>
                          )}
                          <DropdownMenuItem
                            onSelect={() => setPending({ kind: 'create', from: b.name })}
                          >
                            <GitBranchPlus /> New local branch from here…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-danger"
                            onSelect={() => setPending({ kind: 'delete-remote', branch: b })}
                          >
                            <Trash2 /> Delete on {b.remote}…
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  }
                >
                  <Cloud className="size-3.5 shrink-0 text-fg-subtle" />
                  <span className="font-mono text-fg">{b.name}</span>
                  <span className="ml-auto min-w-0 truncate text-2xs text-fg-muted">
                    {b.subject}
                  </span>
                  <span className="w-20 shrink-0 text-right text-2xs text-fg-subtle">
                    {b.date ? formatRelativeTime(Date.parse(b.date)) : ''}
                  </span>
                </ItemRow>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Tags" icon={Tag} count={tags.length}>
          {tags.length === 0 ? (
            <p className="px-3 py-3 text-2xs text-fg-subtle">
              No tags yet. Tag a release from here or from any commit in History.
            </p>
          ) : (
            <ul>
              {tags.map((t) => (
                <ItemRow
                  key={t.name}
                  actions={
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Actions for tag ${t.name}`}
                        >
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-64">
                        <DropdownMenuItem onSelect={() => switchTo(t.name)}>
                          <LogIn /> Check out (detached)
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => setPending({ kind: 'create', from: t.name })}
                        >
                          <GitBranchPlus /> New branch from tag…
                        </DropdownMenuItem>
                        {firstRemote && (
                          <>
                            <DropdownMenuLabel>On {firstRemote}</DropdownMenuLabel>
                            <DropdownMenuItem
                              onSelect={() =>
                                void startJob((tg) => pushTag(tg, firstRemote, t.name))
                              }
                            >
                              <Upload /> Push tag
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-danger"
                              onSelect={() =>
                                void startJob((tg) => pushTag(tg, firstRemote, t.name, true))
                              }
                            >
                              <Trash2 /> Delete tag on {firstRemote}
                            </DropdownMenuItem>
                          </>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-danger"
                          onSelect={() => setPending({ kind: 'delete-tag', tag: t })}
                        >
                          <Trash2 /> Delete locally…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  }
                >
                  <Tag className="size-3.5 shrink-0 text-warning" />
                  <span className="font-mono font-medium text-fg">{t.name}</span>
                  <code className="font-mono text-2xs text-fg-subtle">{shortSha(t.hash)}</code>
                  {t.annotated && <span className="text-2xs text-fg-subtle">annotated</span>}
                  <span className="ml-auto min-w-0 truncate text-2xs text-fg-muted">
                    {t.subject}
                  </span>
                </ItemRow>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <PromptDialog
        open={pending?.kind === 'create'}
        onOpenChange={(o) => !o && close()}
        title="New branch"
        description={`Starts at ${pending?.kind === 'create' && pending.from ? pending.from : (current ?? 'HEAD')}.`}
        fields={[{ id: 'name', label: 'Branch name', placeholder: 'feature/mark-85', mono: true }]}
        confirmLabel="Create and switch"
        onSubmit={({ name }) =>
          run(
            (t) =>
              createBranch(t, {
                name: name!.trim(),
                startPoint: pending?.kind === 'create' ? pending.from : undefined,
                checkout: true,
              }),
            {
              success: `Switched to ${name}`,
            },
          )
        }
      />
      <PromptDialog
        open={pending?.kind === 'rename'}
        onOpenChange={(o) => !o && close()}
        title={`Rename ${pending?.kind === 'rename' ? pending.branch.name : ''}`}
        fields={[
          {
            id: 'name',
            label: 'New name',
            initial: pending?.kind === 'rename' ? pending.branch.name : '',
            mono: true,
          },
        ]}
        confirmLabel="Rename"
        onSubmit={({ name }) => {
          if (pending?.kind === 'rename')
            return run((t) => renameBranch(t, { from: pending.branch.name, to: name!.trim() }), {
              success: 'Branch renamed',
            });
        }}
      />
      <PromptDialog
        open={pending?.kind === 'upstream'}
        onOpenChange={(o) => !o && close()}
        title={`Upstream of ${pending?.kind === 'upstream' ? pending.branch.name : ''}`}
        description="The remote branch this one pulls from and pushes to. Leave empty to remove it."
        fields={[
          {
            id: 'upstream',
            label: 'Upstream',
            optional: true,
            mono: true,
            placeholder: firstRemote
              ? `${firstRemote}/${pending?.kind === 'upstream' ? pending.branch.name : 'main'}`
              : 'origin/main',
            initial: pending?.kind === 'upstream' ? (pending.branch.upstream ?? '') : '',
          },
        ]}
        confirmLabel="Save"
        onSubmit={({ upstream }) => {
          if (pending?.kind === 'upstream')
            return run(
              (t) =>
                setUpstream(t, { branch: pending.branch.name, upstream: upstream?.trim() || null }),
              { success: 'Upstream updated' },
            );
        }}
      />
      <PromptDialog
        open={pending?.kind === 'tag'}
        onOpenChange={(o) => !o && close()}
        title={`Tag ${current ?? 'HEAD'}`}
        fields={[
          { id: 'name', label: 'Tag name', placeholder: 'v1.0.0', mono: true },
          {
            id: 'message',
            label: 'Message',
            optional: true,
            multiline: true,
            hint: 'With a message the tag is annotated.',
          },
        ]}
        confirmLabel="Create tag"
        onSubmit={({ name, message }) =>
          run(
            (t) =>
              createTag(t, { name: name!.trim(), message: message?.trim() ? message : undefined }),
            { success: `Tagged ${name}` },
          )
        }
      />
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        onOpenChange={(o) => !o && close()}
        destructive
        title={`Delete branch ${pending?.kind === 'delete' ? pending.branch.name : ''}?`}
        description="If it has commits that are not merged anywhere, git refuses — you will be asked whether to force it."
        confirmLabel="Delete branch"
        onConfirm={async () => {
          if (pending?.kind !== 'delete') return;
          const name = pending.branch.name;
          const r = await run((t) => deleteBranch(t, { name }), { success: `Deleted ${name}` });
          if (
            !r &&
            window.confirm(
              `${name} is not fully merged. Delete it anyway? Its unmerged commits will only be reachable from the reflog.`,
            )
          ) {
            await run((t) => deleteBranch(t, { name, force: true }), {
              success: `Deleted ${name}`,
            });
          }
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'merge'}
        onOpenChange={(o) => !o && close()}
        title={`Merge ${pending?.kind === 'merge' ? pending.ref : ''} into ${current}?`}
        description={
          <span className="flex flex-col gap-2">
            <span>
              If both sides changed the same lines the merge stops so you can resolve the conflicts.
            </span>
            <span className="flex flex-wrap gap-1">
              {(
                [
                  ['ff', 'Fast-forward if possible'],
                  ['no-ff', 'Always create a merge commit'],
                  ['ff-only', 'Fast-forward only'],
                  ['squash', 'Squash into staged changes'],
                ] as const
              ).map(([mode, label]) => (
                <Button
                  key={mode}
                  type="button"
                  size="xs"
                  variant={mergeMode === mode ? 'primary' : 'outline'}
                  onClick={() => setMergeMode(mode)}
                >
                  {label}
                </Button>
              ))}
            </span>
          </span>
        }
        confirmLabel="Merge"
        onConfirm={() => {
          if (pending?.kind === 'merge')
            return run((t) => merge(t, { ref: pending.ref, mode: mergeMode }), {
              success: `Merged ${pending.ref}`,
            });
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete-tag'}
        onOpenChange={(o) => !o && close()}
        destructive
        title={`Delete tag ${pending?.kind === 'delete-tag' ? pending.tag.name : ''}?`}
        description="Only the local tag is deleted; a copy on a remote stays until you delete it there."
        confirmLabel="Delete tag"
        onConfirm={() => {
          if (pending?.kind === 'delete-tag')
            return run((t) => deleteTag(t, pending.tag.name), { success: 'Tag deleted' });
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete-remote'}
        onOpenChange={(o) => !o && close()}
        destructive
        title={`Delete ${pending?.kind === 'delete-remote' ? pending.branch.name : ''} on the remote?`}
        description="The branch is removed from the remote for everyone. Local branches are not touched."
        confirmLabel="Delete on remote"
        onConfirm={() => {
          if (pending?.kind === 'delete-remote')
            return void startJob((t) =>
              startPush(t, {
                remote: pending.branch.remote,
                branch: pending.branch.branch,
                remoteBranch: pending.branch.branch,
                deleteRemote: true,
              }),
            );
        }}
      />
    </div>
  );
}
