import { variablesIn, type KarenRequestDraft } from '@jarvis/shared';
import {
  ClipboardPaste,
  Copy,
  CopyPlus,
  Ellipsis,
  Plus,
  Save,
  Send,
  Terminal,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { resolveKarenRequest } from '@/api/karen';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { usePanelWidth } from '@/hooks/use-panel-width';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, modKeyLabel } from '@/lib/utils';
import { CurlImportDialog } from './curl-import-dialog';
import { isDirty, selectActiveTab, useKarenStore, type RequestTab } from './karen-store';
import { KeyValueTable } from './key-value-table';
import { paramsFromUrl, toCurl, urlWithParams, METHOD_CLASS } from './model';
import { AuthPanel, BodyPanel, MethodSelect, SettingsPanel, TestsPanel } from './request-panels';
import { ResponsePane } from './response-pane';
import { SaveRequestDialog } from './save-request-dialog';
import { useVariableNames } from './use-variable-names';
import { VariableText } from './variable-text';

export function RequestsView() {
  const tabs = useKarenStore((s) => s.tabs);
  const active = useKarenStore(selectActiveTab);
  const newTab = useKarenStore((s) => s.newTab);
  const [importing, setImporting] = useState(false);

  // ⌘↵ sends and ⌘S saves the active tab, wherever the focus is in the view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return;
      const store = useKarenStore.getState();
      const tab = selectActiveTab(store);
      if (!tab) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void store.send(tab.id);
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveTab(tab.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <TabBar onImport={() => setImporting(true)} />
      {active ? (
        <RequestEditor key={active.id} tab={active} onImport={() => setImporting(true)} />
      ) : (
        <EmptyState
          size="lg"
          icon={Send}
          title={tabs.length === 0 ? 'No request open' : 'Pick a tab'}
          description="Create a request, open one from a collection in the sidebar, or paste a cURL command."
          actions={
            <>
              <Button variant="primary" onClick={() => newTab()}>
                <Plus /> New request
              </Button>
              <Button onClick={() => setImporting(true)}>
                <ClipboardPaste /> Import cURL
              </Button>
            </>
          }
        />
      )}
      <CurlImportDialog open={importing} onOpenChange={setImporting} />
      <SaveRequestDialog />
    </div>
  );
}

async function saveTab(id: string) {
  try {
    if (await useKarenStore.getState().save(id)) notify('success', 'Request saved');
  } catch (error) {
    notify('error', 'Could not save', { description: errorMessage(error) });
  }
}

