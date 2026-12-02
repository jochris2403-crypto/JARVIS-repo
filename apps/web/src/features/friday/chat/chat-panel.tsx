import type { ChatEvent } from '@jarvis/shared';
import {
  Check,
  ChevronRight,
  FileText,
  Pencil,
  Search,
  ShieldQuestion,
  Square,
  TerminalSquare,
  Wrench,
  X,
  ArrowUp,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RepoTarget } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { DiffView } from '../../edith/diff-view';
import { keyOf, useEdithStore } from '../../edith/edith-store';
import { ChatAccount } from './chat-account';
import { useChatStatus } from './chat-status';
import { answerPermission, attach, holdChatSocket, sendMessage, stopTurn } from './chat-client';
import { chatItems, useChatStore, type ChatItem } from './chat-store';
import { describeTool } from './chat-format';
import { Markdown } from './markdown';

const NO_EVENTS: ChatEvent[] = [];

/** The conversation open for the current repository, created on first use. */
function useConversation(): { id: string | null; target: RepoTarget | null } {
  // Primitives only: a new object from the selector would re-render forever.
  const repoId = useEdithStore((s) => s.activeRepoId);
  const worktree = useEdithStore((s) =>
    s.activeRepoId ? (s.worktreeByRepo[s.activeRepoId] ?? null) : null,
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

/** F.R.I.D.A.Y.'s Claude chat: talk to a coding agent that works in this repository. */
export default function ChatPanel() {
  const status = useChatStatus();
  useEffect(() => holdChatSocket(), []);
  const ready = status?.available && status.installed && status.account.connected;
  if (!ready) {
    return (
      <div className="h-full overflow-y-auto p-3">
        <div className="mx-auto flex max-w-md flex-col gap-3 pt-4">
          <div>
            <p className="text-sm font-semibold text-fg">Chat with Claude</p>
            <p className="text-xs text-fg-muted">
              Ask about this repository, or have Claude change it. Claude asks before it edits a
              file or runs a command.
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
  const model = useChatStore((s) => s.model);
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

  const send = (text: string) => {
    if (!id || !target) return;
    stick.current = true;
    sendMessage(id, { repoId: target.repoId, worktree: target.worktree ?? null }, model, text);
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
          <Welcome onPick={send} />
        ) : (
          <div className="flex flex-col gap-2.5 text-[0.8125rem] leading-relaxed text-fg">
            {items.map((item) => (
              <Item key={item.key} item={item} conversation={id!} />
            ))}
            {busy && (
              <p className="flex items-center gap-2 text-xs text-fg-subtle">
                <Spinner className="size-3" /> Claude is working…
              </p>
            )}
          </div>
        )}
      </div>
      {!online && (
        <p className="border-t border-border bg-warning/10 px-3 py-1 text-2xs text-warning">
          Reconnecting to the server…
        </p>
      )}
      <Composer busy={busy} onSend={send} onStop={() => id && stopTurn(id)} />
    </div>
  );
}

const STARTERS = [
  'Explain how this project is organised',
  'Find likely bugs in the files I have open',
  'Write tests for the code I changed',
];

function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex flex-col gap-2 pt-6 text-xs text-fg-muted">
      <p className="text-sm font-semibold text-fg">What should we work on?</p>
      <p>Claude reads this repository, and asks before it edits files or runs commands.</p>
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

function Composer({
  busy,
  onSend,
  onStop,
}: {
  busy: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState('');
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
      <div className="flex items-end gap-1.5 rounded-md border border-border-strong bg-surface-raised p-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-ring">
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
          placeholder={busy ? 'Claude is working — you can queue another message' : 'Ask Claude…'}
          aria-label="Message Claude"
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
      <p className="px-1 pt-1 text-[0.625rem] text-fg-subtle">
        Enter to send · Shift+Enter for a new line · Claude can make mistakes; review its changes.
      </p>
    </form>
  );
}

function Item({ item, conversation }: { item: ChatItem; conversation: string }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="self-end rounded-lg rounded-br-sm bg-accent-muted px-2.5 py-1.5 whitespace-pre-wrap text-fg">
          {item.text}
        </div>
      );
    case 'text':
      return <Markdown text={item.text} />;
    case 'tool':
      return <ToolCall item={item} />;
    case 'permission':
      return <PermissionPrompt item={item} conversation={conversation} />;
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

function PermissionPrompt({
  item,
  conversation,
}: {
  item: Extract<ChatItem, { kind: 'permission' }>;
  conversation: string;
}) {
  const { event, answered } = item;
  const command = typeof event.input.command === 'string' ? event.input.command : null;
  if (answered !== null) {
    return (
      <p className={cn('text-2xs', answered ? 'text-fg-subtle' : 'text-warning')}>
        {answered ? 'Allowed' : 'Declined'}: {describeTool(event.tool, event.input)}
      </p>
    );
  }
  const answer = (allow: boolean, always = false) =>
    answerPermission(conversation, event.id, allow, always);
  return (
    <div
      role="group"
      aria-label="Claude asks for permission"
      className="flex flex-col gap-2 rounded-md border border-accent/50 bg-accent-muted/30 p-2"
    >
      <p className="flex items-center gap-1.5 text-xs font-medium text-fg">
        <ShieldQuestion className="size-3.5 text-accent" /> {event.title}
      </p>
      {command && (
        <pre className="overflow-x-auto rounded-sm bg-bg px-2 py-1 font-mono text-[0.75rem] text-fg">
          $ {command}
        </pre>
      )}
      {event.diff && (
        <div className="max-h-72 overflow-auto rounded-sm border border-border bg-bg">
          <DiffView file={event.diff} />
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button size="xs" variant="primary" onClick={() => answer(true)}>
          Allow
        </Button>
        {event.canAlways && (
          <Button size="xs" variant="outline" onClick={() => answer(true, true)}>
            Allow for this chat
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => answer(false)}>
          Deny
        </Button>
      </div>
    </div>
  );
}
