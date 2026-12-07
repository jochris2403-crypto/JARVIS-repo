import type { CopilotStatus } from '@jarvis/shared';
import { COPILOT_SERVER_VERSION } from '@jarvis/shared';
import { Check, Copy, Download, ExternalLink, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { copilotSignIn, copilotSignOut, copilotStatus, installCopilot } from '@/api/copilot';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { notify } from '@/lib/notify';
import { useCopilotStore } from './copilot-store';

/** Install, sign in and status for GitHub Copilot (inside its Extensions card). */
export function CopilotAccount() {
  const status = useCopilotStore((s) => s.status);
  const setStatus = useCopilotStore((s) => s.setStatus);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  // Check once, then poll while something is in progress.
  useEffect(() => {
    void copilotStatus(true).then(setStatus, () => {});
  }, [setStatus]);
  const waiting = status?.installing || !!status?.signIn;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void copilotStatus().then(setStatus, () => {}), 2000);
    return () => clearInterval(timer);
  }, [waiting, setStatus]);

  const act = async (action: () => Promise<CopilotStatus>) => {
    setBusy(true);
    try {
      setStatus(await action());
    } catch (error) {
      notify('error', 'Copilot', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <p className="flex items-center gap-2 text-2xs text-fg-muted">
        <Spinner className="size-3" /> Checking Copilot…
      </p>
    );
  }
  if (!status.available) return <p className="text-2xs text-warning">{status.reason}</p>;

  if (!status.installed) {
    return (
      <div className="flex flex-col gap-1.5 text-2xs text-fg-muted">
        <p>
          Copilot runs through GitHub&apos;s Copilot language server (v{COPILOT_SERVER_VERSION},
          about 90 MB), downloaded from npm into S.T.A.R.K.&apos;s data folder.
        </p>
        {status.installError && <p className="text-danger">{status.installError}</p>}
        <Button
          size="xs"
          variant="primary"
          className="self-start"
          disabled={busy || status.installing}
          onClick={() => void act(installCopilot)}
        >
          {status.installing ? <Spinner className="size-3" /> : <Download />}
          {status.installing ? 'Installing…' : 'Install Copilot'}
        </Button>
      </div>
    );
  }

  if (status.signIn) {
    const { userCode, verificationUri } = status.signIn;
    return (
      <div className="flex flex-col gap-2 rounded-md border border-accent/40 bg-accent-muted/40 p-2.5 text-2xs text-fg-muted">
        <p>Enter this code on GitHub to connect Copilot:</p>
        <div className="flex items-center gap-2">
          <code className="rounded-sm bg-surface px-2 py-1 font-mono text-sm font-semibold tracking-widest text-fg">
            {userCode}
          </code>
          <Button
            size="xs"
            variant="ghost"
            aria-label="Copy the code"
            onClick={() => {
              void navigator.clipboard?.writeText(userCode);
              setCopied(true);
            }}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        <Button size="xs" variant="primary" className="self-start" asChild>
          <a href={verificationUri} target="_blank" rel="noreferrer noopener">
            <ExternalLink /> Open {verificationUri.replace(/^https?:\/\//, '')}
          </a>
        </Button>
        <p className="flex items-center gap-1.5 text-fg-subtle">
          <Spinner className="size-3" /> Waiting for GitHub…
        </p>
      </div>
    );
  }

  const signedIn = status.auth === 'OK' || status.auth === 'MaybeOK';
  return (
    <div className="flex flex-col gap-1.5 text-2xs text-fg-muted">
      {signedIn ? (
        <p className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-success" /> Signed in
          {status.user ? ` as ${status.user}` : ''} · language server v{status.version}
        </p>
      ) : status.auth === 'NotAuthorized' ? (
        <p className="text-warning">
          Signed in{status.user ? ` as ${status.user}` : ''}, but this account has no Copilot plan.
          Turn on Copilot (Free is enough) at github.com/settings/copilot.
        </p>
      ) : (
        <p>Sign in with GitHub to get suggestions.</p>
      )}
      {status.message && <p className="text-warning">{status.message}</p>}
      <div className="flex gap-1.5">
        {signedIn ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void act(copilotSignOut)}
          >
            <LogOut /> Sign out
          </Button>
        ) : (
          <Button
            size="xs"
            variant="primary"
            disabled={busy}
            onClick={() => void act(copilotSignIn)}
          >
            {busy ? <Spinner className="size-3" /> : <LogIn />} Sign in with GitHub
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          aria-label="Check Copilot again"
          disabled={busy}
          onClick={() => void act(() => copilotStatus(true))}
        >
          <RefreshCw />
        </Button>
      </div>
    </div>
  );
}
