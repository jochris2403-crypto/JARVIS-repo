import type { GitConflictVersions } from '@jarvis/shared';
import { Check, CodeXml, FileWarning, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { fetchConflict, resolveConflict } from '@/api/git';
import { edithViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useEdithStore } from './edith-store';
import { useGitQuery } from './use-git-query';

/**
 * Resolves one conflicted file: take our side or theirs wholesale, or edit the
 * merged result (it starts as the working file, conflict markers and all).
 */
export function ConflictResolver({ path, code }: { path: string; code: string | null }) {
  const versions = useGitQuery<GitConflictVersions>((t) => fetchConflict(t, path), [path]);

  if (versions.loading && !versions.data) {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Reading both sides…
      </div>
    );
  }
  if (versions.error) return <p className="p-4 text-xs text-danger">{versions.error}</p>;
  const v = versions.data;
  if (!v) return null;
  // Keyed on the working file, so an outside edit starts a fresh draft.
  return <Resolver key={v.working ?? ''} v={v} path={path} code={code} />;
}

function Resolver({
  v,
  path,
  code,
}: {
  v: GitConflictVersions;
  path: string;
  code: string | null;
}) {
  const run = useEdithStore((s) => s.run);
  const [draft, setDraft] = useState<string | null>(v.working);
  const navigate = useNavigate();
  const openInEditor = () => {
    // Land on the first conflict.
    const first = (v.working ?? '').split(/\r?\n/).findIndex((l) => l.startsWith('<<<<<<<'));
    const params = new URLSearchParams({ file: path });
    if (first >= 0) params.set('line', String(first + 1));
    void navigate(`${edithViewPath('conflicts')}?${params}`);
  };

  const markers = (draft ?? '').match(/^(<<<<<<<|=======|>>>>>>>)/gm)?.length ?? 0;
  const resolve = (strategy: 'ours' | 'theirs' | 'content' | 'mark-resolved' | 'delete') =>
    void run(
      (t) =>
        resolveConflict(t, {
          path,
          strategy,
          content: strategy === 'content' ? (draft ?? '') : undefined,
        }),
      {
        success: `Resolved ${path}`,
      },
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => resolve('ours')}
          disabled={v.ours === null && code !== 'UD'}
        >
          Take ours (current branch)
        </Button>
        <Button
          size="sm"
          onClick={() => resolve('theirs')}
          disabled={v.theirs === null && code !== 'DU'}
        >
          Take theirs (incoming)
        </Button>
        {(v.ours === null || v.theirs === null) && (
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            onClick={() => resolve('delete')}
          >
            <Trash2 /> Delete the file
          </Button>
        )}
        {!v.binary && v.working !== null && (
          <Button
            size="sm"
            variant="outline"
            onClick={openInEditor}
            title="Jump between conflicts, accept a side or edit freely"
          >
            <CodeXml /> Open in the conflict editor
          </Button>
        )}
        <span className="ml-auto text-2xs text-fg-subtle">
          {v.binary
            ? 'Binary file'
            : markers
              ? `${Math.floor(markers / 3)} conflict block(s) left`
              : 'No conflict markers left'}
        </span>
      </div>
      {v.binary ? (
        <div className="flex items-center gap-2 rounded-md border border-border p-4 text-xs text-fg-muted">
          <FileWarning className="size-4" /> Binary files can only be resolved by taking one side.
        </div>
      ) : (
        <Tabs defaultValue="result" className="flex min-h-0 flex-1 flex-col">
          <TabsList>
            <TabsTrigger value="result">Result (editable)</TabsTrigger>
            <TabsTrigger value="ours">Ours</TabsTrigger>
            <TabsTrigger value="theirs">Theirs</TabsTrigger>
            <TabsTrigger value="base">Common ancestor</TabsTrigger>
          </TabsList>
          <TabsContent value="result" className="flex min-h-0 flex-1 flex-col gap-2">
            <Textarea
              aria-label="Merged result"
              value={draft ?? ''}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              className="min-h-64 flex-1 resize-none font-mono text-2xs leading-relaxed"
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDraft(v.working)}>
                Reset
              </Button>
              <Button size="sm" variant="primary" onClick={() => resolve('content')}>
                <Check /> Save result and mark resolved
              </Button>
            </div>
          </TabsContent>
          {(['ours', 'theirs', 'base'] as const).map((side) => (
            <TabsContent key={side} value={side} className="min-h-0 flex-1 overflow-auto">
              <pre className="rounded-md border border-border bg-bg p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-fg">
                {v[side] ?? '(no file on this side)'}
              </pre>
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
