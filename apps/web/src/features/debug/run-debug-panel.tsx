import { Bug, ChevronRight, Globe, Play, PlugZap, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { fetchFile } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { DebugSections } from '../zoho/debug-panel';
import { activeAbsolutePath, rootOf } from '../zoho/zoho-editor';
import { useFridayStore } from '../friday/friday-store';
import { useDebugServerStore } from './debug-client';
import { startDebugging } from './start-debugging';
import { isNodeScript, launchConfigs, type FoundConfig } from './launch-configs';

/**
 * F.R.I.D.A.Y.'s Run and Debug view: start a JavaScript session (the file in the
 * editor, a launch.json configuration, a Node process to attach to, a page in Chrome),
 * then the Variables, Watch, Call Stack and Breakpoints of every session, Java included.
 */
export function RunDebugPanel() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <Section title="Start debugging">
          <LaunchSection />
        </Section>
        <DebugSections Section={Section} />
      </div>
    </div>
  );
}

function Section({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-border/70" aria-label={title}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full items-center gap-1 px-1 text-left text-2xs font-semibold tracking-wide text-fg-muted uppercase hover:text-fg"
      >
        <ChevronRight
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span className="truncate">{title}</span>
      </button>
      {open && children}
    </section>
  );
}

function LaunchSection() {
  const connected = useDebugServerStore((s) => s.connected);
  const target = useEdithStore(useShallow((s) => selectFridayTarget(s)));
  // The folder's path comes with the repository list.
  useEdithStore((s) => s.repos);
  const root = rootOf(target);
  // Re-render when the active tab changes.
  useFridayStore((s) => s.active);
  const file = activeAbsolutePath();
  const [configs, setConfigs] = useState<FoundConfig[] | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [port, setPort] = useState('9229');
  const [url, setUrl] = useState('http://localhost:8080/');
  const [form, setForm] = useState<'attach' | 'chrome' | null>(null);

  const loadConfigs = useCallback(async () => {
    if (!target || !root) {
      setConfigs([]);
      return;
    }
    try {
      const f = await fetchFile(target, '.vscode/launch.json');
      setConfigs(f.content ? launchConfigs(f.content, { workspaceFolder: root, file }) : []);
      setConfigError(null);
    } catch (error) {
      setConfigs([]);
      const text = errorMessage(error);
      setConfigError(/not found|404|ENOENT|does not exist/i.test(text) ? null : text);
    }
  }, [target, root, file]);

  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void loadConfigs();
    });
    return () => {
      live = false;
    };
  }, [loadConfigs]);

  const canDebugFile = isNodeScript(file);
  return (
    <div className="flex flex-col gap-2 px-3 pt-1 pb-3 text-xs">
      {!connected && <p className="text-2xs text-fg-subtle">Connecting to the debugger…</p>}
      <Button
        size="sm"
        variant="primary"
        disabled={!canDebugFile}
        onClick={() =>
          file &&
          void startDebugging({
            type: 'node',
            request: 'launch',
            program: file,
            ...(root ? { cwd: root } : {}),
          })
        }
      >
        <Bug /> Debug {canDebugFile ? (file?.split(/[\\/]/).pop() ?? 'file') : 'the current file'}
      </Button>
      {!canDebugFile && (
        <p className="text-2xs text-fg-subtle">
          Open a .js, .mjs, .cjs or .ts file to debug it with Node.js. Java: Zoho Services → Debug.
        </p>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="text-2xs font-medium text-fg-muted">launch.json</span>
        <Tooltip content="Reload .vscode/launch.json">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Reload launch configurations"
            onClick={() => void loadConfigs()}
          >
            <RefreshCw />
          </Button>
        </Tooltip>
      </div>
      {configError && <p className="text-2xs text-danger">{configError}</p>}
      {configs && configs.length === 0 && !configError && (
        <p className="text-2xs text-fg-subtle">No .vscode/launch.json in this folder.</p>
      )}
      {configs && configs.length > 0 && (
        <ul aria-label="Launch configurations" className="flex flex-col">
          {configs.map((c, i) => (
            <li key={`${c.name}:${i}`} className="flex h-6 items-center gap-1.5">
              <Tooltip content={c.unsupported ?? `Start ${c.name}`}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Start ${c.name}`}
                  disabled={!c.config}
                  onClick={() => c.config && void startDebugging(c.config)}
                >
                  <Play className="text-success" />
                </Button>
              </Tooltip>
              <span className={cn('truncate', !c.config && 'text-fg-subtle')}>{c.name}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="flex gap-1.5 pt-1">
        <Button
          size="xs"
          variant={form === 'attach' ? 'secondary' : 'ghost'}
          onClick={() => setForm(form === 'attach' ? null : 'attach')}
        >
          <PlugZap /> Attach to Node…
        </Button>
        <Button
          size="xs"
          variant={form === 'chrome' ? 'secondary' : 'ghost'}
          onClick={() => setForm(form === 'chrome' ? null : 'chrome')}
        >
          <Globe /> Debug in Chrome…
        </Button>
      </div>
      {form === 'attach' && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(port);
            if (!Number.isInteger(n) || n < 1 || n > 65535) return;
            void startDebugging({ type: 'node', request: 'attach', port: n });
          }}
        >
          <Input
            aria-label="Inspector port"
            value={port}
            onChange={(e) => setPort(e.target.value)}
            className="h-7 w-24 font-mono text-xs"
          />
          <Button size="xs" type="submit">
            Attach
          </Button>
          <span className="text-2xs text-fg-subtle">a program run with node --inspect</span>
        </form>
      )}
      {form === 'chrome' && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              new URL(url);
            } catch {
              notify('warning', 'Enter the page URL, like http://localhost:8080/');
              return;
            }
            void startDebugging({
              type: 'chrome',
              request: 'launch',
              url,
              ...(root ? { webRoot: root } : {}),
            });
          }}
        >
          <Input
            aria-label="Page URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="h-7 font-mono text-xs"
          />
          <p className="text-2xs text-fg-subtle">
            Opens the page in a new Chrome window. Scripts at {'<url>/path'} map to{' '}
            {root ?? 'the folder'}/path for breakpoints.
          </p>
          <Button size="xs" type="submit" className="self-start">
            Launch Chrome
          </Button>
        </form>
      )}
    </div>
  );
}
