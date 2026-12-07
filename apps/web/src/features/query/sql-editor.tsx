import {
  classifySql,
  getEngine,
  maskSql,
  SQL_MAX_ROWS,
  type DatabaseEngine,
  type SqlResult,
} from '@jarvis/shared';
import {
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Lock,
  Play,
  Rows3,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { cn, formatCount, modKeyLabel } from '@/lib/utils';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { useConnectionStore } from '@/stores/connection-store';
import { useSqlStore } from '@/stores/sql-store';
import { ResultTable } from './results-panel';

/** The statement the Run button acts on: the selection if there is one, else everything. */
const PLACEHOLDERS: Record<DatabaseEngine, string> = {
  mysql:
    "SELECT * FROM customers WHERE country = 'IN' LIMIT 50;\n\nUPDATE, INSERT, DELETE and DDL work too — you confirm them before they run.\nSelect part of the text to run only that statement.",
  postgres:
    "SELECT * FROM customers WHERE country = 'IN' LIMIT 50;\n\nUnqualified names resolve in the schema chosen in the sidebar, then public.\nWrites and DDL work too — you confirm them before they run. Select part of the text to run only that statement.",
  cassandra:
    "SELECT * FROM readings WHERE sensor = 'a1' AND day = '2026-12-04' LIMIT 50;\n\nTables resolve in the keyspace chosen in the sidebar. INSERT, UPDATE, DELETE, BATCH and DDL\nwork too — you confirm them before they run. Select part of the text to run only that statement.",
  clickhouse:
    'SELECT event_type, count() AS events FROM events WHERE event_date >= today() - 7 GROUP BY event_type ORDER BY events DESC LIMIT 50;\n\nTables resolve in the database chosen in the top bar. INSERT, ALTER, CREATE and other\nstatements work too — you confirm them before they run. Select part of the text to run only that statement.',
  elasticsearch:
    'FROM logs-* | WHERE status >= 500 | STATS errors = COUNT(*) BY host | SORT errors DESC | LIMIT 50\n\nES|QL, or a console request like Kibana Dev Tools:\nGET /my-index/_search\n{ "query": { "match": { "message": "timeout" } } }\nWrites (PUT, POST _doc, DELETE) ask for confirmation first.',
};

const CANCELLED: Record<DatabaseEngine, string> = {
  mysql: 'MySQL stopped it before it finished. On InnoDB tables a cancelled write is rolled back.',
  postgres: 'PostgreSQL stopped it before it finished; its transaction was rolled back.',
  cassandra:
    'S.T.A.R.K. stopped waiting for it. Cassandra cannot stop a statement already sent, so a write may still be applied.',
  clickhouse:
    'ClickHouse was asked to kill it (KILL QUERY). A write that had already started may have inserted part of its data.',
  elasticsearch:
    'S.T.A.R.K. stopped waiting for it. A write Elasticsearch had already received may still be applied.',
};

function statementToRun(textarea: HTMLTextAreaElement | null, text: string): string {
  if (!textarea) return text;
  const { selectionStart, selectionEnd } = textarea;
  return selectionEnd > selectionStart ? text.slice(selectionStart, selectionEnd) : text;
}

/**
 * Typed SQL: one statement at a time, any kind. Reads run at once; INSERT, UPDATE,
 * DELETE, DDL and everything else is confirmed first and reports what it changed.
 */
export function SqlEditor({ database }: { database: string }) {
  const engine = useActiveEngine();
  const language = getEngine(engine).language;
  const activeId = useConnectionStore((s) => s.activeId);
  const readOnly = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === s.activeId)?.readOnly ?? false,
  );
  const text = useSqlStore((s) => s.text);
  const setText = useSqlStore((s) => s.setText);
  const run = useSqlStore((s) => s.run);
  const execute = useSqlStore((s) => s.execute);
  const cancel = useSqlStore((s) => s.cancel);
  const ensureContext = useSqlStore((s) => s.ensureContext);
  const editor = useRef<HTMLTextAreaElement>(null);
  // Selection range, kept in state so rendering never reads the textarea.
  const [selection, setSelection] = useState<[number, number]>([0, 0]);

  useEffect(() => {
    ensureContext(`${activeId}:${database}`);
  }, [activeId, database, ensureContext]);

  // Focus the editor when SQL mode opens, with the caret at the end.
  useEffect(() => {
    const el = editor.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const running = run.status === 'running';
  const runNow = () => void execute(statementToRun(editor.current, text));

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      runNow();
      return;
    }
    // Tab indents instead of leaving the editor; Shift+Tab still moves focus back.
    if (event.key === 'Tab' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const el = event.currentTarget;
      const { selectionStart, selectionEnd } = el;
      const next = `${text.slice(0, selectionStart)}  ${text.slice(selectionEnd)}`;
      setText(next);
      requestAnimationFrame(() => el.setSelectionRange(selectionStart + 2, selectionStart + 2));
    }
  };

  const hasSelection = selection[1] > selection[0];
  const target = hasSelection ? text.slice(selection[0], selection[1]) : text;
  const kind = classifySql(target).kind;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section
        aria-label="SQL editor"
        className="flex max-h-[45%] min-h-40 shrink-0 flex-col border-b border-border bg-surface"
      >
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3 text-xs">
          <h2 className="font-semibold">{language}</h2>
          <span className="text-2xs text-fg-subtle">
            One statement at a time · runs in <span className="font-mono">{database}</span>
          </span>
          {readOnly && (
            <Badge tone="warning" className="gap-1">
              <Lock className="size-3" /> Read-only connection: reads only
            </Badge>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {target.trim() && kind === 'write' && !readOnly && (
              <span className="text-2xs text-warning">Changes data · asks first</span>
            )}
            {running ? (
              <Button size="sm" disabled={run.cancelling} onClick={() => void cancel()}>
                <CircleSlash /> Cancel
              </Button>
            ) : (
              <Button size="sm" variant="primary" disabled={!target.trim()} onClick={runNow}>
                <Play /> {hasSelection ? 'Run selection' : 'Run'}
                <span className="ml-1 hidden gap-0.5 opacity-70 sm:inline-flex">
                  <Kbd>{modKeyLabel}</Kbd>
                  <Kbd>↵</Kbd>
                </span>
              </Button>
            )}
          </div>
        </header>
        <textarea
          ref={editor}
          aria-label={`${language} statement`}
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={PLACEHOLDERS[engine ?? 'mysql']}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onSelect={(e) =>
            setSelection([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])
          }
          className="min-h-0 flex-1 resize-none bg-surface px-3 py-2.5 font-mono text-xs leading-5 text-fg placeholder:text-fg-subtle focus-visible:outline-none"
        />
      </section>
      <SqlResults />
      <ConfirmWriteDialog database={database} />
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return <span className="font-mono tabular-nums">{((now - since) / 1000).toFixed(1)} s</span>;
}

function SqlResults() {
  const engine = useActiveEngine();
  const run = useSqlStore((s) => s.run);
  const cancel = useSqlStore((s) => s.cancel);

  if (run.status === 'success') {
    return run.result.kind === 'rows' ? (
      <RowsResult result={run.result} />
    ) : (
      <OkResult result={run.result} />
    );
  }

  return (
    <section aria-label="Results" className="flex min-h-0 flex-1 items-center justify-center">
      {run.status === 'idle' && (
        <EmptyState
          icon={SquareTerminal}
          title="Type a statement and run it"
          description={
            <>
              Results, or the number of rows changed, appear here.{' '}
              <span className="inline-flex gap-0.5 align-middle">
                <Kbd>{modKeyLabel}</Kbd>
                <Kbd>↵</Kbd>
              </span>
            </>
          }
        />
      )}
      {run.status === 'running' && (
        <div role="status" className="flex flex-col items-center gap-3 text-sm text-fg-muted">
          <div className="flex items-center gap-2.5">
            <Spinner label="Running statement" />
            {run.cancelling ? 'Cancelling…' : 'Running…'} <Elapsed since={run.startedAt} />
          </div>
          <Button size="sm" disabled={run.cancelling} onClick={() => void cancel()}>
            <CircleSlash /> Cancel
          </Button>
        </div>
      )}
      {run.status === 'cancelled' && (
        <EmptyState
          icon={CircleSlash}
          title="Statement cancelled"
          description={CANCELLED[engine ?? 'mysql']}
        />
      )}
      {run.status === 'error' && (
        <div role="alert" className="flex max-w-xl flex-col items-center gap-3 px-6 text-center">
          <div className="flex size-9 items-center justify-center rounded-lg bg-danger-muted text-danger">
            <CircleAlert className="size-4" />
          </div>
          <h3 className="text-sm font-semibold">
            {run.code === 'QUERY_TIMEOUT'
              ? 'Statement timed out'
              : run.code === 'READ_ONLY'
                ? 'Not allowed on a read-only connection'
                : 'The statement failed'}
          </h3>
          <p className="font-mono text-xs leading-relaxed text-fg-muted">{run.message}</p>
          {run.mysqlCode && <p className="font-mono text-2xs text-fg-subtle">{run.mysqlCode}</p>}
          {run.mysqlCode === 'ER_PARSE_ERROR' && maskSql(run.sql).multiple && (
            <p className="text-xs text-fg-subtle">
              It looks like several statements. Select one and run the selection.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function RowsResult({ result }: { result: Extract<SqlResult, { kind: 'rows' }> }) {
  return (
    <section aria-label="Results" className="flex min-h-0 flex-1 flex-col bg-bg">
      <header className="flex h-9 shrink-0 items-center gap-3 border-b border-border bg-surface px-3 text-xs">
        <h2 className="font-semibold">Results</h2>
        <span role="status" className="text-fg-muted">
          {result.rowCount === 0
            ? 'No rows'
            : `${formatCount(result.rowCount)} row${result.rowCount === 1 ? '' : 's'}`}
          <span className="text-fg-subtle"> · {formatCount(result.durationMs)} ms</span>
        </span>
        {result.truncated && (
          <span className="text-2xs text-warning">
            Showing the first {formatCount(SQL_MAX_ROWS)} rows only — add a LIMIT or a filter to see
            others.
          </span>
        )}
        {result.resultSets > 1 && (
          <span className="text-2xs text-fg-subtle">First of {result.resultSets} result sets</span>
        )}
      </header>
      {result.rowCount === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={Rows3}
            size="sm"
            title="No rows"
            description="The statement ran successfully and returned nothing."
          />
        </div>
      ) : (
        <ResultTable columns={result.columns} rows={result.rows} />
      )}
    </section>
  );
}

function OkResult({ result }: { result: Extract<SqlResult, { kind: 'ok' }> }) {
  // Cassandra does not report affected rows.
  const counted = useActiveEngine() !== 'cassandra';
  const rows = (n: number) => `${formatCount(n)} row${n === 1 ? '' : 's'}`;
  const verb =
    result.statement === 'INSERT' || result.statement === 'REPLACE'
      ? 'inserted'
      : result.statement === 'DELETE'
        ? 'deleted'
        : result.statement === 'UPDATE'
          ? 'matched and updated'
          : 'affected';
  return (
    <section
      aria-label="Results"
      className="flex min-h-0 flex-1 items-center justify-center bg-bg p-6"
    >
      <div role="status" className="flex max-w-xl flex-col items-center gap-3 text-center">
        <div className="flex size-9 items-center justify-center rounded-lg bg-success-muted text-success">
          <CircleCheck className="size-4" />
        </div>
        <h3 className="text-sm font-semibold">
          {result.statement} done
          <span className="font-normal text-fg-muted"> · {formatCount(result.durationMs)} ms</span>
        </h3>
        <p className="text-sm text-fg">
          {!counted
            ? 'Applied.'
            : result.statement === 'UPDATE' && result.changedRows !== null
              ? `${rows(result.affectedRows)} updated (${formatCount(result.changedRows)} actually changed)`
              : `${rows(result.affectedRows)} ${verb}`}
          {result.insertId !== null && (
            <span className="text-fg-muted">
              {' '}
              · new id <span className="font-mono">{String(result.insertId)}</span>
            </span>
          )}
        </p>
        {result.info && <p className="font-mono text-2xs text-fg-subtle">{result.info}</p>}
        {result.warningCount > 0 && (
          <p className="text-xs text-warning">
            The server reported {formatCount(result.warningCount)} warning
            {result.warningCount === 1 ? '' : 's'}.
          </p>
        )}
        {result.schemaChanged && (
          <p className="text-xs text-fg-subtle">The schema was reloaded to show the change.</p>
        )}
      </div>
    </section>
  );
}

function ConfirmWriteDialog({ database }: { database: string }) {
  const pending = useSqlStore((s) => s.pendingWrite);
  const confirm = useSqlStore((s) => s.confirmWrite);
  const dismiss = useSqlStore((s) => s.dismissWrite);
  const connectionName = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === s.activeId)?.name,
  );
  const dangerous = (pending?.warnings.length ?? 0) > 0;

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && dismiss()}>
      <DialogContent showClose={false} className="max-w-xl" role="alertdialog">
        <DialogBody className="flex flex-col gap-3 pt-5">
          <div className="flex gap-3.5">
            <div
              className={cn(
                'flex size-8 shrink-0 items-center justify-center rounded-md',
                dangerous ? 'bg-danger-muted text-danger' : 'bg-warning-muted text-warning',
              )}
            >
              <TriangleAlert className="size-4" />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <DialogTitle>Run this {pending?.statement ?? ''} statement?</DialogTitle>
              <DialogDescription className="leading-relaxed">
                It changes{' '}
                <span className="font-mono text-fg">
                  {connectionName ? `${connectionName} / ` : ''}
                  {database}
                </span>{' '}
                and is committed as soon as it succeeds. It cannot be undone from S.T.A.R.K..
              </DialogDescription>
            </div>
          </div>
          {pending && (
            <pre
              aria-label="Statement to run"
              className="max-h-48 overflow-auto rounded-md border border-border bg-surface-raised px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-fg"
            >
              {pending.sql}
            </pre>
          )}
          {pending?.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5 text-xs font-medium text-danger">
              <TriangleAlert className="mt-px size-3.5 shrink-0" /> {warning}
            </p>
          ))}
        </DialogBody>
        <DialogFooter>
          <Button autoFocus onClick={dismiss}>
            Cancel
          </Button>
          <Button variant={dangerous ? 'danger' : 'primary'} onClick={() => void confirm()}>
            Run {pending?.statement ?? 'statement'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
