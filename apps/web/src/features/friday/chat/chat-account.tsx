import type { ChatAgentStatus } from '@jarvis/shared';
import { CircleCheck, CircleDashed, Download, ExternalLink, LogIn, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { terminalInfo } from '@/api/terminal';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { shellQuote } from '../terminal/terminal-links';
import {
  activeTerminalId,
  openNewTerminal,
  runInTerminal,
  useTerminalStore,
} from '../terminal/terminal-store';
import { refreshChatStatus, useChatStatus } from './chat-status';
import { useChatStore } from './chat-store';

/** Runs a setup command in a new terminal tab, named after the agent. */
async function inTerminal(name: string, command: string) {
  await openNewTerminal();
  const id = activeTerminalId();
  if (id) useTerminalStore.getState().rename(id, name);
  await runInTerminal(command);
}

/** The sign-in command, with the full path when the CLI is not on the shell's PATH. */
function loginCommand(a: ChatAgentStatus): string {
  if (!a.command || a.command.split('/').pop() === a.command) return a.loginCommand;
  const rest = a.loginCommand.split(' ').slice(1).join(' ');
  return `${shellQuote(a.command)} ${rest}`;
}

/**
 * Setting up the chat: pick a coding agent CLI (Claude Code or GitHub Copilot CLI),
 * install it and sign in with your own account in the terminal. No API key is asked for.
 */
export function ChatAccount({ compact = false }: { compact?: boolean }) {
  const status = useChatStatus();
  const agent = useChatStore((s) => s.agent);
  const setAgent = useChatStore((s) => s.setAgent);
  const [checking, setChecking] = useState(false);
  const [hasTerminal, setHasTerminal] = useState(false);
  useEffect(() => {
    void terminalInfo().then(
      (t) => setHasTerminal(t.available),
      () => {},
    );
  }, []);
  // Back from the terminal (a sign-in in a browser tab): look again.
  useEffect(() => {
    const again = () => void refreshChatStatus();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);

  if (!status) {
    return (
      <p className="flex items-center gap-2 text-xs text-fg-muted">
        <Spinner className="size-3" /> Looking for coding agents…
      </p>
    );
  }
  if (!status.available) return <p className="text-xs text-warning">{status.reason}</p>;

  const check = async () => {
    setChecking(true);
    await refreshChatStatus();
    setChecking(false);
  };

  return (
    <div className="flex flex-col gap-2 text-xs text-fg-muted">
      {!compact && (
        <p>
          The chat sends your messages to a coding agent on this machine, signed in with your own
          account. Pick one, set it up in the terminal, then come back here.
        </p>
      )}
      <ul aria-label="Coding agents" className="flex flex-col gap-1.5">
        {status.agents.map((a) => {
          const chosen = a.id === agent;
          return (
            <li
              key={a.id}
              aria-label={a.label}
              className={cn(
                'flex flex-col gap-1.5 rounded-md border p-2',
                chosen ? 'border-accent/60 bg-accent-muted/20' : 'border-border',
              )}
            >
              <label className="flex cursor-pointer items-center gap-2 text-fg">
                <input
                  type="radio"
                  name="chat-agent"
                  checked={chosen}
                  onChange={() => setAgent(a.id)}
                  className="accent-[var(--color-accent)]"
                />
                <span className="font-medium">{a.label}</span>
                <AgentBadge agent={a} />
              </label>
              {!compact && chosen && (
                <div className="flex flex-wrap items-center gap-1.5 pl-5">
                  {!a.installed ? (
                    <>
                      <code className="rounded-sm bg-bg px-1 font-mono text-2xs text-fg">
                        {a.installCommand}
                      </code>
                      {hasTerminal && (
                        <Button
                          size="xs"
                          variant="primary"
                          onClick={() => void inTerminal(a.label, a.installCommand)}
                        >
                          <Download /> Install in the terminal
                        </Button>
                      )}
                    </>
                  ) : a.signedIn !== true ? (
                    <>
                      <span>
                        {a.signedIn === false
                          ? 'Not signed in.'
                          : 'Sign in once, if you have not yet.'}
                      </span>
                      {hasTerminal && (
                        <Button
                          size="xs"
                          variant={a.signedIn === false ? 'primary' : 'outline'}
                          onClick={() => void inTerminal(a.label, loginCommand(a))}
                        >
                          <LogIn /> Sign in in the terminal
                        </Button>
                      )}
                    </>
                  ) : null}
                  <Button size="xs" variant="link" asChild>
                    <a href={a.docs} target="_blank" rel="noreferrer noopener">
                      <ExternalLink /> Docs
                    </a>
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Button
        size="xs"
        variant="ghost"
        className="self-start"
        disabled={checking}
        onClick={() => void check()}
      >
        {checking ? <Spinner className="size-3" /> : <RefreshCw />} Check again
      </Button>
      {!hasTerminal && !compact && (
        <p className="text-2xs text-fg-subtle">
          This server has no terminal: install and sign in on the server machine itself.
        </p>
      )}
    </div>
  );
}

function AgentBadge({ agent: a }: { agent: ChatAgentStatus }) {
  if (!a.installed) {
    return (
      <span className="ml-auto flex items-center gap-1 text-2xs text-fg-subtle">
        <CircleDashed className="size-3" /> Not installed
      </span>
    );
  }
  const signed =
    a.signedIn === true
      ? `Signed in${a.authMethod ? ` (${a.authMethod})` : ''}`
      : a.signedIn === false
        ? 'Not signed in'
        : 'Installed';
  return (
    <span
      className={cn(
        'ml-auto flex items-center gap-1 text-2xs',
        a.signedIn === false ? 'text-warning' : 'text-success',
      )}
      title={[a.version, a.command].filter(Boolean).join(' · ')}
    >
      <CircleCheck className="size-3" /> {signed}
    </span>
  );
}
