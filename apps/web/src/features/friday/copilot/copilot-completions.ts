import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { getIndentUnit, indentUnit } from '@codemirror/language';
import { copilotComplete, copilotEvent } from '@/api/copilot';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import { useCopilotStore } from './copilot-store';

/** A suggestion shown as grey text after the cursor. */
interface Ghost {
  /** Where the suggestion goes, and the end of the text it replaces. */
  from: number;
  to: number;
  text: string;
  uuid: string | null;
}

const setGhost = StateEffect.define<Ghost | null>();

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    // Any edit or cursor move drops the suggestion; a new one is asked for.
    return tr.docChanged || tr.selection ? null : value;
  },
});

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: GhostWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-copilot-ghost';
    span.textContent = this.text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  override ignoreEvent() {
    return true;
  }
}

const ghostDecorations = EditorView.decorations.compute([ghostField], (state): DecorationSet => {
  const ghost = state.field(ghostField);
  if (!ghost) return Decoration.none;
  return Decoration.set([
    Decoration.widget({ widget: new GhostWidget(ghost.text), side: 1 }).range(ghost.from),
  ]);
});

let version = 0;

/** The file on screen, as Copilot needs it. */
function activeFile() {
  const target = selectFridayTarget(useEdithStore.getState());
  const key = keyOf(target);
  const f = useFridayStore.getState();
  const id = key ? f.active[key] : null;
  const buffer = id ? f.buffers[id] : undefined;
  if (!target || !buffer || buffer.binary) return null;
  return { target, path: buffer.path };
}

function signedIn() {
  const auth = useCopilotStore.getState().status?.auth;
  // Unknown until the Extensions card or a first request has checked.
  return auth !== 'NotSignedIn' && auth !== 'NotAuthorized';
}

async function request(view: EditorView, invoked: boolean, signal: AbortSignal) {
  const file = activeFile();
  if (!file || !signedIn()) return;
  const state = view.state;
  const sel = state.selection.main;
  if (!sel.empty) return;
  const head = sel.head;
  const line = state.doc.lineAt(head);
  const result = await copilotComplete(
    {
      repoId: file.target.repoId,
      ...(file.target.worktree ? { worktree: file.target.worktree } : {}),
      path: file.path,
      text: state.doc.toString(),
      version: ++version,
      position: { line: line.number - 1, character: head - line.from },
      // Copilot indents by this much, so it must match the editor's indent unit.
      tabSize: Math.max(1, Math.min(16, getIndentUnit(state))),
      insertSpaces: !state.facet(indentUnit).includes('\t'),
      invoked,
    },
    signal,
  ).catch(() => null);
  if (!result || signal.aborted || view.state !== state) return;
  const item = result.items[0];
  if (!item) return;
  const toOffset = (p: { line: number; character: number }) => {
    if (p.line >= state.doc.lines) return state.doc.length;
    const l = state.doc.line(p.line + 1);
    return Math.min(l.to, l.from + p.character);
  };
  const from = toOffset(item.range.start);
  const to = Math.max(head, toOffset(item.range.end));
  const insert = item.insertText.replace(/\r\n/g, '\n');
  // Copilot's range may start before the cursor: drop what is already typed.
  const typed = state.sliceDoc(from, head);
  if (!insert.startsWith(typed)) return;
  const text = insert.slice(typed.length);
  if (!text.trim()) return;
  view.dispatch({ effects: setGhost.of({ from: head, to, text, uuid: item.uuid }) });
  if (item.uuid) void copilotEvent(item.uuid, 'shown').catch(() => {});
}

function accept(view: EditorView): boolean {
  const ghost = view.state.field(ghostField, false);
  if (!ghost) return false;
  view.dispatch({
    changes: { from: ghost.from, to: ghost.to, insert: ghost.text },
    selection: { anchor: ghost.from + ghost.text.length },
    effects: setGhost.of(null),
    userEvent: 'input.complete',
    scrollIntoView: true,
  });
  if (ghost.uuid) void copilotEvent(ghost.uuid, 'accepted').catch(() => {});
  return true;
}

/** Copilot's grey-text suggestions. `auto`: ask while typing (else only on Alt+\). */
export function copilotCompletions(options: { auto: boolean }): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined;
      abort: AbortController | null = null;
      constructor(readonly view: EditorView) {}
      update(update: ViewUpdate) {
        const typed = update.transactions.some(
          (tr) =>
            (tr.isUserEvent('input') && !tr.isUserEvent('input.complete')) ||
            tr.isUserEvent('delete.backward'),
        );
        if (update.docChanged || update.selectionSet) this.cancel();
        if (typed && options.auto) this.schedule(false, 120);
      }
      schedule(invoked: boolean, delay: number) {
        this.cancel();
        this.timer = setTimeout(() => {
          const abort = new AbortController();
          this.abort = abort;
          void request(this.view, invoked, abort.signal);
        }, delay);
      }
      cancel() {
        clearTimeout(this.timer);
        this.abort?.abort();
        this.abort = null;
      }
      destroy() {
        this.cancel();
      }
    },
  );
  return [
    ghostField,
    ghostDecorations,
    plugin,
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: accept },
        {
          key: 'Escape',
          run: (view) => {
            if (!view.state.field(ghostField, false)) return false;
            view.dispatch({ effects: setGhost.of(null) });
            return true;
          },
        },
      ]),
    ),
    // Alt+\ asks for a suggestion. Matched by key position: on macOS Option+\ types «.
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.code !== 'Backslash' || !event.altKey || event.metaKey || event.ctrlKey)
          return false;
        event.preventDefault();
        view.plugin(plugin)?.schedule(true, 0);
        return true;
      },
    }),
    EditorView.theme({
      '.cm-copilot-ghost': {
        color: 'var(--fg-subtle)',
        opacity: '0.75',
        fontStyle: 'italic',
        whiteSpace: 'pre',
        pointerEvents: 'none',
      },
    }),
  ];
}
