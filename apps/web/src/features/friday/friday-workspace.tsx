import { FRIDAY_VIEWS, getModule, type FridayViewId } from '@jarvis/shared';
import { MessageSquare, TerminalSquare } from 'lucide-react';
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { FRIDAY_VIEW_ICONS } from '@/app/modules';
import { Spinner } from '@/components/ui/spinner';
import { OperationBanner } from '../edith/operation-banner';
import { RepoGate } from '../edith/repo-gate';
import { startClaudeBridge } from './claude/claude-bridge';
import { ClaudeReview } from './claude/claude-ui';
import { EditorPane } from './editor-pane';
import { ExplorerPanel } from './explorer-panel';
import { ExtensionsPanel } from './extensions/extensions-panel';
import { ChatActions } from './chat/chat-actions';
import { DockLayout, type DockPanel } from './layout/dock-layout';
import { useDockStore } from './layout/dock-store';
import { QuickOpen } from './quick-open';
import { SearchPanel } from './search-panel';
import { SymbolPicker } from './symbol-picker';
import { useExtensionRuntime } from './extensions/use-extension-runtime';
import { TerminalActions } from './terminal/terminal-actions';
import { useDiskSync, useUnsavedGuard } from './use-editor-lifecycle';
import { useFridayShortcuts } from './use-friday-shortcuts';

// xterm loads only once the terminal is opened.
const TerminalPanel = lazy(() => import('./terminal/terminal-panel'));
const ChatPanel = lazy(() => import('./chat/chat-panel'));

const PANELS: Record<FridayViewId, ComponentType> = {
  explorer: ExplorerPanel,
  search: SearchPanel,
  extensions: ExtensionsPanel,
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
  const terminalOpen = useDockStore((s) => s.terminalOpen);
  const setTerminalOpen = useDockStore((s) => s.setTerminalOpen);
  const chatOpen = useDockStore((s) => s.chatOpen);
  const setChatOpen = useDockStore((s) => s.setChatOpen);
  const friday = getModule('friday');
  const Panel = PANELS[view];
  const Icon = FRIDAY_VIEW_ICONS[view];

  const panels: Partial<Record<'side' | 'chat' | 'terminal', DockPanel>> = {
    side: {
      title: FRIDAY_VIEWS.find((v) => v.id === view)?.label ?? view,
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
      title: 'Claude',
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

  return (
    <div className="flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        <Icon /> {friday.name}: {view}
      </h1>
      <OperationBanner />
      <DockLayout panels={panels}>
        <EditorPane />
      </DockLayout>
      <QuickOpen />
      <SymbolPicker />
      <ClaudeReview />
    </div>
  );
}
