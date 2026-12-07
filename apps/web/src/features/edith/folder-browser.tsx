import type { GitBrowseResult } from '@jarvis/shared';
import { ArrowUp, Folder, FolderGit2, House } from 'lucide-react';
import { useEffect, useState } from 'react';
import { browseFolders } from '@/api/git';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { rememberBrowsedFolder } from './folder-memory';

type Loaded = { key: string; data: GitBrowseResult } | { key: string; error: string };

/**
 * Folders on the machine that runs the STARK server, to pick one instead of typing its
 * path. A browser's own folder picker never tells the page where a folder is, so the
 * server lists them: folders only, never files.
 */
export function FolderBrowser({
  start,
  onChoose,
  onCancel,
}: {
  /** Where to begin; the home folder when null. */
  start: string | null;
  onChoose: (path: string) => void;
  onCancel: () => void;
}) {
  const [path, setPath] = useState<string | null>(start);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = path ?? '~';

  useEffect(() => {
    const controller = new AbortController();
    browseFolders(path ?? undefined, controller.signal).then(
      (data) => {
        setLoaded({ key, data });
        rememberBrowsedFolder(data.path);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // A remembered or typed folder that is gone: start at home instead.
        if (path !== null && path === start) setPath(null);
        else setLoaded({ key, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [path, key, start]);

  const current = loaded?.key === key ? loaded : null;
  const data = current && 'data' in current ? current.data : null;
  const error = current && 'error' in current ? current.error : null;
  // The last listing stays on screen while the next one loads.
  const shown = data ?? (loaded && 'data' in loaded ? loaded.data : null);

  return (
    <div
      role="region"
      aria-label="Folder browser"
      className="flex flex-col overflow-hidden rounded-md border border-border bg-bg"
    >
      <div className="flex items-center gap-1 border-b border-border px-1.5 py-1">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Parent folder"
          disabled={!shown?.parent}
          onClick={() => shown?.parent && setPath(shown.parent)}
        >
          <ArrowUp />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Home folder"
          onClick={() => setPath(null)}
        >
          <House />
        </Button>
        <span
          aria-label="Current folder"
          className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-muted [direction:rtl] text-left"
          title={shown?.path}
        >
          {/* rtl keeps the end of a long path in view; the bdi keeps its slashes in order. */}
          <bdi>{shown?.path ?? '…'}</bdi>
        </span>
        {shown?.git && (
          <span className="shrink-0 rounded bg-accent/15 px-1 text-2xs text-accent">Git</span>
        )}
      </div>
      <div className="h-56 overflow-auto">
        {error ? (
          <div className="flex flex-col items-start gap-2 p-3 text-xs">
            <p className="text-danger">{error}</p>
            <Button type="button" size="xs" variant="secondary" onClick={() => setPath(null)}>
              Go to the home folder
            </Button>
          </div>
        ) : !shown ? (
          <p className="p-3 text-xs text-fg-subtle">Loading…</p>
        ) : shown.unreadable ? (
          <p className="p-3 text-xs text-fg-muted">
            The server may not read this folder. On macOS, allow the app that runs it under System
            Settings › Privacy &amp; Security › Files and Folders, or type the path.
          </p>
        ) : shown.entries.length === 0 ? (
          <p className="p-3 text-xs text-fg-subtle">No folders inside.</p>
        ) : (
          <ul aria-label="Folders" className={cn('py-0.5', !data && 'opacity-60')}>
            {shown.entries.map((e) => (
              <li key={e.path} className="group flex h-7 items-center pr-1 hover:bg-surface-hover">
                <button
                  type="button"
                  title={`Open ${e.name}`}
                  onClick={() => setPath(e.path)}
                  onDoubleClick={() => onChoose(e.path)}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs"
                >
                  {e.git ? (
                    <FolderGit2 className="size-3.5 shrink-0 text-accent" />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-fg-subtle" />
                  )}
                  <span className="truncate">{e.name}</span>
                </button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`Choose ${e.name}`}
                  className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => onChoose(e.path)}
                >
                  Choose
                </Button>
              </li>
            ))}
          </ul>
        )}
        {shown?.truncated && (
          <p className="px-3 pb-2 text-2xs text-fg-subtle">
            More folders than shown: type the path.
          </p>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border px-2 py-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="xs"
          variant="primary"
          disabled={!data}
          onClick={() => data && onChoose(data.path)}
        >
          Choose this folder
        </Button>
      </div>
    </div>
  );
}
