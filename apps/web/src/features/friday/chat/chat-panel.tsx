import type { ChatChange, ChatEvent, ChatHunk } from '@jarvis/shared';
import {
  ArrowUp,
  CircleSlash,
  Check,
  ChevronRight,
  FileText,
  Paperclip,
  Plus,
  Pencil,
  Search,
  Square,
  TerminalSquare,
  TextSelect,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RepoTarget } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import type { PendingAttachment } from './chat-store';
import { ChatAccount } from './chat-account';
import { attach, holdChatSocket, resolveChange, sendMessage, stopTurn } from './chat-client';
import { addFileToChat, activeBuffer } from './chat-context';
import { agentReady, useChatStatus } from './chat-status';
import { chatItems, modelFor, useChatStore, type ChatItem } from './chat-store';
import { describeTool } from './chat-format';
import { Markdown } from './markdown';

const NO_EVENTS: ChatEvent[] = [];

/** Saves the attached files that have unsaved edits; returns the paths now saved. */
async function saveAttached(attachments: PendingAttachment[]): Promise<Set<string>> {
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  const paths = new Set(attachments.map((a) => a.path));
  const fs = useFridayStore.getState();
  const dirty = Object.values(fs.buffers).filter(
    (b) => b.key === key && b.dirty && paths.has(b.path),
  );
  const saved = new Set<string>();
  for (const b of dirty) if (await fs.save(b.id)) saved.add(b.path);
  if (saved.size) {
    notify('info', `Saved ${[...saved].join(', ')} before sending, so the agent sees your edits`);
  }
  return saved;
}

/** The conversation open for the current repository, created on first use. */
function useConversation(): { id: string | null; target: RepoTarget | null } {
  // Primitives only: a new object from the selector would re-render forever.
  const repoId = useEdithStore((s) => s.fridayRepoId);
  const worktree = useEdithStore((s) =>
    s.fridayRepoId ? (s.worktreeByRepo[s.fridayRepoId] ?? null) : null,
  );
  const target = useMemo(() => (repoId ? { repoId, worktree } : null), [repoId, worktree]);
  const key = keyOf(target);
  const id = useChatStore((s) => (key ? s.conversationByTarget[key] : undefined));
  const setConversation = useChatStore((s) => s.setConversation);
  useEffect(() => {
    if (key && !id) setConversation(key, crypto.randomUUID());
  }, [key, id, setConversation]);
  return { id: id ?? null, target };
}

/** The label of the chosen agent, e.g. "Claude Code". */
function useAgentLabel(): string {
  const status = useChatStatus();
  const agent = useChatStore((s) => s.agent);
  return status?.agents.find((a) => a.id === agent)?.label ?? 'the agent';
}

/**
 * F.R.I.D.A.Y.'s chat: messages go to a coding agent CLI (Claude Code or GitHub Copilot
 * CLI) on this machine, signed in with the user's own account, working in this folder.
 */
export default function ChatPanel() {
  const status = useChatStatus();
  const agent = useChatStore((s) => s.agent);
  useEffect(() => holdChatSocket(), []);
  const chosen = status?.agents.find((a) => a.id === agent);
  if (!status?.available || !agentReady(chosen)) {
    return (
      <div className="h-full overflow-y-auto p-3">
        <div className="mx-auto flex max-w-md flex-col gap-3 pt-4">
          <div>
            <p className="text-sm font-semibold text-fg">Set up a coding agent</p>
            <p className="text-xs text-fg-muted">
              The chat works through a coding agent CLI installed on this machine. Install one and
              sign in with your own account: no API key is needed.
            </p>
          </div>
          <ChatAccount />
        </div>
      </div>
    );
  }
  return <Conversation />;
}

