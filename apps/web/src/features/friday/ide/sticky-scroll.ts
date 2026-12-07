import { Facet, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { cachedSymbols, enclosingSymbols } from './scopes';

/* Sticky scroll (VS Code, JetBrains): the headers of the class and method the top
   of the editor is inside stay pinned above the text. Click one to jump to it. */

const MAX_LINES = 4;

/** The file path, so the outline knows the language for JSP and text outlines. */
export const bufferPathFacet = Facet.define<string, string>({
  combine: (values) => values[0] ?? '',
});

class StickyScroll {
  dom: HTMLDivElement;
  private shown = '';
  private frame = 0;

  constructor(private view: EditorView) {
    this.dom = document.createElement('div');
    this.dom.className = 'cm-sticky-scroll';
    this.dom.setAttribute('aria-label', 'Enclosing scopes');
    view.dom.appendChild(this.dom);
    this.onScroll = this.onScroll.bind(this);
    view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
    this.schedule();
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.geometryChanged) this.schedule();
  }

  private onScroll() {
    this.schedule();
  }

  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render() {
    const view = this.view;
    const { state } = view;
    const scrollTop = view.scrollDOM.scrollTop;
    if (scrollTop <= 1) return this.show([]);
    const symbols = cachedSymbols(state, state.facet(bufferPathFacet));
    if (!symbols.length) return this.show([]);
    // The first fully visible line, below however many headers are pinned.
    const lineHeight = view.defaultLineHeight;
    let chain = this.chainAt(scrollTop, symbols);
    chain = this.chainAt(scrollTop + Math.min(chain.length, MAX_LINES) * lineHeight, symbols);
    this.show(chain.slice(-MAX_LINES));
  }

  private chainAt(height: number, symbols: ReturnType<typeof cachedSymbols>) {
    const block = this.view.lineBlockAtHeight(height - this.view.documentPadding.top);
    const topLine = this.view.state.doc.lineAt(block.from).number;
    // Headers already on screen need no pin.
    return enclosingSymbols(this.view.state, symbols, block.from).filter((s) => s.line < topLine);
  }

  private show(lines: { line: number; from: number }[]) {
    const key = lines.map((l) => l.line).join(',');
    if (key === this.shown) return;
    this.shown = key;
    this.dom.replaceChildren();
    this.dom.style.display = lines.length ? '' : 'none';
    if (!lines.length) return;
    const view = this.view;
    const gutterWidth =
      view.contentDOM.getBoundingClientRect().left - view.dom.getBoundingClientRect().left;
    this.dom.style.top = `${view.scrollDOM.offsetTop}px`;
    for (const { line } of lines) {
      const text = view.state.doc.line(line).text;
      const row = document.createElement('div');
      row.className = 'cm-sticky-line';
      const num = document.createElement('span');
      num.className = 'cm-sticky-number';
      num.style.width = `${Math.max(0, gutterWidth - 8)}px`;
      num.textContent = String(line);
      const code = document.createElement('span');
      code.className = 'cm-sticky-text';
      code.textContent = text;
      row.append(num, code);
      row.title = `Go to line ${line}`;
      row.onmousedown = (e) => {
        e.preventDefault();
        const pos = view.state.doc.line(line).from;
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: 'start' }),
        });
        view.focus();
      };
      this.dom.append(row);
    }
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
    this.dom.remove();
  }
}

export function stickyScrollView(): Extension {
  return [
    ViewPlugin.fromClass(StickyScroll),
    EditorView.baseTheme({
      '.cm-sticky-scroll': {
        position: 'absolute',
        left: '0',
        right: '0',
        zIndex: '5',
        background: 'var(--bg, #0d1117)',
        borderBottom: '1px solid var(--border, #30363d)',
        boxShadow: '0 3px 6px -3px rgb(0 0 0 / 0.35)',
        fontFamily: 'var(--font-mono)',
        cursor: 'pointer',
      },
      '.cm-sticky-line': {
        display: 'flex',
        whiteSpace: 'pre',
        overflow: 'hidden',
        lineHeight: 'var(--line-height, 1.5)',
      },
      '.cm-sticky-line:hover': { background: 'var(--surface-hover, #21262d)' },
      '.cm-sticky-number': {
        flexShrink: '0',
        paddingRight: '8px',
        textAlign: 'right',
        color: 'var(--fg-subtle, #6e7681)',
        boxSizing: 'content-box',
      },
      '.cm-sticky-text': { paddingLeft: '6px', color: 'var(--fg, #c9d1d9)', overflow: 'hidden' },
    }),
  ];
}
