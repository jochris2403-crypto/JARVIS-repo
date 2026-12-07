import type {
  ZohoCleanupItem,
  ZohoCleanupResult,
  ZohoProjectInfo,
  ZohoUninstallPlan,
} from '@jarvis/shared';
import { Brush, CircleDot, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  cleanZohoLeftovers,
  fetchUninstallPlan,
  fetchZohoLeftovers,
  fetchZohoProjects,
  uninstallZohoProject,
} from '@/api/zoho';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useEdithStore } from '../edith/edith-store';

type SectionComponent = (props: {
  title: string;
  defaultOpen?: boolean;
  actions?: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) => ReactNode;

/** Zoho projects on this machine, each with Uninstall; and a clean-up of leftovers. */
export function ProjectsSection({ Section }: { Section: SectionComponent }) {
  const [projects, setProjects] = useState<ZohoProjectInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [uninstalling, setUninstalling] = useState<ZohoProjectInfo | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setProjects(await fetchZohoProjects());
    } catch (e) {
      notify('error', 'Could not list the Zoho projects', { description: errorMessage(e) });
    } finally {
      setLoading(false);
    }
  }, []);
  const names = new Map<string, number>();
  for (const p of projects ?? []) names.set(p.name, (names.get(p.name) ?? 0) + 1);

  return (
    <Section
      title="Projects"
      defaultOpen={false}
      onOpen={() => {
        if (projects === null) void load();
      }}
      actions={
        <>
          <Tooltip content="Clean up leftovers no project uses">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Clean up leftovers"
              onClick={() => setCleaning(true)}
            >
              <Brush />
            </Button>
          </Tooltip>
          <Tooltip content="Reload the projects">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Reload the projects"
              loading={loading}
              onClick={() => void load()}
            >
              <RefreshCw />
            </Button>
          </Tooltip>
        </>
      }
    >
      {projects === null ? (
        <p className="px-3 py-2 text-2xs text-fg-subtle">Loading…</p>
      ) : projects.length === 0 ? (
        <p className="px-3 py-2 text-2xs text-fg-subtle">No Zoho projects found.</p>
      ) : (
        <ul aria-label="Zoho projects" className="pb-1">
          {projects.map((p) => (
            <li
              key={p.path}
              className="group flex min-h-7 items-center gap-1.5 px-3 text-xs hover:bg-surface-hover"
            >
              {p.running && (
                <Tooltip content="Running">
                  <CircleDot aria-label="Running" className="size-3 shrink-0 text-success" />
                </Tooltip>
              )}
              <div className="min-w-0 flex-1 py-0.5" title={p.path}>
                <div className="truncate text-fg">{p.name}</div>
                {(names.get(p.name) ?? 0) > 1 && (
                  <div className="truncate text-2xs text-fg-subtle">{p.path}</div>
                )}
              </div>
              <Tooltip content={`Uninstall ${p.name}…`}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Uninstall ${p.name}`}
                  className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => setUninstalling(p)}
                >
                  <Trash2 />
                </Button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      {uninstalling && (
        <UninstallDialog
          project={uninstalling}
          onClose={(changed) => {
            setUninstalling(null);
            if (changed) void load();
          }}
        />
      )}
      {cleaning && (
        <LeftoversDialog
          onClose={(changed) => {
            setCleaning(false);
            if (changed) void load();
          }}
        />
      )}
    </Section>
  );
}

function report(what: string, result: ZohoCleanupResult) {
  if (result.failed.length) {
    notify('warning', `${what}: some steps failed`, {
      description: result.failed.map((f) => `${f.label}: ${f.error}`).join('\n'),
    });
  } else {
    notify('success', what, {
      description: 'Folders went to the Trash, where they can be restored.',
    });
  }
  // Repositories may have left E.D.I.T.H. and F.R.I.D.A.Y.
  void useEdithStore.getState().loadRepos();
}

function ItemList({
  items,
  chosen,
  setChosen,
}: {
  items: ZohoCleanupItem[];
  chosen: Set<string>;
  setChosen: (next: Set<string>) => void;
}) {
  return (
    <ul className="flex flex-col gap-1" aria-label="What to remove">
      {items.map((item) => (
        <li key={item.id}>
          <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 hover:bg-surface-hover">
            <Checkbox
              className="mt-0.5"
              checked={chosen.has(item.id)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(item.id);
                else next.delete(item.id);
                setChosen(next);
              }}
            />
            <span className="flex min-w-0 flex-col">
              <span className="text-xs text-fg">{item.label}</span>
              {item.path && (
                <span className="truncate font-mono text-2xs text-fg-muted" title={item.path}>
                  {item.path}
                </span>
              )}
              {item.detail && (
                <span className="line-clamp-2 text-2xs break-all text-fg-subtle">
                  {item.detail}
                </span>
              )}
              {item.warning && (
                <span className="flex items-center gap-1 text-2xs text-warning">
                  <TriangleAlert className="size-3" /> {item.warning}
                </span>
              )}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function UninstallDialog({
  project,
  onClose,
}: {
  project: ZohoProjectInfo;
  onClose: (changed: boolean) => void;
}) {
  const [plan, setPlan] = useState<ZohoUninstallPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    fetchUninstallPlan(project.path)
      .then((p) => {
        if (!live) return;
        setPlan(p);
        setChosen(new Set(p.items.filter((i) => i.checked).map((i) => i.id)));
      })
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [project.path]);
  const run = async () => {
    setBusy(true);
    try {
      report(`${project.name} uninstalled`, await uninstallZohoProject(project.path, [...chosen]));
      onClose(true);
    } catch (e) {
      notify('error', `Could not uninstall ${project.name}`, { description: errorMessage(e) });
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Uninstall {project.name}</DialogTitle>
          <DialogDescription>
            Stops what runs from it and moves the chosen folders to the Trash.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex max-h-[60vh] flex-col gap-3 overflow-auto">
          {error ? (
            <p className="text-xs text-danger">{error}</p>
          ) : !plan ? (
            <Spinner />
          ) : (
            <>
              <ItemList items={plan.items} chosen={chosen} setChosen={setChosen} />
              {plan.kept.length > 0 && (
                <div className="flex flex-col gap-1 border-t border-border pt-2">
                  <p className="text-2xs font-medium text-fg-muted uppercase">Left in place</p>
                  {plan.kept.map((k) => (
                    <p key={k} className="text-2xs text-fg-subtle">
                      {k}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            loading={busy}
            disabled={!plan || chosen.size === 0}
            onClick={() => void run()}
          >
            Uninstall
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LeftoversDialog({ onClose }: { onClose: (changed: boolean) => void }) {
  const [items, setItems] = useState<ZohoCleanupItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    fetchZohoLeftovers()
      .then((list) => live && setItems(list))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, []);
  const run = async () => {
    setBusy(true);
    try {
      report('Leftovers cleaned up', await cleanZohoLeftovers([...chosen]));
      onClose(true);
    } catch (e) {
      notify('error', 'Could not clean up', { description: errorMessage(e) });
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Clean up leftovers</DialogTitle>
          <DialogDescription>
            Deployments, Zoho Services data and STARK records that no project uses. Folders go to
            the Trash.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex max-h-[60vh] flex-col gap-3 overflow-auto">
          {error ? (
            <p className="text-xs text-danger">{error}</p>
          ) : !items ? (
            <Spinner />
          ) : items.length === 0 ? (
            <p className="text-xs text-fg-muted">Nothing is left over.</p>
          ) : (
            <ItemList items={items} chosen={chosen} setChosen={setChosen} />
          )}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            loading={busy}
            disabled={chosen.size === 0}
            onClick={() => void run()}
          >
            Clean up
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