function Conversation() {
  const { id, target } = useConversation();
  const thread = useChatStore((s) => (id ? s.threads[id] : undefined));
  const online = useChatStore((s) => s.connected);
  const changes = useChatStore((s) => (id ? s.changes[id] : undefined));
  const label = useAgentLabel();
  const events = thread?.events ?? NO_EVENTS;
  const busy = thread?.busy ?? false;
  const items = useMemo(() => chatItems(events), [events]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    if (id) attach(id);
  }, [id]);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const send = async (text: string) => {
    if (!id || !target) return;
    stick.current = true;
    const s = useChatStore.getState();
    const pending = s.attachments;
    s.clearAttachments();
    // The agent edits the files on disk: attached files with unsaved edits are saved
    // first, so it works on what the editor shows and its changes land in the editor.
    const saved = await saveAttached(pending);
    const attachments = pending.map(({ label: _l, key: _k, ...a }) =>
      a.kind === 'file' && saved.has(a.path) ? { kind: 'file' as const, path: a.path } : a,
    );
    sendMessage(
      id,
      { repoId: target.repoId, worktree: target.worktree ?? null },
      {
        agent: s.agent,
        model: modelFor(s.agent, s.modelByAgent),
        text,
        attachments,
        allowCommands: s.allowCommands,
      },
    );
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
        aria-live="polite"
      >
        {items.length === 0 ? (
          <Welcome label={label} onPick={(t) => void send(t)} />
        ) : (
          <div className="flex flex-col gap-2.5 text-[0.8125rem] leading-relaxed text-fg">
            {items.map((item) => (
              <Item key={item.key} item={item} />
            ))}
            {busy && (
              <p className="flex items-center gap-2 text-xs text-fg-subtle">
                <Spinner className="size-3" /> {label} is working…
              </p>
            )}
          </div>
        )}
      </div>
      {id && changes && changes.length > 0 && (
        <ChangesCard conversation={id} files={changes} busy={busy} />
      )}
      {!online && (
        <p className="border-t border-border bg-warning/10 px-3 py-1 text-2xs text-warning">
          Reconnecting to the server…
        </p>
      )}
      <Composer
        label={label}
        busy={busy}
        onSend={(t) => void send(t)}
        onStop={() => id && stopTurn(id)}
      />
    </div>
  );
}

const STARTERS = [
  'Explain how this project is organised',
  'Find likely bugs in the attached file',
  'Write tests for the attached code',
];

