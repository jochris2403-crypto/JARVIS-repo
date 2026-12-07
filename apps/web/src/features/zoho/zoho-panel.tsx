import type { ZohoMenuItem, ZohoTreeNode, ZohoTreeView } from '@jarvis/shared';
import { ChevronRight, Loader2, RefreshCw, Search, TerminalSquare } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { fetchZohoTasks, runZohoTask } from '@/api/zoho';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useDockStore } from '../friday/layout/dock-store';
import { sendZoho, treeChildren } from './zoho-client';
import { DbConfigSection } from './db-config-section';
import { ProjectsSection } from './projects-section';
import { Codicon, ZohoServicesIcon } from './zoho-icon';
import { ZohoSetupControls } from './zoho-setup';
import { hostLabel } from './zoho-status-info';
import { treeVersionKey, useZohoStore } from './zoho-store';
import { evaluateWhen } from './when';
import { ModuleName } from '@/components/names';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** F.R.I.D.A.Y.'s Zoho Services view: the extension's menu and its Deployment Viewer. */
export function ZohoPanel() {
  const status = useZohoStore((s) => s.status);
  const connected = useZohoStore((s) => s.connected);
  const menu = useZohoStore((s) => s.menu);
  const trees = useZohoStore((s) => s.trees);
  const ready = status?.enabled && status.host === 'running' && connected;

  if (!status || !status.available || !status.enabled || !status.extension) {
    return (
      <div className="flex h-full flex-col gap-4 overflow-auto p-3">
        <div className="flex items-center gap-2">
          <ZohoServicesIcon className="size-5 text-fg-muted" />
          <h2 className="text-sm font-semibold text-fg">Zoho Services</h2>
        </div>
        <p className="text-xs text-fg-muted">
          Clone Zoho service projects, create deployments, build, run and debug them, all from
          <ModuleName id="friday" />, with the Zoho Services extension (the same one VS Code runs).
        </p>
        <ZohoSetupControls />
        {status?.available && (
          <div className="-mx-3 border-t border-border/70">
            <ProjectsSection Section={Section} />
          </div>
        )}
      </div>
    );
  }

  const label = hostLabel(status);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {(!ready || label.tone !== 'ok') && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-2xs text-fg-muted">
          {label.tone === 'busy' && <Spinner className="size-3" />}
          <span>Zoho Services: {connected ? label.text : 'Connecting…'}</span>
          {status.hostError && <span className="truncate text-danger">{status.hostError}</span>}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <Section title="Zoho Services" defaultOpen>
          {menu.length ? (
            <ul role="tree" aria-label="Zoho Services menu" className="pb-1">
              {menu.map((item) => (
                <MenuNode key={item.id} item={item} depth={0} />
              ))}
            </ul>
          ) : (
            <p className="px-3 py-2 text-2xs text-fg-subtle">
              {status.activated ? 'The extension shows no menu.' : 'Loading the menu…'}
            </p>
          )}
        </Section>
        {trees.map((tree) => (
          <TreeSection key={tree.id} tree={tree} />
        ))}
        <ProjectsSection Section={Section} />
        <DbConfigSection Section={Section} />
        <TasksSection />
      </div>
    </div>
  );
}

function Section({
  title,
  defaultOpen = true,
  actions,
  onOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  actions?: React.ReactNode;
  onOpen?: () => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-border/70">
      <div className="group flex h-7 items-center gap-1 pr-1 pl-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (!open) onOpen?.();
            setOpen(!open);
          }}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-2xs font-semibold tracking-wide text-fg-muted uppercase hover:text-fg"
        >
          <ChevronRight
            className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <span className="truncate">{title}</span>
        </button>
        {open && actions && <div className="flex shrink-0 items-center">{actions}</div>}
      </div>
      {open && children}
    </section>
  );
}

// ── The menu (Project / Deployment / Build / Run…) ─────────────────────────