function TabBar({ onImport }: { onImport: () => void }) {
  const tabs = useKarenStore((s) => s.tabs);
  const activeId = useKarenStore((s) => s.activeTabId);
  const setActive = useKarenStore((s) => s.setActive);
  const closeTab = useKarenStore((s) => s.closeTab);
  const newTab = useKarenStore((s) => s.newTab);
  const [closing, setClosing] = useState<RequestTab | null>(null);

  const close = (tab: RequestTab) => (isDirty(tab) ? setClosing(tab) : closeTab(tab.id));

  return (
    <div
      className="flex h-9 shrink-0 items-stretch border-b border-border bg-surface"
      role="tablist"
      aria-label="Open requests"
    >
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const dirty = isDirty(tab);
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onClick={() => setActive(tab.id)}
              onKeyDown={(e) => e.key === 'Enter' && setActive(tab.id)}
              onAuxClick={(e) => e.button === 1 && close(tab)}
              title={tab.draft.url || tab.draft.name}
              className={cn(
                'group flex max-w-56 min-w-28 shrink-0 cursor-pointer items-center gap-1.5 border-r border-border px-2.5 text-xs',
                active ? 'bg-bg text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              <span
                className={cn(
                  'font-mono text-[10px] font-semibold',
                  METHOD_CLASS[tab.draft.method],
                )}
              >
                {tab.draft.method}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {tab.draft.name || 'Untitled request'}
              </span>
              {tab.sending && (
                <span
                  className="size-1.5 animate-pulse rounded-full bg-accent"
                  aria-label="Sending"
                />
              )}
              <button
                type="button"
                aria-label={`Close ${tab.draft.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  close(tab);
                }}
                className="relative flex size-4 items-center justify-center rounded text-fg-subtle hover:bg-surface-active hover:text-fg"
              >
                {dirty && (
                  <span
                    className="absolute size-1.5 rounded-full bg-fg-muted group-hover:hidden"
                    aria-label="Unsaved changes"
                  />
                )}
                <X className={cn('size-3', dirty && 'invisible group-hover:visible')} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="flex shrink-0 items-center gap-0.5 px-1">
        <Tooltip content="New request">
          <Button variant="ghost" size="icon-xs" aria-label="New request" onClick={() => newTab()}>
            <Plus />
          </Button>
        </Tooltip>
        <Tooltip content="Import cURL">
          <Button variant="ghost" size="icon-xs" aria-label="Import cURL" onClick={onImport}>
            <ClipboardPaste />
          </Button>
        </Tooltip>
      </div>
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(o) => !o && setClosing(null)}
        title={`Close ${closing?.draft.name ?? ''} without saving?`}
        description="Your unsaved changes to this request will be lost."
        confirmLabel="Close without saving"
        destructive
        onConfirm={() => {
          if (closing) closeTab(closing.id);
        }}
      />
    </div>
  );
}

function RequestEditor({ tab, onImport }: { tab: RequestTab; onImport: () => void }) {
  const update = useKarenStore((s) => s.update);
  const send = useKarenStore((s) => s.send);
  const cancel = useKarenStore((s) => s.cancel);
  const newTab = useKarenStore((s) => s.newTab);
  const setSaveAs = useKarenStore((s) => s.setSaveAs);
  const environmentId = useKarenStore((s) => s.environmentId);
  const variables = useVariableNames();
  const [section, setSection] = useState('params');
  const split = usePanelWidth('karen.request', 300, 140, 900);
  const d = tab.draft;
  const patch = (fn: (draft: KarenRequestDraft) => KarenRequestDraft) => update(tab.id, fn);

  const undefinedVars = useMemo(() => {
    const text = JSON.stringify([d.url, d.headers, d.auth, d.body, d.params]);
    return variablesIn(text).filter((v) => !variables.has(v) && !v.startsWith('$'));
  }, [d, variables]);

  const copyCurl = async () => {
    try {
      const resolved = await resolveKarenRequest({ environmentId, request: d, reveal: true });
      await navigator.clipboard.writeText(toCurl(resolved));
      notify('success', 'Copied as cURL', {
        description: resolved.unresolved.length
          ? `Undefined: ${resolved.unresolved.map((v) => `{{${v}}}`).join(', ')}`
          : undefined,
      });
    } catch (error) {
      notify('error', 'Could not copy', { description: errorMessage(error) });
    }
  };

  const counts = {
    params: d.params.filter((p) => p.enabled && p.key).length,
    headers: d.headers.filter((h) => h.enabled && h.key).length,
    tests: d.tests.filter((t) => t.enabled).length,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-1.5 border-b border-border px-3 py-2">
        <input
          aria-label="Request name"
          value={d.name}
          onChange={(e) => patch((x) => ({ ...x, name: e.target.value }))}
          className="w-full max-w-xl rounded bg-transparent px-1 text-sm font-medium text-fg outline-none hover:bg-surface-hover focus:bg-surface-hover"
          maxLength={120}
        />
        <div className="flex items-center gap-2">
          <MethodSelect value={d.method} onChange={(method) => patch((x) => ({ ...x, method }))} />
          <div className="min-w-0 flex-1 rounded-md border border-border bg-surface focus-within:ring-2 focus-within:ring-ring">
            <VariableText
              autoFocus={!d.url}
              ariaLabel="Request URL"
              value={d.url}
              placeholder="https://api.example.com/v1/users or {{baseUrl}}/users"
              variables={variables}
              className="h-8"
              onChange={(url) =>
                patch((x) => ({ ...x, url, params: paramsFromUrl(url, x.params) }))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                  e.preventDefault();
                  void send(tab.id);
                }
              }}
            />
          </div>
          {tab.sending ? (
            <Button onClick={() => void cancel(tab.id)}>
              <X /> Cancel
            </Button>
          ) : (
            <Tooltip content="Send" shortcut={[modKeyLabel, 'Enter']}>
              <Button variant="primary" onClick={() => void send(tab.id)} disabled={!d.url.trim()}>
                <Send /> Send
              </Button>
            </Tooltip>
          )}
          <Tooltip
            content={tab.savedId ? 'Save' : 'Save to a collection'}
            shortcut={[modKeyLabel, 'S']}
          >
            <Button aria-label="Save request" onClick={() => void saveTab(tab.id)}>
              <Save />
              {tab.savedId ? 'Save' : 'Save…'}
            </Button>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More request actions">
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void copyCurl()}>
                <Terminal /> Copy as cURL
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onImport}>
                <ClipboardPaste /> Import cURL…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => newTab({ ...d, name: `${d.name} copy`.slice(0, 120) })}
              >
                <CopyPlus /> Duplicate in a new tab
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSaveAs(tab.id)}>
                <Copy /> Save as…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {undefinedVars.length > 0 && (
          <p className="text-2xs text-danger">
            Undefined {undefinedVars.length === 1 ? 'variable' : 'variables'}:{' '}
            <span className="font-mono">{undefinedVars.map((v) => `{{${v}}}`).join(', ')}</span>.
            Define {undefinedVars.length === 1 ? 'it' : 'them'} in the active environment or the
            globals.
          </p>
        )}
      </div>

      <Tabs
        value={section}
        onValueChange={setSection}
        className="flex shrink-0 flex-col overflow-hidden"
        style={{ height: split.width }}
      >
        <TabsList aria-label="Request parts">
          <TabsTrigger value="params">
            Params {counts.params > 0 && <Count n={counts.params} />}
          </TabsTrigger>
          <TabsTrigger value="headers">
            Headers {counts.headers > 0 && <Count n={counts.headers} />}
          </TabsTrigger>
          <TabsTrigger value="auth">
            Auth {d.auth.type !== 'none' && <span className="size-1.5 rounded-full bg-accent" />}
          </TabsTrigger>
          <TabsTrigger value="body">
            Body {d.body.mode !== 'none' && <span className="size-1.5 rounded-full bg-accent" />}
          </TabsTrigger>
          <TabsTrigger value="tests">
            Checks {counts.tests > 0 && <Count n={counts.tests} />}
          </TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="params" className="min-h-0 flex-1 overflow-auto">
          <KeyValueTable
            label="Query params"
            rows={d.params}
            variables={variables}
            onChange={(params) =>
              patch((x) => ({ ...x, params, url: urlWithParams(x.url, params) }))
            }
          />
        </TabsContent>
        <TabsContent value="headers" className="min-h-0 flex-1 overflow-auto">
          <KeyValueTable
            label="Headers"
            rows={d.headers}
            variables={variables}
            keyPlaceholder="Header"
            onChange={(headers) => patch((x) => ({ ...x, headers }))}
          />
          <p className="px-3 py-2 text-2xs text-fg-subtle">
            Auth, body type and User-Agent headers are added when sent unless you set them here.
          </p>
        </TabsContent>
        <TabsContent value="auth" className="min-h-0 flex-1 overflow-auto">
          <AuthPanel auth={d.auth} patch={patch} variables={variables} />
        </TabsContent>
        <TabsContent value="body" className="min-h-0 flex-1">
          <BodyPanel body={d.body} method={d.method} patch={patch} variables={variables} />
        </TabsContent>
        <TabsContent value="tests" className="min-h-0 flex-1 overflow-auto">
          <TestsPanel tests={d.tests} patch={patch} />
        </TabsContent>
        <TabsContent value="settings" className="min-h-0 flex-1 overflow-auto">
          <SettingsPanel settings={d.settings} patch={patch} />
        </TabsContent>
      </Tabs>
      <ResizeHandle
        edge="bottom"
        width={split.width}
        min={split.min}
        max={split.max}
        onResize={split.setWidth}
        onReset={split.reset}
        label="Resize request and response"
        className="border-t border-border"
      />
      <section className="min-h-0 flex-1 bg-bg" aria-label="Response">
        <ResponsePane
          result={tab.result}
          sending={tab.sending !== null}
          error={tab.error}
          tests={d.tests}
          onCancel={() => void cancel(tab.id)}
        />
      </section>
    </div>
  );
}

function Count({ n }: { n: number }) {
  return <span className="rounded bg-surface-active px-1 text-[10px] text-fg-muted">{n}</span>;
}
