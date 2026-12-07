import type { ObjectDdlResponse } from '@jarvis/shared';
import { Check, ClipboardCopy, EyeOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchObjectDdl } from '@/api/schema-objects';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { ObjectRef } from '@/features/explorer/tree-model';
import { copyText } from '@/lib/clipboard';
import { errorMessage } from '@/lib/errors';
import { useConnectionStore } from '@/stores/connection-store';

type State =
  | { status: 'loading'; key: string }
  | { status: 'ready'; key: string; result: ObjectDdlResponse }
  | { status: 'error'; key: string; message: string };

/** The object's `SHOW CREATE …` statement, read live from MySQL. */
export function DefinitionPanel({ object }: { object: ObjectRef }) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const database = useConnectionStore((s) => s.schema?.database ?? null);
  // A schema refresh re-reads the definition too.
  const loadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [attempt, setAttempt] = useState(0);
  const key = `${connectionId}:${database}:${object.kind}:${object.name}:${loadedAt}:${attempt}`;
  const [state, setState] = useState<State>({ status: 'loading', key });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!connectionId || !database) return;
    const controller = new AbortController();
    fetchObjectDdl(connectionId, database, object.kind, object.name, controller.signal).then(
      (result) => setState({ status: 'ready', key, result }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', key, message: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [connectionId, database, object.kind, object.name, key]);

  // A result for an earlier object or attempt counts as still loading.
  const current = state.key === key ? state : { status: 'loading' as const, key };

  if (current.status === 'loading') {
    return (
      <div role="status" className="flex items-center gap-2 p-4 text-xs text-fg-muted">
        <Spinner className="size-3.5" label="Reading definition" /> Reading definition…
      </div>
    );
  }
  if (current.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 p-4">
        <p role="alert" className="text-xs text-danger">
          Could not read the definition. {current.message}
        </p>
        <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
          <RefreshCw /> Try again
        </Button>
      </div>
    );
  }
  const { ddl } = current.result;
  if (ddl === null) {
    return (
      <div className="flex items-start gap-2.5 p-4 text-xs text-fg-muted">
        <EyeOff className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
        <p>
          MySQL does not show this definition to the account S.T.A.R.K. is connected as. Viewing
          another account's routines and triggers needs the{' '}
          <span className="font-mono text-fg">SHOW_ROUTINE</span> or{' '}
          <span className="font-mono text-fg">TRIGGER</span> privilege (views need{' '}
          <span className="font-mono text-fg">SHOW VIEW</span>).
        </p>
      </div>
    );
  }

  return (
    <div className="relative">
      <Button
        size="xs"
        className="absolute top-2 right-3"
        onClick={() =>
          void copyText(ddl).then((ok) => {
            setCopied(ok);
            if (ok) setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? <Check /> : <ClipboardCopy />} {copied ? 'Copied' : 'Copy'}
      </Button>
      <pre
        aria-label={`Definition of ${object.name}`}
        className="overflow-x-auto p-4 pr-24 font-mono text-xs leading-relaxed whitespace-pre text-fg"
      >
        {ddl}
      </pre>
    </div>
  );
}
