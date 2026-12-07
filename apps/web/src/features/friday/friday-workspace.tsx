import { FRIDAY_VIEWS, type FridayViewId } from '@jarvis/shared';
import { Minimize, MessageSquare, ScrollText, TerminalSquare } from 'lucide-react';
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { FRIDAY_VIEW_ICONS } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { OperationBanner } from '../edith/operation-banner';
import { RepoGate } from '../edith/repo-gate';
import { startClaudeBridge } from './claude/claude-bridge';
import { ClaudeReview } from './claude/claude-ui';
import { EditorPane } from './editor-pane';
import { ExplorerPanel } from './explorer-panel';
import { ExtensionsPanel } from './extensions/extensions-panel';
import { ChatActions } from './chat/chat-actions';
import { DockLayout, type DockPanel } from './layout/dock-layout';
import { useDockStore, type DockPanelId } from './layout/dock-store';
import { useModulePanels } from './modules/module-panels';
import { QuickOpen } from './quick-open';
import { SearchPanel } from './search-panel';
import { CompareDialog } from './ide/compare-dialog';
import { useIdeStore } from './ide/ide-store';
import { RecentFiles } from './ide/recent-files';
import { startIdeRuntime } from './ide/runtime';
import { shortcutHint } from './shortcuts';
import { SymbolPicker } from './symbol-picker';
import { useExtensionRuntime } from './extensions/use-extension-runtime';
import { TerminalActions } from './terminal/terminal-actions';
import { useDiskSync, useUnsavedGuard } from './use-editor-lifecycle';
import { useFridayShortcuts } from './use-friday-shortcuts';
import { DebugToolbar } from '../zoho/debug-toolbar';
import { JavaPopup } from '../zoho/java-popup';
import { BreakpointEditor } from '../debug/breakpoint-editor';
import { startDebugConnection } from '../debug/debug-client';
import { RunDebugPanel } from '../debug/run-debug-panel';
import { startDebugEditor } from '../zoho/debug-editor';
import { ZohoPanel } from '../zoho/zoho-panel';
import { useNames } from '@/lib/names';

// xterm loads only once the terminal is opened.
const TerminalPanel = lazy(() => import('./terminal/terminal-panel'));
const ChatPanel = lazy(() => import('./chat/chat-panel'));
const OutputPanel = lazy(() => import('../zoho/output-panel'));

const PANELS: Record<FridayViewId, ComponentType> = {
  explorer: ExplorerPanel,
  search: SearchPanel,
  extensions: ExtensionsPanel,
  zoho: ZohoPanel,
  debug: RunDebugPanel,
};

/** F.R.I.D.A.Y. — the code editor. Works on E.D.I.T.H.'s repositories. */
export function FridayWorkspace({ view }: { view: FridayViewId }) {
  return (
    <RepoGate module="friday">
      <FridayIde view={view} />
    </RepoGate>
  );
}

function FridayIde({ view }: { view: FridayViewId }) {
  useFridayShortcuts();
  useExtensionRuntime();
  useDiskSync();
  useUnsavedGuard();
  useEffect(() => startClaudeBridge(), []);
  useEffect(() => startIdeRuntime(), []);
  // The debugger works with Zoho Services on or off (breakpoints, JavaScript sessions).
  useEffect(() => startDebugConnection(), []);
  useEffect(() => startDebugEditor(), []);
  const zen = useIdeStore((s) => s.zen);
  const setZen = useIdeStore((s) => s.setZen);
  useEffect(() => {
    if (!zen) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc leaves Zen mode unless a dialog or menu is open to take it.
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="alertdialog"]')) return;
      setZen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zen, setZen]);
  const terminalOpen = useDockStore((s) => s.terminalOpen);
  const setTerminalOpen = useDockStore((s) => s.setTerminalOpen);
  const chatOpen = useDockStore((s) => s.chatOpen);
  const setChatOpen = useDockStore((s) => s.setChatOpen);
  const outputOpen = useDockStore((s) => s.outputOpen);
  const setOutputOpen = useDockStore((s) => s.setOutputOpen);
  const n = useNames();
  const Panel = PANELS[view];
  const Icon = FRIDAY_VIEW_ICONS[view];

  const modulePanels = useModulePanels();
  const panels: Partial<Record<DockPanelId, DockPanel>> = {
    ...modulePanels,
    side: {
      title: (() => {
        const def = FRIDAY_VIEWS.find((v) => v.id === view);
        return def ? (n.stark ? def.starkLabel : def.label) : view;
      })(),
      icon: Icon,
      content: (
        <div className="flex h-full flex-col">
          <Panel />
        </div>
      ),
    },
  };
  const loading = (
    <div className="flex h-full items-center justify-center bg-bg">
      <Spinner className="size-4" />
    </div>
  );
  if (chatOpen) {
    panels.chat = {
      title: 'Chat',
      icon: MessageSquare,
      actions: <ChatActions />,
      onClose: () => setChatOpen(false),
      content: (
        <Suspense fallback={loading}>
          <ChatPanel />
        </Suspense>
      ),
    };
  }
  if (terminalOpen) {
    panels.terminal = {
      title: 'Terminal',
      icon: TerminalSquare,
      actions: <TerminalActions />,
      onClose: () => setTerminalOpen(false),
      content: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center bg-bg">
              <Spinner className="size-4" />
            </div>
          }
        >
          <TerminalPanel />
        </Suspense>
      ),
    };
  }

  if (outputOpen) {
    panels.output = {
      title: 'Output',
      icon: ScrollText,
      onClose: () => setOutputOpen(false),
      content: <Suspense fallback={loading}>{<OutputPanel />}</Suspense>,
    };
  }

  return (
    <div className="flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        <Icon /> {n.module('friday')}: {view}
      </h1>
      <OperationBanner />
      <DockLayout panels={panels}>
        {/* Zen mode lifts the same editor (one CodeMirror view) above everything else. */}
        <div
          className={cn(
            'relative flex min-h-0 flex-1 flex-col',
            zen && 'fixed inset-0 z-40 bg-bg px-[max(0px,calc((100vw-72rem)/2))]',
          )}
          data-zen={zen || undefined}
        >
          <EditorPane />
          <DebugToolbar />
          {zen && (
            <Button
              size="xs"
              variant="secondary"
              className="absolute right-3 bottom-8 z-10 opacity-60 hover:opacity-100"
              onClick={() => setZen(false)}
            >
              <Minimize /> Exit Zen ({shortcutHint('toggleZen')} or Esc)
            </Button>
          )}
        </div>
      </DockLayout>
      <QuickOpen />
      <JavaPopup />
      <BreakpointEditor />
      <SymbolPicker />
      <RecentFiles />
      <CompareDialog />
      <ClaudeReview />
    </div>
  );
}
