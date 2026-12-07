import type { GitRefs } from '@jarvis/shared';
import { GitCompareArrows, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { fetchRefs } from '@/api/git';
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
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { isGitTarget } from '../../edith/edith-store';
import { editorStates, useFridayStore } from '../friday-store';
import { replaceBufferText } from './buffer-text';
import { fetchRevisionFile } from './friday-api';
import { useIdeStore, type CompareRequest } from './ide-store';
import { diffLines, splitLines, unifiedRows, type DiffRow } from './line-diff';

/**
 * Compare the open file with HEAD, a branch or commit, a local-history copy or the
 * clipboard (JetBrains "Compare with…"): a unified diff, and a way back to the other side.
 */
export function CompareDialog() {
  const request = useIdeStore((s) => s.compare);
  const setCompare = useIdeStore((s) => s.setCompare);
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && setCompare(null)}>
      <DialogContent className="top-[8%] max-w-4xl">
        {request && <CompareBody request={request} onClose={() => setCompare(null)} />}
      </DialogContent>
    </Dialog>
  );
}

type Other = { label: string; text: string | null; restorable: boolean };

function CompareBody({ request, onClose }: { request: CompareRequest; onClose: () => void }) {
  const buffer = useFridayStore((s) => s.buffers[request.bufferId]);
  const setCompare = useIdeStore((s) => s.setCompare);
  const [other, setOther] = useState<Other | null>(
    request.kind === 'text'
      ? { label: request.label, text: request.text, restorable: request.restorable }
      : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState('');

  useEffect(() => {
    if (request.kind !== 'revision' || !buffer) return;
    let live = true;
    fetchRevisionFile(buffer.target, buffer.path, request.rev)
      .then((file) => {
        if (!live) return;
        if (file.binary) setError(`${buffer.path} is binary in ${request.rev}`);
        setOther({ label: request.rev, text: file.content, restorable: file.content !== null });
      })
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [request, buffer]);

  if (!buffer) return null;
  const fileName = buffer.path.split('/').pop() ?? buffer.path;
  const current = editorStates.get(buffer.id)?.doc.toString() ?? '';

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <GitCompareArrows className="size-4 text-accent" />
          Compare {fileName}
          {other && (
            <span className="font-mono text-xs font-normal text-fg-muted">
              {other.label} ↔ editor
            </span>
          )}
        </DialogTitle>
        <DialogDescription>
          Red lines are only in {other?.label ?? 'the other version'}; green lines only in the
          editor.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        {request.kind === 'ask' && (
          <AskRevision
            target={buffer.target}
            value={rev}
            onChange={setRev}
            onSubmit={(r) => setCompare({ bufferId: buffer.id, kind: 'revision', rev: r })}
          />
        )}
        {error ? (
          <p className="text-xs text-danger">{error}</p>
        ) : request.kind === 'ask' ? null : !other ? (
          <p className="flex items-center gap-2 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Reading{' '}
            {request.kind === 'revision' ? request.rev : ''}…
          </p>
        ) : other.text === null ? (
          <p className="text-xs text-fg-muted">
            {buffer.path} does not exist in {other.label}: the whole file is new.
          </p>
        ) : (
          <DiffView before={other.text} after={current} />
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
        {other?.restorable && other.text !== null && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (replaceBufferText(buffer.id, other.text!)) onClose();
            }}
          >
            <RotateCcw /> Use the {other.label} version
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function AskRevision({
  target,
  value,
  onChange,
  onSubmit,
}: {
  target: Parameters<typeof fetchRefs>[0];
  value: string;
  onChange: (v: string) => void;
  onSubmit: (rev: string) => void;
}) {
  const [refs, setRefs] = useState<GitRefs | null>(null);
  useEffect(() => {
    let live = true;
    if (!isGitTarget(target)) return;
    fetchRefs(target)
      .then((r) => live && setRefs(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [target]);
  const names = useMemo(
    () => [
      'HEAD',
      'HEAD~1',
      ...(refs?.branches.map((b) => b.name) ?? []),
      ...(refs?.remoteBranches.map((b) => b.name) ?? []),
      ...(refs?.tags.map((t) => t.name) ?? []),
    ],
    [refs],
  );
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value.trim());
      }}
    >
      <Input
        autoFocus
        list="friday-compare-refs"
        aria-label="Branch, tag or commit"
        placeholder="main, v1.2, HEAD~3, a1b2c3d…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="font-mono text-xs"
      />
      <datalist id="friday-compare-refs">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <Button type="submit" size="sm" variant="primary" disabled={!value.trim()}>
        Compare
      </Button>
    </form>
  );
}

const ROW_TONE: Record<DiffRow['kind'], string> = {
  context: '',
  gap: 'text-fg-subtle',
  add: 'bg-success-muted',
  delete: 'bg-danger-muted',
};

/** A unified diff of two texts, three lines of context around each change. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => {
    const a = splitLines(before);
    const b = splitLines(after);
    return unifiedRows(a, b, diffLines(a, b), 3);
  }, [before, after]);
  if (!rows.length) {
    return <p className="text-xs text-fg-muted">No differences: the two versions are the same.</p>;
  }
  const added = rows.filter((r) => r.kind === 'add').length;
  const removed = rows.filter((r) => r.kind === 'delete').length;
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <p className="text-2xs text-fg-subtle">
        <span className="text-success">+{added}</span>{' '}
        <span className="text-danger">−{removed}</span> lines
      </p>
      <div
        role="table"
        aria-label="Differences"
        className="max-h-[60vh] overflow-auto rounded-md border border-border bg-bg font-mono text-[0.75rem] leading-5"
      >
        {rows.map((row, i) =>
          row.kind === 'gap' ? (
            <div
              key={i}
              role="row"
              className="border-y border-border bg-surface px-3 text-2xs text-fg-subtle"
            >
              ⋯ {row.text} unchanged line{row.text === '1' ? '' : 's'}
            </div>
          ) : (
            <div key={i} role="row" className={cn('flex whitespace-pre', ROW_TONE[row.kind])}>
              <span className="w-10 shrink-0 pr-2 text-right text-fg-subtle select-none">
                {row.oldLine ?? ''}
              </span>
              <span className="w-10 shrink-0 pr-2 text-right text-fg-subtle select-none">
                {row.newLine ?? ''}
              </span>
              <span
                className={cn(
                  'w-4 shrink-0 select-none',
                  row.kind === 'add' ? 'text-success' : row.kind === 'delete' ? 'text-danger' : '',
                )}
              >
                {row.kind === 'add' ? '+' : row.kind === 'delete' ? '−' : ' '}
              </span>
              <span className="pr-3">{row.text || ' '}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
