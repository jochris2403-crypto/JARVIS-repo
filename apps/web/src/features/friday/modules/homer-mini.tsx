import type { RedisKeyDetail, RedisKeySummary, RedisValue } from '@jarvis/shared';
import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { fetchRedisDatabases, fetchRedisKey, runRedisCommand, scanRedisKeys } from '@/api/homer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { useHomerStore } from '../../homer/homer-store';
import {
  formatReply,
  formatTtl,
  prettyJson,
  toPattern,
  TYPE_CLASS,
  TYPE_LABEL,
} from '../../homer/model';
import { MiniFrame, MiniNote, MiniSection } from './mini-ui';

/** Keys the small list collects per search; H.O.M.E.R. pages through them all. */
const SCAN_KEYS = 200;
/** Entries of a list, hash, set… the preview shows. */
const VALUE_ITEMS = 50;

/**
 * H.O.M.E.R. in F.R.I.D.A.Y.: the active connection and database (the same ones
 * H.O.M.E.R. shows), a key search, a value preview and a one-line console. Editing,
 * new keys, expiry and deleting stay in H.O.M.E.R.
 */
export default function HomerMini() {
  const connections = useHomerStore((s) => s.connections);
  const loaded = useHomerStore((s) => s.loaded);
  const activeId = useHomerStore((s) => s.activeId);
  const db = useHomerStore((s) => (s.activeId ? (s.dbById[s.activeId] ?? 0) : 0));
  const version = useHomerStore((s) => s.version);
  const [dbCount, setDbCount] = useState<{ count: number; keys: Record<number, number> } | null>(
    null,
  );
  const [search, setSearch] = useState('');
  const [pattern, setPattern] = useState('*');
  const [keys, setKeys] = useState<{ list: RedisKeySummary[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!useHomerStore.getState().loaded) void useHomerStore.getState().load();
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let live = true;
    fetchRedisDatabases(activeId)
      .then((d) => {
        if (live)
          setDbCount({
            count: d.count,
            keys: Object.fromEntries(d.databases.map((x) => [x.index, x.keys])),
          });
      })
      .catch(() => live && setDbCount(null));
    return () => {
      live = false;
    };
  }, [activeId]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    scanRedisKeys(activeId, { db, pattern, count: SCAN_KEYS }, controller.signal).then(
      (r) => {
        setKeys({ list: r.keys, total: r.total });
        setError(null);
      },
      (e: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      },
    );
    return () => controller.abort();
  }, [activeId, db, pattern, version, nonce]);

  const connection = connections.find((c) => c.id === activeId);
  const bar = (
    <>
      <Select
        value={activeId ?? ''}
        onChange={(e) => {
          setKeys(null);
          setSelected(null);
          const store = useHomerStore.getState();
          const id = e.target.value || null;
          store.select(id);
          // A connection opens on its default database the first time.
          const chosen = store.connections.find((c) => c.id === id);
          if (chosen && store.dbById[chosen.id] === undefined) store.setDb(chosen.db);
        }}
        aria-label="Redis connection"
        className="w-40 min-w-0 text-2xs [&>button]:h-6"
      >
        <option value="" disabled>
          {connections.length ? 'Pick a connection' : 'No connections yet'}
        </option>
        {connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.readOnly ? ' (read-only)' : ''}
          </option>
        ))}
      </Select>
      {activeId && (
        <Select
          value={String(db)}
          onChange={(e) => {
            setSelected(null);
            useHomerStore.getState().setDb(Number(e.target.value));
          }}
          aria-label="Redis database"
          className="w-24 text-2xs [&>button]:h-6"
        >
          {Array.from({ length: Math.max(1, dbCount?.count ?? 16) }, (_, i) => (
            <option key={i} value={String(i)}>
              db{i}
              {dbCount?.keys[i] ? ` (${dbCount.keys[i]})` : ''}
            </option>
          ))}
        </Select>
      )}
    </>
  );

  if (!activeId) {
    return (
      <MiniFrame bar={bar}>
        <MiniNote>
          {!loaded
            ? 'Loading…'
            : connections.length
              ? 'Pick a connection to browse its keys.'
              : 'Add a Redis connection in H.O.M.E.R. first.'}
        </MiniNote>
      </MiniFrame>
    );
  }

  return (
    <MiniFrame bar={bar}>
      <form
        className="flex items-center gap-1 px-2 py-1"
        onSubmit={(e) => {
          e.preventDefault();
          setPattern(toPattern(search));
          setNonce((n) => n + 1);
        }}
      >
        <Input
          aria-label="Search keys"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter keys (text or a glob like user:*)"
          spellCheck={false}
          className="h-6 min-w-0 flex-1 font-mono text-2xs"
        />
        <Tooltip content="Search">
          <Button size="icon-xs" variant="ghost" type="submit" aria-label="Search">
            <Search />
          </Button>
        </Tooltip>
        <Tooltip content="Reload">
          <Button
            size="icon-xs"
            variant="ghost"
            type="button"
            aria-label="Reload keys"
            onClick={() => setNonce((n) => n + 1)}
          >
            <RefreshCw />
          </Button>
        </Tooltip>
      </form>
      <MiniSection
        title="Keys"
        count={keys ? keys.list.length : undefined}
        actions={
          keys && keys.total > keys.list.length ? (
            <span className="text-2xs text-fg-subtle">of {keys.total}</span>
          ) : undefined
        }
      >
        {error ? (
          <MiniNote tone="danger">{error}</MiniNote>
        ) : !keys ? (
          <MiniNote>Loading…</MiniNote>
        ) : keys.list.length === 0 ? (
          <MiniNote>No keys match.</MiniNote>
        ) : (
          <ul aria-label="Keys" className="max-h-56 overflow-auto pb-1">
            {keys.list.map((k) => (
              <li key={k.key}>
                <button
                  type="button"
                  aria-current={selected === k.key || undefined}
                  onClick={() => setSelected(k.key)}
                  className="flex h-6 w-full items-center gap-1.5 px-3 text-left hover:bg-surface-hover aria-[current]:bg-surface-hover"
                >
                  <span className={cn('w-10 shrink-0 text-2xs font-medium', TYPE_CLASS[k.type])}>
                    {TYPE_LABEL[k.type] ?? k.type}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs">{k.key}</span>
                  {k.ttl >= 0 && (
                    <span className="shrink-0 text-2xs text-fg-subtle">{formatTtl(k.ttl)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </MiniSection>
      {selected && <KeyPreview id={activeId} db={db} keyName={selected} version={version} />}
      <Console id={activeId} db={db} readOnly={connection?.readOnly ?? false} />
    </MiniFrame>
  );
}

function KeyPreview({
  id,
  db,
  keyName,
  version,
}: {
  id: string;
  db: number;
  keyName: string;
  version: number;
}) {
  const [detail, setDetail] = useState<{
    key: string;
    data: RedisKeyDetail | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchRedisKey(id, { db, key: keyName, limit: VALUE_ITEMS }, controller.signal).then(
      (data) => setDetail({ key: keyName, data, error: null }),
      (e: unknown) => {
        if (!controller.signal.aborted)
          setDetail({ key: keyName, data: null, error: errorMessage(e) });
      },
    );
    return () => controller.abort();
  }, [id, db, keyName, version]);
  const current = detail?.key === keyName ? detail : null;
  return (
    <MiniSection title="Value">
      {!current ? (
        <MiniNote>Loading…</MiniNote>
      ) : current.error || !current.data ? (
        <MiniNote tone="danger">{current.error ?? 'The key is gone.'}</MiniNote>
      ) : (
        <div className="flex flex-col gap-1 px-2 pb-2">
          <p className="truncate font-mono text-2xs text-fg" title={keyName}>
            {keyName}
          </p>
          <p className="text-2xs text-fg-muted">
            {TYPE_LABEL[current.data.type] ?? current.data.type} · {current.data.length}{' '}
            {current.data.type === 'string' ? 'bytes' : 'entries'} · {formatTtl(current.data.ttl)}
          </p>
          <pre
            aria-label="Key value"
            className="max-h-60 overflow-auto rounded border border-border bg-bg p-1.5 font-mono text-[11px] leading-4 break-all whitespace-pre-wrap"
          >
            {valueText(current.data.value)}
            {current.data.length > VALUE_ITEMS && current.data.type !== 'string'
              ? `\n… ${current.data.length - VALUE_ITEMS} more in H.O.M.E.R.`
              : ''}
          </pre>
        </div>
      )}
    </MiniSection>
  );
}

function valueText(v: RedisValue): string {
  switch (v.type) {
    case 'string':
      return v.binary ? '(binary value: open it in H.O.M.E.R.)' : (prettyJson(v.value) ?? v.value);
    case 'list':
      return v.items.map((x, i) => `${i}) ${x}`).join('\n');
    case 'set':
      return v.members.join('\n');
    case 'zset':
      return v.members.map((m) => `${m.score}  ${m.member}`).join('\n');
    case 'hash':
      return v.fields.map((f) => `${f.field}: ${f.value}`).join('\n');
    case 'stream':
      return v.entries.map((e) => `${e.id}  ${JSON.stringify(e.fields)}`).join('\n');
    case 'other':
      return v.value ?? `(${v.redisType}: open it in H.O.M.E.R.)`;
  }
}

/** One command line; dangerous commands are confirmed in H.O.M.E.R.'s own console. */
function Console({ id, db, readOnly }: { id: string; db: number; readOnly: boolean }) {
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [historyAt, setHistoryAt] = useState(-1);
  const transcript = useHomerStore(useShallow((s) => s.transcript.slice(-6)));
  const history = useHomerStore((s) => s.commandHistory);
  const run = async () => {
    const command = line.trim();
    if (!command || busy) return;
    const store = useHomerStore.getState();
    store.remember(command);
    setBusy(true);
    setHistoryAt(-1);
    try {
      const result = await runRedisCommand(id, { db, command });
      if (result.status === 'confirm') {
        store.addEntry({
          db,
          command,
          output: `${result.reason} Run it from H.O.M.E.R.'s console, where you can confirm it.`,
          tone: 'muted',
        });
      } else {
        store.addEntry({
          db,
          command,
          output: formatReply(result.reply),
          tone: result.reply.kind === 'error' ? 'error' : 'ok',
          durationMs: result.durationMs,
        });
        // Keys may have changed.
        store.bump();
      }
      setLine('');
    } catch (e) {
      store.addEntry({ db, command, output: errorMessage(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <MiniSection title="Console" defaultOpen={false}>
      <div className="flex flex-col gap-1 px-2 pb-2">
        {transcript.length > 0 && (
          <div
            aria-label="Console output"
            className="max-h-40 overflow-auto rounded border border-border bg-bg p-1.5 font-mono text-[11px] leading-4"
          >
            {transcript.map((t) => (
              <div key={t.id}>
                <div className="text-fg-muted">
                  db{t.db}&gt; {t.command}
                </div>
                <div
                  className={cn(
                    'break-all whitespace-pre-wrap',
                    t.tone === 'error'
                      ? 'text-danger'
                      : t.tone === 'muted'
                        ? 'text-fg-subtle'
                        : 'text-fg',
                  )}
                >
                  {t.output}
                </div>
              </div>
            ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <Input
            aria-label="Redis command"
            value={line}
            disabled={busy}
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const next =
                e.key === 'ArrowUp' ? Math.min(history.length - 1, historyAt + 1) : historyAt - 1;
              setHistoryAt(Math.max(-1, next));
              setLine(next < 0 ? '' : (history[history.length - 1 - next] ?? ''));
            }}
            placeholder={
              readOnly ? 'GET user:1 (read-only connection)' : 'GET user:1, HGETALL…  (↑ history)'
            }
            spellCheck={false}
            className="h-6 font-mono text-2xs"
          />
        </form>
      </div>
    </MiniSection>
  );
}
