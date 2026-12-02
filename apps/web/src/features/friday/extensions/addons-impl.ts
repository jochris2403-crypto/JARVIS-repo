import { indentUnit, syntaxTree } from '@codemirror/language';
import { Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  highlightTrailingWhitespace,
  highlightWhitespace,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

/* Editor add-ons behind the Extensions view. Loaded only once one is enabled. */

// ── Bracket Pair Colorizer ──────────────────────────────────────────────────

const BRACKETS: Record<string, 1 | -1> = { '(': 1, '[': 1, '{': 1, ')': -1, ']': -1, '}': -1 };
const bracketMarks = [0, 1, 2].map((i) => Decoration.mark({ class: `cm-bracket-${i}` }));

function bracketDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { state } = view;
  const end = view.viewport.to;
  const tree = syntaxTree(state);
  let depth = 0;
  const mark = (pos: number, ch: string) => {
    const dir = BRACKETS[ch];
    if (!dir) return;
    if (dir < 0) depth = Math.max(0, depth - 1);
    if (pos >= view.viewport.from) builder.add(pos, pos + 1, bracketMarks[depth % 3]!);
    if (dir > 0) depth++;
  };
  if (tree.length >= end) {
    // Bracket tokens of the grammar: brackets inside strings and comments are not tokens.
    tree.iterate({
      to: end,
      enter: (node) => {
        if (node.to - node.from === 1 && BRACKETS[node.name]) mark(node.from, node.name);
      },
    });
  } else if (state.doc.length < 1_000_000) {
    const text = state.doc.sliceString(0, end);
    for (let i = 0; i < text.length; i++) if (BRACKETS[text[i]!]) mark(i, text[i]!);
  }
  return builder.finish();
}

const bracketColors: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = bracketDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          this.decorations = bracketDecorations(u.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    '.cm-bracket-0, .cm-bracket-0 > span': { color: 'var(--warning) !important' },
    '.cm-bracket-1, .cm-bracket-1 > span': {
      color: 'color-mix(in oklab, var(--accent) 70%, var(--danger)) !important',
    },
    '.cm-bracket-2, .cm-bracket-2 > span': { color: 'var(--accent) !important' },
  }),
];

// ── Indent Guides ───────────────────────────────────────────────────────────

function indentGuideDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { state } = view;
  const tabSize = state.tabSize;
  const unit = Math.max(1, state.facet(indentUnit).length || tabSize);
  const width = (text: string) => {
    let w = 0;
    for (const ch of text) {
      if (ch === ' ') w++;
      else if (ch === '\t') w += tabSize - (w % tabSize);
      else break;
    }
    return w;
  };
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      let indent = width(line.text);
      if (!line.text.trim()) {
        // A blank line takes the indentation of the next non-blank one.
        for (let n = line.number + 1; n <= Math.min(state.doc.lines, line.number + 50); n++) {
          const next = state.doc.line(n);
          if (next.text.trim()) {
            indent = width(next.text);
            break;
          }
        }
      }
      const levels = Math.floor(indent / unit);
      if (levels > 0) {
        builder.add(
          line.from,
          line.from,
          Decoration.line({
            attributes: {
              class: 'cm-indent-guides',
              style: `--guide-step: ${unit}ch; --guide-width: ${levels * unit}ch`,
            },
          }),
        );
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const indentGuides: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = indentGuideDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = indentGuideDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    '.cm-indent-guides': {
      backgroundImage:
        'repeating-linear-gradient(to right, color-mix(in oklab, var(--fg) 14%, transparent) 0 1px, transparent 1px var(--guide-step))',
      backgroundSize: 'var(--guide-width) 100%',
      backgroundRepeat: 'no-repeat',
      // Lines are padded 6px on the left (CodeMirror's default).
      backgroundPositionX: '6px',
    },
  }),
];

// ── TODO Highlight ──────────────────────────────────────────────────────────