function MenuNode({ item, depth }: { item: ZohoMenuItem; depth: number }) {
  const [open, setOpen] = useState(depth === 0);
  const branch = item.children.length > 0;
  const activate = () => {
    if (branch) setOpen(!open);
    if (item.runnable) sendZoho({ t: 'menuInvoke', id: item.id });
  };
  return (
    <li role="treeitem" aria-expanded={branch ? open : undefined} aria-selected={false}>
      <button
        type="button"
        onClick={activate}
        title={item.tooltip ?? item.label}
        className="flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs text-fg hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
        style={{ paddingLeft: 8 + depth * 12 }}
      >
        {branch ? (
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-fg-subtle transition-transform',
              open && 'rotate-90',
            )}
          />
        ) : (
          <span className="w-3.5 shrink-0" />
        )}
        <Codicon name={item.icon} className="size-3.5 shrink-0 text-fg-muted" />
        <span className={cn('truncate', depth === 0 && branch && 'font-medium')}>{item.label}</span>
      </button>
      {branch && open && (
        <ul role="group">
          {item.children.map((child) => (
            <MenuNode key={child.id} item={child} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

// ── Tree views (the Deployment Viewer) ─────────────────────────────────────

function commandTitle(command: string): string {
  const c = useZohoStore.getState().contributes?.commands.find((x) => x.command === command);
  return c?.title ?? command;
}
function commandIcon(command: string): string | undefined {
  return useZohoStore.getState().contributes?.commands.find((x) => x.command === command)?.icon;
}

function TreeSection({ tree }: { tree: ZohoTreeView }) {
  const contributes = useZohoStore((s) => s.contributes);
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const titleActions = (contributes?.menus.viewTitle ?? []).filter((m) =>
    evaluateWhen(m.when, { view: tree.id }),
  );
  return (
    <Section
      title={tree.label}
      actions={
        <>
          {tree.searchPlaceholder !== undefined && (
            <Tooltip content="Search">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Search ${tree.label}`}
                onClick={() => setSearching(!searching)}
              >
                <Search />
              </Button>
            </Tooltip>
          )}
          {titleActions.map((action) => {
            const icon = commandIcon(action.command);
            const title = commandTitle(action.command);
            return (
              <Tooltip key={action.command} content={title}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={title}
                  onClick={() => sendZoho({ t: 'command', command: action.command })}
                >
                  {icon ? (
                    <Codicon name={icon} />
                  ) : (
                    <span className="text-2xs">{title.slice(0, 1)}</span>
                  )}
                </Button>
              </Tooltip>
            );
          })}
        </>
      }
    >
      {searching && (
        <form
          className="px-2 pb-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            sendZoho({ t: 'treeSearch', view: tree.id, text: search });
          }}
        >
          <Input
            autoFocus
            value={search}
            placeholder={tree.searchPlaceholder || 'Search'}
            aria-label={`Search ${tree.label}`}
            className="h-6 text-2xs"
            onChange={(e) => {
              setSearch(e.target.value);
              if (!e.target.value) sendZoho({ t: 'treeSearch', view: tree.id, text: '' });
            }}
          />
        </form>
      )}
      <TreeChildren view={tree.id} parent={null} depth={0} />
    </Section>
  );
}

function useChildren(view: string, parent: string | null, enabled: boolean) {
  const version = useZohoStore((s) => s.treeVersion[treeVersionKey(view, parent)] ?? 0);
  // A change to the whole view reloads every level.
  const rootVersion = useZohoStore((s) =>
    parent ? (s.treeVersion[treeVersionKey(view, null)] ?? 0) : 0,
  );
  const connected = useZohoStore((s) => s.connected);
  const [state, setState] = useState<{ nodes: ZohoTreeNode[] | null; error: string | null }>({
    nodes: null,
    error: null,
  });
  useEffect(() => {
    if (!enabled || !connected) return;
    let live = true;
    treeChildren(view, parent ?? '')
      .then((nodes) => live && setState({ nodes, error: null }))
      .catch(
        (error: unknown) => live && setState((s) => ({ nodes: s.nodes, error: errorText(error) })),
      );
    return () => {
      live = false;
    };
  }, [view, parent, enabled, connected, version, rootVersion]);
  return state;
}

function TreeChildren({
  view,
  parent,
  depth,
}: {
  view: string;
  parent: string | null;
  depth: number;
}) {
  const { nodes, error } = useChildren(view, parent, true);
  if (error && !nodes)
    return (
      <p className="px-3 py-1 text-2xs text-danger" style={{ paddingLeft: 12 + depth * 12 }}>
        {error}
      </p>
    );
  if (!nodes)
    return (
      <div className="flex h-6 items-center" style={{ paddingLeft: 12 + depth * 12 }}>
        <Loader2 className="size-3 animate-spin text-fg-subtle" />
      </div>
    );
  if (!nodes.length && depth === 0)
    return <p className="px-3 py-2 text-2xs text-fg-subtle">Nothing to show.</p>;
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? view : undefined}>
      {nodes.map((node) => (
        <TreeNode key={node.id} view={view} node={node} depth={depth} />
      ))}
    </ul>
  );
}

function TreeNode({ view, node, depth }: { view: string; node: ZohoTreeNode; depth: number }) {
  const contributes = useZohoStore((s) => s.contributes);
  const [open, setOpen] = useState(false);
  const toggle = useCallback(
    (next: boolean) => {
      setOpen(next);
      sendZoho({ t: 'treeToggle', view, id: node.id, expanded: next });
    },
    [view, node.id],
  );
  // The extension asked to expand this node (reveal).
  useEffect(
    () =>
      useZohoStore.subscribe((s) => {
        if (!(s.expandRequests[view] ?? []).includes(node.id)) return;
        s.consumeExpand(view, node.id);
        toggle(true);
      }),
    [view, node.id, toggle],
  );

  const menu = (contributes?.menus.viewItemContext ?? []).filter((m) =>
    evaluateWhen(m.when, { view, viewItem: node.contextValue }),
  );
  const activate = () => {
    if (node.hasChildren) toggle(!open);
    if (node.runnable) sendZoho({ t: 'treeInvoke', view, id: node.id });
  };
  const row = (
    <button
      type="button"
      onClick={activate}
      title={node.tooltip ?? node.path ?? node.label}
      className="flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs text-fg hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
      style={{ paddingLeft: 8 + depth * 12 }}
    >
      {node.hasChildren ? (
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-fg-subtle transition-transform',
            open && 'rotate-90',
          )}
        />
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      <Codicon
        name={node.icon}
        fallback={node.hasChildren ? 'folder' : 'file'}
        className="size-3.5 shrink-0 text-fg-muted"
      />
      <span className="truncate">{node.label}</span>
      {node.description && (
        <span className="truncate text-2xs text-fg-subtle">{node.description}</span>
      )}
    </button>
  );
  return (
    <li role="treeitem" aria-expanded={node.hasChildren ? open : undefined} aria-selected={false}>
      {menu.length ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuLabel>{node.label}</ContextMenuLabel>
            {menu.map((m) => {
              return (
                <ContextMenuItem
                  key={m.command}
                  onSelect={() =>
                    sendZoho({ t: 'command', command: m.command, node: { view, id: node.id } })
                  }
                >
                  <Codicon name={commandIcon(m.command)} />
                  {commandTitle(m.command)}
                </ContextMenuItem>
              );
            })}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        row
      )}
      {open && node.hasChildren && <TreeChildren view={view} parent={node.id} depth={depth + 1} />}
    </li>
  );
}

// ── Tasks (tasks.json of the projects, like VS Code's Run Task) ─────────────

function TasksSection() {
  const [tasks, setTasks] = useState<{ label: string; projectPath?: string }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setTasks(await fetchZohoTasks());
    } catch (error) {
      notify('error', 'Could not list the tasks', { description: errorText(error) });
    } finally {
      setLoading(false);
    }
  }, []);
  return (
    <Section
      title="Tasks"
      defaultOpen={false}
      onOpen={() => {
        if (tasks === null) void load();
      }}
      actions={
        <Tooltip content="Reload the tasks">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Reload the tasks"
            onClick={() => void load()}
            loading={loading}
          >
            <RefreshCw />
          </Button>
        </Tooltip>
      }
    >
      <TasksList tasks={tasks} />
    </Section>
  );
}

function TasksList({ tasks }: { tasks: { label: string; projectPath?: string }[] | null }) {
  if (!tasks) return <p className="px-3 py-1 text-2xs text-fg-subtle">Loading…</p>;
  if (!tasks.length)
    return <p className="px-3 py-2 text-2xs text-fg-subtle">No tasks in the projects.</p>;
  return (
    <ul aria-label="Tasks" className="pb-1">
      {tasks.map((task) => (
        <li key={`${task.projectPath ?? ''}\n${task.label}`}>
          <button
            type="button"
            className="flex h-6 w-full items-center gap-1.5 px-3 text-left text-xs text-fg hover:bg-surface-hover"
            title={task.projectPath}
            onClick={() => {
              useDockStore.getState().setTerminalOpen(true);
              runZohoTask(task.label, task.projectPath).catch((error: unknown) =>
                notify('error', `Could not run ${task.label}`, { description: errorText(error) }),
              );
            }}
          >
            <TerminalSquare className="size-3.5 shrink-0 text-fg-muted" />
            <span className="truncate">{task.label}</span>
            {task.projectPath && (
              <span className="truncate text-2xs text-fg-subtle">
                {task.projectPath.split(/[\\/]/).pop()}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
