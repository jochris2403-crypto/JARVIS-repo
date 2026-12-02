import { CHAT_AGENT_VERSION, type ChatStatus } from '@jarvis/shared';
import { Download, ExternalLink, KeyRound, LogOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { connectChat, disconnectChat, installChat } from '@/api/chat';
import { terminalInfo } from '@/api/terminal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { notify } from '@/lib/notify';
import { useChatStatus } from './chat-status';
import { useChatStore } from './chat-store';

const CONSOLE_KEYS = 'https://platform.claude.com/settings/keys';

/**
 * Setting up Claude: download the agent, then connect an Anthropic account with an
 * API key. Used by the chat panel and the Accounts menu.
 */
export function ChatAccount({ compact = false }: { compact?: boolean }) {
  const status = useChatStatus();
  const setStatus = useChatStore((s) => s.setStatus);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Claude Code runs in the terminal, which some installs (the portable zip) lack.
  const [hasTerminal, setHasTerminal] = useState(false);
  useEffect(() => {
    if (compact) return;
    void terminalInfo().then(
      (t) => setHasTerminal(t.available),
      () => {},
    );
  }, [compact]);

  const act = async (action: () => Promise<ChatStatus>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await action());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <p className="flex items-center gap-2 text-xs text-fg-muted">
        <Spinner className="size-3" /> Checking Claude…
      </p>
    );
  }
  if (!status.available) return <p className="text-xs text-warning">{status.reason}</p>;

  const steps = (
    <ol className="flex flex-col gap-0.5 text-2xs text-fg-subtle">
      <li className={status.installed ? 'text-success' : 'text-fg'}>
        1. Download the Claude agent {status.installed ? '✓' : ''}
      </li>
      <li className={status.account.connected ? 'text-success' : status.installed ? 'text-fg' : ''}>
        2. Connect your Anthropic account {status.account.connected ? '✓' : ''}
      </li>
    </ol>
  );

  if (!status.installed) {
    return (
      <div className="flex flex-col gap-2 text-xs text-fg-muted">
        {!compact && steps}
        <p>
          The chat runs Anthropic&apos;s Claude Agent SDK (v{CHAT_AGENT_VERSION}, about 360 MB with
          its agent), downloaded from npm into this JARVIS&apos;s data folder.
        </p>
        {(status.installError || error) && (
          <p className="text-danger">{status.installError ?? error}</p>
        )}
        <Button
          size="sm"
          variant="primary"
          className="self-start"
          disabled={busy || status.installing}
          onClick={() => void act(installChat)}
        >
          {status.installing ? <Spinner className="size-3" /> : <Download />}
          {status.installing ? 'Downloading…' : 'Download the Claude agent'}
        </Button>
      </div>
    );
  }

  if (status.account.connected) {
    return (
      <div className="flex flex-col gap-1.5 text-xs text-fg-muted">
        <p className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-success" />
          Connected with API key {status.account.hint}
          {status.account.source === 'env' ? ' (from the server’s ANTHROPIC_API_KEY)' : ''}
        </p>
        {status.account.source === 'saved' && (
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            disabled={busy}
            onClick={() =>
              void act(disconnectChat).then(
                (ok) => ok && notify('success', 'Claude account disconnected'),
              )
            }
          >
            <LogOut /> Disconnect
          </Button>
        )}
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-2 text-xs text-fg-muted"
      onSubmit={(e) => {
        e.preventDefault();
        if (!key.trim()) return;
        void act(() => connectChat(key.trim())).then((ok) => {
          if (ok) {
            setKey('');
            notify('success', 'Claude is connected');
          }
        });
      }}
    >
      {!compact && steps}
      <p>
        Connect your own Anthropic account with an API key. Create one in the Claude Console; usage
        is billed to that account. The key is checked with Anthropic, then stored encrypted on this
        JARVIS server and never shown again.
      </p>
      <Button size="xs" variant="link" className="self-start" asChild>
        <a href={CONSOLE_KEYS} target="_blank" rel="noreferrer noopener">
          <ExternalLink /> Get an API key
        </a>
      </Button>
      <div className="flex gap-1.5">
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="sk-ant-…"
          aria-label="Anthropic API key"
          aria-invalid={error ? true : undefined}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="h-7 font-mono text-xs"
        />
        <Button size="sm" variant="primary" type="submit" disabled={busy || !key.trim()}>
          {busy ? <Spinner className="size-3" /> : <KeyRound />} Connect
        </Button>
      </div>
      {error && <p className="text-danger">{error}</p>}
      {!compact && hasTerminal && (
        <p className="text-2xs text-fg-subtle">
          Have a Claude Pro or Max plan instead? Use <strong>Start Claude Code</strong> in the
          terminal: Claude Code signs in with your own claude.ai account and links to this editor.
        </p>
      )}
    </form>
  );
}
