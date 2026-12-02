import type { GitConfigIdentity } from '@jarvis/shared';
import { Check, CircleAlert, GitCommitHorizontal, UserRound } from 'lucide-react';
import { useState } from 'react';
import { commit, fetchIdentity, saveIdentity } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { modKeyLabel } from '@/lib/utils';
import { useActiveStatus, useEdithStore } from './edith-store';
import { useGitQuery } from './use-git-query';

/** Summary + description, amend / sign-off / skip hooks, and the identity check. */
export function CommitBox({ stagedCount }: { stagedCount: number }) {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const busy = useEdithStore((s) => s.busy > 0);
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [amend, setAmend] = useState(false);
  const [signoff, setSignoff] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const identity = useGitQuery<GitConfigIdentity>((t) => fetchIdentity(t));

  const message = body.trim() ? `${summary.trim()}\n\n${body.trim()}` : summary.trim();
  const inOperation = status?.operation && status.operation !== 'bisect';
  const canCommit =
    !busy && !inOperation && (amend || (stagedCount > 0 && summary.trim().length > 0));
  const missingIdentity = identity.data && (!identity.data.name || !identity.data.email);

  const submit = async () => {
    if (!canCommit) return;
    const result = await run(
      (t) =>
        commit(t, { message: amend && !summary.trim() ? '' : message, amend, signoff, noVerify }),
      {
        success: amend ? 'Commit amended' : `Committed to ${status?.branch ?? 'HEAD'}`,
      },
    );
    if (result) {
      setSummary('');
      setBody('');
      setAmend(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border bg-surface p-2.5">
      {missingIdentity && <IdentityForm onSaved={identity.reload} />}
      <Input
        aria-label="Commit summary"
        placeholder={
          amend ? 'Summary (leave empty to keep the current message)' : 'Summary (required)'
        }
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void submit();
        }}
        maxLength={500}
        className="text-xs font-medium"
        disabled={!!inOperation}
      />
      <Textarea
        aria-label="Commit description"
        placeholder="Description"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void submit();
        }}
        rows={3}
        className="resize-none text-xs"
        disabled={!!inOperation}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-fg-muted">
        <label className="flex items-center gap-1.5">
          <Checkbox
            checked={amend}
            onChange={(e) => setAmend(e.target.checked)}
            disabled={!status?.head}
          />
          Amend last commit
        </label>
        <label className="flex items-center gap-1.5">
          <Checkbox checked={signoff} onChange={(e) => setSignoff(e.target.checked)} /> Sign off
        </label>
        <label className="flex items-center gap-1.5" title="Skips pre-commit and commit-msg hooks">
          <Checkbox checked={noVerify} onChange={(e) => setNoVerify(e.target.checked)} /> Skip hooks
        </label>
        {summary.length > 72 && <span className="text-warning">Summary over 72 characters</span>}
      </div>
      <Button
        variant="primary"
        disabled={!canCommit}
        onClick={() => void submit()}
        className="w-full"
      >
        <GitCommitHorizontal />
        {amend
          ? 'Amend commit'
          : stagedCount
            ? `Commit ${stagedCount} file${stagedCount === 1 ? '' : 's'} to ${status?.branch ?? 'HEAD'}`
            : 'Stage changes to commit'}
        <span className="ml-auto flex gap-0.5 opacity-70">
          <Kbd>{modKeyLabel}</Kbd>
          <Kbd>↵</Kbd>
        </span>
      </Button>
      {inOperation && (
        <p className="flex items-center gap-1.5 text-2xs text-warning">
          <CircleAlert className="size-3" /> A {status?.operation} is in progress — use the banner
          above to continue it.
        </p>
      )}
    </div>
  );
}

function IdentityForm({ onSaved }: { onSaved: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [global, setGlobal] = useState(true);
  const [saving, setSaving] = useState(false);
  const repoId = useEdithStore((s) => s.activeRepoId);
  const target = repoId ? { repoId } : null;
  return (
    <form
      className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning-muted p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!target || !name.trim() || !email.trim()) return;
        setSaving(true);
        saveIdentity(target, { name, email, scope: global ? 'global' : 'repository' })
          .then(() => {
            notify('success', 'Identity saved');
            onSaved();
          })
          .catch((err: unknown) =>
            notify('error', 'Could not save identity', { description: errorMessage(err) }),
          )
          .finally(() => setSaving(false));
      }}
    >
      <p className="flex items-center gap-1.5 text-2xs font-medium text-warning">
        <UserRound className="size-3" /> Git doesn’t know who you are yet — commits need a name and
        email.
      </p>
      <div className="flex gap-1.5">
        <Input
          aria-label="Your name"
          placeholder="Peter Parker"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-7 text-xs"
        />
        <Input
          aria-label="Your email"
          placeholder="peter@dailybugle.test"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="h-7 text-xs"
        />
      </div>
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
          <Checkbox checked={global} onChange={(e) => setGlobal(e.target.checked)} /> For every
          repository (global)
        </label>
        <Button size="xs" type="submit" loading={saving} disabled={!name.trim() || !email.trim()}>
          <Check /> Save
        </Button>
      </div>
    </form>
  );
}
