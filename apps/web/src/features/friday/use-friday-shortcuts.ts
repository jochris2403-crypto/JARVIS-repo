import { gotoLine, openSearchPanel } from '@codemirror/search';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { fridayViewPath } from '@/app/modules';
import { keyOf, selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { EditorView } from '@codemirror/view';
import { gotoConflict } from './editor/conflicts';
import { documentSymbols } from './editor/symbols';
import { formatView } from './extensions/format';
import { editorStates, getActiveView, useFridayStore } from './friday-store';
import { useDockStore } from './layout/dock-store';
import { addSelectionToChat } from './chat/chat-context';
import { toggleChatPanel } from './chat/chat-focus';
import {
  commandForEvent,
  javaCommandForEvent,
  type FridayCommand,
  type IdeCommand,
} from './shortcuts';
import { javaKeysApply } from '../zoho/java-editor';
import { runIdeCommand } from './ide/commands';
import { mentionSelection } from './claude/claude-bridge';
import { controllerOf, isInTerminal } from './terminal/terminal-io';
import {
  activeTerminalId,
  focusTerminal,
  openNewTerminal,
  runInTerminal,
} from './terminal/terminal-store';

function activeTabId(): string | null {
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  return key ? (useFridayStore.getState().active[key] ?? null) : null;
}

/** Commands that work while typing in a terminal; every other key belongs to the shell. */
const TERMINAL_COMMANDS = new Set<FridayCommand>(['toggleTerminal', 'newTerminal', 'toggleChat']);
/** On macOS ⌘ never reaches a shell, so these ⌘ shortcuts work from the terminal too. */
const TERMINAL_MAC_COMMANDS = new Set<FridayCommand>(['quickOpen', 'saveAll', 'searchFiles']);

/** Commands that make sense where a single file is edited without tabs (E.D.I.T.H.'s Conflicts view). */
const SINGLE_FILE_COMMANDS = new Set<FridayCommand>([
  'nextChange',
  'prevChange',
  'peekChange',
  'toggleBlame',
  'save',
  'find',
  'replace',
  'gotoLine',
  'nextConflict',
  'prevConflict',
  'goToSymbol',
  'nextMember',
  'prevMember',
  'formatDocument',
]);

export interface ShortcutScope {
  /** `ide`: every command. `file`: one buffer, no tabs, no IDE panels. */
  mode: 'ide' | 'file';
  /** The buffer the keys act on in `file` mode. */
  bufferId?: () => string | null;
}

/**
 * F.R.I.D.A.Y.'s keys, live only while the module is on screen. Listening in
 * the capture phase puts them ahead of the editor (whose macOS bindings use
 * Ctrl+H and Ctrl+F) and of the browser's own meaning (history, reload, address bar).
 */
export function useFridayShortcuts(scope: ShortcutScope = { mode: 'ide' }): void {
  const navigate = useNavigate();
  const { mode } = scope;
  const scopeRef = useRef(scope);
  useLayoutEffect(() => {
    scopeRef.current = scope;
  });

  useEffect(() => {
    const activeBufferId = () =>
      mode === 'file' ? (scopeRef.current.bufferId?.() ?? null) : activeTabId();
    const run = (command: FridayCommand) => {
      const store = useFridayStore.getState();
      const view = getActiveView();
      switch (command) {
        case 'quickOpen':
          store.setQuickOpen(true);
          return;
        case 'searchFiles': {
          const sel = view?.state.selection.main;
          const text = sel && !sel.empty ? view!.state.sliceDoc(sel.from, sel.to) : '';
          store.requestSearch(text.includes('\n') ? '' : text);
          void navigate(fridayViewPath('search'));
          return;
        }
        case 'find':
        case 'replace':
          if (!view || !activeBufferId()) return;
          view.focus();
          openSearchPanel(view);
          if (command === 'replace') {
            // The panel mounts during the dispatch above, so the field exists now:
            // focusing it synchronously means no typed key lands in the wrong box.
            const field = view.dom.querySelector<HTMLInputElement>(
              '.cm-search input[name=replace]',
            );
            field?.focus();
            field?.select();
          }
          return;
        case 'gotoLine':
          if (view && activeBufferId()) {
            view.focus();
            gotoLine(view);
          }
          return;
        case 'save': {
          const id = activeBufferId();
          if (id) void store.save(id);
          return;
        }
        case 'saveAll':
          void store.saveAll();
          return;
        case 'newFile':
          store.requestNewFile();
          void navigate(fridayViewPath('explorer'));
          return;
        case 'closeTab': {
          const id = activeBufferId();
          // A dirty tab asks first: the tab bar's close button opens that dialog.
          if (id && !store.close(id)) {
            document
              .querySelector<HTMLButtonElement>(`[role=tab][aria-selected=true] button`)
              ?.click();
          }
          return;
        }
        case 'nextTab':
        case 'prevTab': {
          const key = keyOf(selectFridayTarget(useEdithStore.getState()));
          const tabs = key ? (store.tabs[key] ?? []) : [];
          const id = activeBufferId();
          if (!tabs.length) return;
          const i = id ? tabs.indexOf(id) : -1;
          const next = tabs[(i + (command === 'nextTab' ? 1 : -1) + tabs.length) % tabs.length];
          if (next) store.setActive(next);
          return;
        }
        case 'goToSymbol': {
          const id = activeBufferId();
          if (view && id && view.state === editorStates.get(id)) store.setSymbolPicker(id);
          return;
        }
        case 'nextMember':
        case 'prevMember': {
          const id = activeBufferId();
          if (!view || !id) return;
          const symbols = documentSymbols(view.state, store.buffers[id]?.path ?? '');
          const line = view.state.doc.lineAt(view.state.selection.main.head).number;
          const target =
            command === 'nextMember'
              ? symbols.find((s) => s.line > line)
              : [...symbols].reverse().find((s) => s.line < line);
          if (!target) return;
          view.dispatch({
            selection: { anchor: target.from },
            effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
          });
          view.focus();
          return;
        }
        case 'formatDocument': {
          const id = activeBufferId();
          const buffer = id ? store.buffers[id] : undefined;
          if (view && buffer && view.state === editorStates.get(buffer.id)) {
            void formatView(view, buffer.path);
          }
          return;
        }
        case 'nextConflict':
        case 'prevConflict':
          if (view && activeBufferId()) gotoConflict(view, command === 'nextConflict' ? 1 : -1);
          return;
        case 'toggleTerminal': {
          // Closed: open and focus. Open elsewhere: focus. Focused: hide, back to the editor.
          const dock = useDockStore.getState();
          if (dock.terminalOpen && controllerOf(activeTerminalId())?.hasFocus()) {
            dock.setTerminalOpen(false);
            view?.focus();
          } else void focusTerminal();
          return;
        }
        case 'newTerminal':
          void openNewTerminal();
          return;
        case 'mentionClaude':
          mentionSelection();
          return;
        case 'toggleChat':
          toggleChatPanel();
          return;
        case 'addToChat':
          addSelectionToChat(view);
          return;
        case 'runSelection': {
          if (!view || !activeBufferId()) return;
          const sel = view.state.selection.main;
          const text = sel.empty
            ? view.state.doc.lineAt(sel.head).text
            : view.state.sliceDoc(sel.from, sel.to);
          if (text.trim()) void runInTerminal(text);
          return;
        }
        default:
          runIdeCommand(command as IdeCommand, (to) => void navigate(to));
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat && event.code !== 'F7') return;
      // Eclipse's Java keys (⌘⇧O organize imports…) belong to the Java editor.
      if (javaCommandForEvent(event) && javaKeysApply(event.target)) return;
      const command = commandForEvent(event);
      if (!command || (mode === 'file' && !SINGLE_FILE_COMMANDS.has(command))) return;
      if (
        isInTerminal(event.target) &&
        !TERMINAL_COMMANDS.has(command) &&
        !(event.metaKey && TERMINAL_MAC_COMMANDS.has(command))
      ) {
        return;
      }
      // Leave dialogs (other than quick open itself) alone.
      const dialog = document.querySelector('[role=dialog],[role=alertdialog]');
      if (dialog && command !== 'quickOpen') return;
      event.preventDefault();
      event.stopPropagation();
      run(command);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [navigate, mode]);
}