const todoMatcher = new MatchDecorator({
  regexp: /\b(TODO|FIXME|HACK|BUG|XXX|NOTE)\b:?/g,
  decoration: (m) => Decoration.mark({ class: `cm-todo cm-todo-${m[1]!.toLowerCase()}` }),
});
const todoHighlight: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = todoMatcher.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = todoMatcher.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    '.cm-todo, .cm-todo > span': {
      color: 'var(--bg) !important',
      backgroundColor: 'var(--warning)',
      borderRadius: '2px',
      fontWeight: '600',
      fontStyle: 'normal !important',
      padding: '0 2px',
    },
    '.cm-todo-fixme, .cm-todo-bug, .cm-todo-hack': { backgroundColor: 'var(--danger)' },
    '.cm-todo-note': { backgroundColor: 'var(--accent)' },
  }),
];

// ── Color Preview ───────────────────────────────────────────────────────────

class Swatch extends WidgetType {
  constructor(readonly color: string) {
    super();
  }
  override eq(other: Swatch) {
    return other.color === this.color;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-color-swatch';
    el.style.backgroundColor = this.color;
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}
const colorMatcher = new MatchDecorator({
  regexp:
    /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?)\([^()\n]{3,60}\)/g,
  decoration: (m) =>
    CSS.supports('color', m[0]) ? Decoration.widget({ widget: new Swatch(m[0]), side: -1 }) : null,
});
const colorPreview: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = colorMatcher.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = colorMatcher.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    '.cm-color-swatch': {
      display: 'inline-block',
      width: '0.8em',
      height: '0.8em',
      marginRight: '3px',
      verticalAlign: 'middle',
      borderRadius: '2px',
      border: '1px solid color-mix(in oklab, var(--fg) 35%, transparent)',
    },
  }),
];

// ── The rest ────────────────────────────────────────────────────────────────

const whitespaceTheme = EditorView.theme({
  '.cm-trailingSpace': {
    backgroundColor: 'color-mix(in oklab, var(--danger) 30%, transparent)',
  },
});

export interface AddonContext {
  settings: (id: string) => Record<string, string | number | boolean>;
  /** Vim's :w. */
  save: () => void;
}

/** The CodeMirror extension for one enabled add-on. */
export async function addonExtension(id: string, ctx: AddonContext): Promise<Extension> {
  switch (id) {
    case 'copilot': {
      const { copilotCompletions } = await import('../copilot/copilot-completions');
      return copilotCompletions({ auto: ctx.settings(id).autoTrigger !== false });
    }
    case 'bracket-colors':
      return bracketColors;
    case 'indent-guides':
      return indentGuides;
    case 'todo-highlight':
      return todoHighlight;
    case 'color-preview':
      return colorPreview;
    case 'word-wrap':
      return EditorView.lineWrapping;
    case 'whitespace': {
      const s = ctx.settings(id);
      return [
        s.highlight ? [highlightTrailingWhitespace(), whitespaceTheme] : [],
        s.renderAll ? highlightWhitespace() : [],
      ];
    }
    case 'minimap': {
      const { showMinimap } = await import('@replit/codemirror-minimap');
      const displayText = ctx.settings(id).displayText === 'characters' ? 'characters' : 'blocks';
      return [
        showMinimap.compute(['doc'], () => ({
          create: () => ({ dom: document.createElement('div') }),
          displayText,
          showOverlay: 'always',
        })),
        EditorView.theme({
          '.cm-minimap-gutter': {
            borderLeft: '1px solid var(--border)',
            background: 'var(--surface)',
          },
          '.cm-minimap-overlay': {
            background: 'color-mix(in oklab, var(--fg) 10%, transparent) !important',
          },
        }),
      ];
    }
    case 'vim': {
      const { vim, Vim } = await import('@replit/codemirror-vim');
      Vim.defineEx('write', 'w', () => ctx.save());
      return Prec.highest(vim());
    }
    default:
      return [];
  }
}