function Welcome({ label, onPick }: { label: string; onPick: (text: string) => void }) {
  return (
    <div className="flex flex-col gap-2 pt-6 text-xs text-fg-muted">
      <p className="text-sm font-semibold text-fg">What should we work on?</p>
      <p>
        {label} works in this folder. Add a file or a selection as context; every change it makes
        shows in the editor, for you to keep or undo one by one.
      </p>
      <div className="flex flex-col gap-1 pt-1">
        {STARTERS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-md border border-border px-2.5 py-1.5 text-left hover:border-accent/50 hover:bg-surface-hover hover:text-fg"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The file of the active tab, when it can go to the chat. */
function useActiveFile(): string | null {
  const repoId = useEdithStore((s) => s.fridayRepoId);
  const worktree = useEdithStore((s) =>
    s.fridayRepoId ? (s.worktreeByRepo[s.fridayRepoId] ?? null) : null,
  );
  const key = keyOf(repoId ? { repoId, worktree } : null);
  return useFridayStore((s) => {
    const id = key ? s.active[key] : null;
    const b = id ? s.buffers[id] : null;
    return b && !b.binary && b.key === key ? b.path : null;
  });
}

function AttachmentChip({ a }: { a: PendingAttachment }) {
  const detach = useChatStore((s) => s.detach);
  const Icon = a.kind === 'file' ? FileText : TextSelect;
  return (
    <li
      className="flex max-w-full min-w-0 items-center gap-1 rounded-sm border border-border bg-surface px-1.5 py-0.5 text-2xs text-fg-muted"
      title={a.kind === 'selection' ? a.text.slice(0, 400) : a.path}
    >
      <Icon className="size-3 shrink-0" />
      <span className="min-w-0 truncate font-mono">{a.label}</span>
      <button
        type="button"
        aria-label={`Remove ${a.label}`}
        onClick={() => detach(a.key)}
        className="shrink-0 rounded-sm hover:text-fg"
      >
        <X className="size-3" />
      </button>
    </li>
  );
}

function Composer({
  label,
  busy,
  onSend,
  onStop,
}: {
  label: string;
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState('');
  const attachments = useChatStore((s) => s.attachments);
  const activeFile = useActiveFile();
  const fileAttached = attachments.some((a) => a.kind === 'file' && a.path === activeFile);
  const ref = useRef<HTMLTextAreaElement>(null);
  const submit = () => {
    if (!text.trim()) return;
    onSend(text.trim());
    setText('');
  };
  return (
    <form
      className="border-t border-border bg-surface p-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-col gap-1 rounded-md border border-border-strong bg-surface-raised p-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-ring">
        <div className="flex flex-wrap items-center gap-1">
          {activeFile && !fileAttached && (
            <button
              type="button"
              aria-label="Add the current file"
              title={`Add ${activeFile} to the chat`}
              onClick={() => {
                addFileToChat(activeBuffer());
                ref.current?.focus();
              }}
              className="flex max-w-56 min-w-0 items-center gap-1 rounded-sm border border-dashed border-border px-1.5 py-0.5 text-2xs text-fg-subtle hover:border-accent/50 hover:text-fg"
            >
              <Plus className="size-3 shrink-0" />
              <span className="min-w-0 truncate font-mono">{activeFile.split('/').pop()}</span>
            </button>
          )}
          {attachments.length > 0 && (
            <ul aria-label="Context" className="flex min-w-0 flex-wrap gap-1">
              {attachments.map((a) => (
                <AttachmentChip key={a.key} a={a} />
              ))}
            </ul>
          )}
          {!activeFile && attachments.length === 0 && (
            <span className="flex items-center gap-1 px-1 text-2xs text-fg-subtle">
              <Paperclip className="size-3" /> Open a file or select code to add it as context
            </span>
          )}
        </div>
        <div className="flex items-end gap-1.5">
          <textarea
            ref={ref}
            data-chat-input
            rows={Math.min(8, Math.max(2, text.split('\n').length))}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              } else if (e.key === 'Escape' && busy) {
                e.preventDefault();
                onStop();
              }
            }}
            placeholder={
              busy ? `${label} is working — you can queue another message` : `Ask ${label}…`
            }
            aria-label="Message the agent"
            className="min-h-0 flex-1 resize-none bg-transparent px-1 text-[0.8125rem] text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          {busy && (
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="Stop"
              title="Stop (Esc)"
              onClick={onStop}
            >
              <Square />
            </Button>
          )}
          <Button
            type="submit"
            size="icon-xs"
            variant="primary"
            aria-label="Send"
            title="Send (Enter)"
            disabled={!text.trim()}
          >
            <ArrowUp />
          </Button>
        </div>
      </div>
      <p className="px-1 pt-1 text-[0.625rem] text-fg-subtle">
        Enter to send · Shift+Enter for a new line · Review each change before you keep it.
      </p>
    </form>
  );
}

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex max-w-[90%] flex-col gap-1 self-end rounded-lg rounded-br-sm bg-accent-muted px-2.5 py-1.5 text-fg">
          {item.attachments.length > 0 && (
            <ul aria-label="Sent context" className="flex flex-wrap gap-1">
              {item.attachments.map((a) => (
                <li
                  key={a}
                  className="flex min-w-0 items-center gap-1 rounded-sm bg-bg/50 px-1 font-mono text-2xs text-fg-muted"
                >
                  <Paperclip className="size-2.5 shrink-0" />
                  <span className="truncate">{a}</span>
                </li>
              ))}
            </ul>
          )}
          <span className="whitespace-pre-wrap">{item.text}</span>
        </div>
      );
    case 'text':
      return <Markdown text={item.text} />;
    case 'tool':
      return <ToolCall item={item} />;
    case 'denied':
      return (
        <div className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-warning">
            <CircleSlash className="size-3.5" /> Not allowed to run:
          </p>
          <ul className="flex flex-col gap-0.5">
            {item.tools.map((t, i) => (
              <li key={i} className="truncate font-mono text-[0.75rem] text-fg-muted">
                {t.detail || t.name}
              </li>
            ))}
          </ul>
          <p className="text-2xs text-fg-subtle">
            Tick “Commands” above to let the agent run commands, then ask again.
          </p>
        </div>
      );
    case 'done':
      return item.error ? (
        <p className="text-xs text-danger">Stopped: {item.error}</p>
      ) : item.costUsd ? (
        <p className="text-right text-[0.625rem] text-fg-subtle">
          Conversation so far: ${item.costUsd.toFixed(item.costUsd < 0.1 ? 4 : 2)}
        </p>
      ) : null;
    case 'error':
      return (
        <p className="rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
          {item.message}
        </p>
      );
  }
}

function ToolIcon({ name }: { name: string }) {
  const className = 'size-3.5 shrink-0';
  if (name === 'Read') return <FileText className={className} />;
  if (name === 'Edit' || name === 'MultiEdit' || name === 'Write')
    return <Pencil className={className} />;
  if (name === 'Bash') return <TerminalSquare className={className} />;
  if (name === 'Grep' || name === 'Glob' || name === 'WebSearch')
    return <Search className={className} />;
  return <Wrench className={className} />;
}

