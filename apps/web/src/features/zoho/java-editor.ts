import { Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  hoverTooltip,
  keymap,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { isMac } from '@/lib/utils';
import { Markdown } from '../friday/chat/markdown';
import {
  findReferences,
  hoverText,
  isJavaPath,
  javaReady,
  openCallHierarchy,
  openDeclaration,
  openImplementation,
  openTypeDeclaration,
  openTypeHierarchy,
} from './java-nav';
import { activeAbsolutePath } from './zoho-editor';
import { debugPaused } from './debug-editor';
import { organizeImports, quickFix, renameSymbol } from './java-edit';

/*
 * Eclipse's Java editor gestures in F.R.I.D.A.Y.: ⌘-click (Ctrl-click) opens the
 * declaration, ⌘⌥-click the implementation; holding ⌘ underlines what can be followed;
 * hovering shows the Javadoc. Keys: F3, Alt+F3, Alt+Shift+F3, F4, Ctrl+Alt+H, ⌘⇧G.
 * Outside .java files (or before Java is ready) they fall through to the editor's own.
 */

const modHeld = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);
const inJava = () => isJavaPath(activeAbsolutePath());

/**
 * Whether Java's editor keys apply to a key event: in the editor, on a .java file, with
 * Java ready. Otherwise the keys keep their usual meaning (⌘⇧O go to symbol, F3 find next).
 */
export function javaKeysApply(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.cm-editor') && inJava() && javaReady();
}

/** Underlines the identifier under the pointer while ⌘ (Ctrl) is held. */
const linkHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    private x = 0;
    private y = 0;
    private held = false;

    constructor(readonly view: EditorView) {}

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.decorations = this.decorations.map(update.changes);
        this.shown = '';
      }
    }

    pointer(e: MouseEvent) {
      this.x = e.clientX;
      this.y = e.clientY;
      this.held = modHeld(e);
      this.refresh();
    }

    key(e: KeyboardEvent, down: boolean) {
      const held = down
        ? modHeld(e)
        : isMac
          ? e.metaKey && e.key !== 'Meta'
          : e.ctrlKey && e.key !== 'Control';
      if (held === this.held) return;
      this.held = held;
      this.refresh();
    }

    clear() {
      this.held = false;
      this.refresh();
    }

    private shown = '';

    refresh() {
      let next = Decoration.none;
      let shown = '';
      if (this.held && inJava() && javaReady()) {
        const pos = this.view.posAtCoords({ x: this.x, y: this.y });
        const word = pos === null ? null : this.view.state.wordAt(pos);
        if (word && /^[\w$]+$/.test(this.view.state.sliceDoc(word.from, word.to))) {
          const builder = new RangeSetBuilder<Decoration>();
          builder.add(word.from, word.to, Decoration.mark({ class: 'cm-java-link' }));
          next = builder.finish();
          shown = `${word.from}:${word.to}`;
        }
      }
      if (shown === this.shown) return;
      this.shown = shown;
      this.decorations = next;
      // Outside an update cycle: ask the view to redraw.
      queueMicrotask(() => {
        try {
          this.view.dispatch({});
        } catch {
          // The view is gone.
        }
      });
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      mousemove(e) {
        this.pointer(e);
      },
      mouseleave() {
        this.clear();
      },
      keydown(e) {
        this.key(e, true);
      },
      keyup(e) {
        this.key(e, false);
      },
    },
  },
);

const clickToFollow = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 || !modHeld(e) || e.shiftKey || !inJava()) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos === null) return false;
    // Not CodeMirror's "add a cursor": this click follows the link.
    e.preventDefault();
    void (e.altKey ? openImplementation(view, pos) : openDeclaration(view, pos));
    return true;
  },
});

/** Runs a Java command at the cursor when the file is Java; else lets the key through. */
const java =
  (command: (view: EditorView, pos: number) => Promise<void>) =>
  (view: EditorView): boolean => {
    if (!inJava() || !javaReady()) return false;
    void command(view, view.state.selection.main.head);
    return true;
  };

const javaKeys = keymap.of([
  { key: 'F3', run: java(openDeclaration) },
  { key: 'Alt-F3', run: java(openImplementation) },
  { key: 'Alt-Shift-F3', run: java(openTypeDeclaration) },
  { key: 'F4', run: java((v, p) => openTypeHierarchy(v, p)) },
  { key: 'Ctrl-Alt-h', run: java((v, p) => openCallHierarchy(v, p)) },
  { key: 'Mod-Shift-g', run: java(findReferences) },
  { key: 'Mod-Alt-r', run: java((v) => renameSymbol(v)) },
  { key: 'Alt-Shift-r', run: java((v) => renameSymbol(v)) },
  { key: 'Mod-1', run: java((v) => quickFix(v)) },
  { key: 'Mod-.', run: java((v) => quickFix(v)) },
  { key: 'Mod-Shift-o', run: java((v) => organizeImports(v)) },
]);

const javadoc = hoverTooltip(
  async (view, pos) => {
    // While paused, hovering shows values (debug-editor.ts) instead of Javadoc.
    if (!inJava() || !javaReady() || debugPaused()) return null;
    const word = view.state.wordAt(pos);
    if (!word) return null;
    const text = await hoverText(view, pos);
    if (!text) return null;
    return {
      pos: word.from,
      end: word.to,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.className =
          'cm-java-hover max-h-80 max-w-[36rem] overflow-auto px-3 py-2 text-xs text-fg';
        const root = createRoot(dom);
        root.render(createElement(Markdown, { text }));
        return { dom, destroy: () => queueMicrotask(() => root.unmount()) };
      },
    };
  },
  { hoverTime: 450 },
);

const theme = EditorView.baseTheme({
  '.cm-java-link': {
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    color: 'var(--color-accent, #4f9cf9)',
  },
});

/** The Java navigation every buffer carries (idle outside .java files). */
export function javaEditorExtensions(): Extension {
  return [Prec.highest([clickToFollow, javaKeys]), linkHighlighter, javadoc, theme];
}