function ToolCall({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const failed = item.result && !item.result.ok;
  return (
    <div className="rounded-md border border-border bg-surface text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-center gap-1.5 px-2 py-1 text-left text-fg-muted hover:text-fg"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        <ToolIcon name={item.name} />
        <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem]">
          {describeTool(item.name, item.input)}
        </span>
        {!item.result ? (
          <Spinner className="size-3 shrink-0" />
        ) : failed ? (
          <X className="size-3.5 shrink-0 text-danger" />
        ) : (
          <Check className="size-3.5 shrink-0 text-success" />
        )}
      </button>
      {open && (
        <pre className="max-h-64 overflow-auto border-t border-border px-2 py-1.5 font-mono text-[0.6875rem] whitespace-pre-wrap text-fg-muted">
          {item.result?.output || JSON.stringify(item.input, null, 2)}
        </pre>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  added: 'new',
  deleted: 'deleted',
  modified: 'changed',
};

/** The agent's changes still to review: each one kept or undone on its own, or all at once. */
function ChangesCard({
  conversation,
  files,
  busy,
}: {
  conversation: string;
  files: ChatChange[];
  busy: boolean;
}) {
  const [open, setOpen] = useState(true);
  const count = files.reduce((n, f) => n + Math.max(1, f.hunks.length), 0);
  return (
    <section
      aria-label="Changes to review"
      className="flex max-h-[45%] min-h-0 flex-col border-t border-border bg-surface"
    >
      <div className="flex items-center gap-1.5 px-2 py-1 text-xs">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium text-fg"
        >
          <ChevronRight
            className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
          />
          {count} change{count === 1 ? '' : 's'} in {files.length} file
          {files.length === 1 ? '' : 's'}
        </button>
        <Button
          size="xs"
          variant="primary"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'keep', null, null)}
        >
          Keep all
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'undo', null, null)}
        >
          Undo all
        </Button>
      </div>
      {open && (
        <ul className="min-h-0 flex-1 overflow-y-auto border-t border-border">
          {files.map((f) => (
            <FileChanges key={f.path} conversation={conversation} file={f} busy={busy} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FileChanges({
  conversation,
  file,
  busy,
}: {
  conversation: string;
  file: ChatChange;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const openBuffer = useFridayStore((s) => s.openBuffer);
  const name = file.path.split('/').pop();
  return (
    <li aria-label={file.path} className="border-b border-border last:border-b-0">
      <div className="flex items-center gap-1 px-2 py-0.5 text-xs">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Show the changes in ${file.path}`}
          onClick={() => setOpen(!open)}
          className="shrink-0 text-fg-muted hover:text-fg"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        </button>
        <button
          type="button"
          title={`Open ${file.absPath}`}
          onClick={() => {
            if (file.status !== 'deleted' && !file.binary) openBuffer(file.path);
          }}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left hover:underline"
        >
          <span className="truncate font-mono text-fg">{name}</span>
          <span className="truncate text-2xs text-fg-subtle">{file.path}</span>
        </button>
        <span className="shrink-0 text-2xs text-fg-subtle">
          {STATUS_LABEL[file.status] ?? file.status}
          {file.hunks.length > 1 ? ` · ${file.hunks.length}` : ''}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Keep the changes in ${file.path}`}
          title="Keep this file's changes"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'keep', file.path, null)}
        >
          <Check />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Undo the changes in ${file.path}`}
          title="Undo this file's changes"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'undo', file.path, null)}
        >
          <X />
        </Button>
      </div>
      {open && (
        <div className="flex flex-col gap-1 px-2 pb-1.5">
          {file.binary ? (
            <p className="text-2xs text-fg-subtle">Binary file.</p>
          ) : file.hunks.length === 0 ? (
            <p className="text-2xs text-fg-subtle">
              {file.status === 'added' ? 'New empty file.' : 'No line changes.'}
            </p>
          ) : (
            file.hunks.map((h) => (
              <HunkView
                key={h.id}
                conversation={conversation}
                path={file.path}
                hunk={h}
                busy={busy}
              />
            ))
          )}
        </div>
      )}
    </li>
  );
}

function HunkView({
  conversation,
  path,
  hunk,
  busy,
}: {
  conversation: string;
  path: string;
  hunk: ChatHunk;
  busy: boolean;
}) {
  const openBuffer = useFridayStore((s) => s.openBuffer);
  const line = Math.max(1, hunk.newStart);
  return (
    <div
      role="group"
      aria-label={`Change at line ${line}`}
      className="overflow-hidden rounded-sm border border-border bg-bg"
    >
      <div className="flex items-center gap-1 border-b border-border px-1.5 py-0.5 text-2xs text-fg-subtle">
        <button
          type="button"
          className="flex-1 text-left hover:text-fg hover:underline"
          onClick={() => openBuffer(path, { line })}
        >
          Line {line}
        </button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'keep', path, hunk.id)}
        >
          Keep
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => resolveChange(conversation, 'undo', path, hunk.id)}
        >
          Undo
        </Button>
      </div>
      <pre className="max-h-40 overflow-auto font-mono text-[0.6875rem] leading-snug">
        {hunk.removed.map((l, i) => (
          <div key={`r${i}`} className="bg-danger/10 px-1.5 text-fg-muted">
            - {l.replace(/\r$/, '')}
          </div>
        ))}
        {hunk.added.map((l, i) => (
          <div key={`a${i}`} className="bg-success/10 px-1.5 text-fg">
            + {l.replace(/\r$/, '')}
          </div>
        ))}
      </pre>
    </div>
  );
}
