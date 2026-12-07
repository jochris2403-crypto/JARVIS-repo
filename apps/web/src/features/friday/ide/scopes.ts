import { foldable, language, syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { documentSymbols, type DocSymbol } from '../editor/symbols';

const cache = new WeakMap<
  Text,
  { lang: unknown; tree: unknown; path: string; symbols: DocSymbol[] }
>();

/** The file's symbols, computed once per document version, language and parse. */
export function cachedSymbols(state: EditorState, path: string): DocSymbol[] {
  const lang = state.facet(language);
  // The parser may still be working through a large file: a later tree has more.
  const tree = syntaxTree(state);
  const hit = cache.get(state.doc);
  if (hit && hit.lang === lang && hit.tree === tree && hit.path === path) return hit.symbols;
  const symbols = documentSymbols(state, path);
  cache.set(state.doc, { lang, tree, path, symbols });
  return symbols;
}

const indentOf = (text: string) => /^\s*/.exec(text)![0].replace(/\t/g, '    ').length;

/**
 * Where a symbol's body ends: the grammar's fold range from its header (or one of the
 * next few lines, for signatures split over lines); for headings, the next heading of
 * the same or a higher level; otherwise the last line indented deeper than the header
 * (plus a closing bracket line at the header's indentation).
 */
export function scopeEnd(
  state: EditorState,
  symbol: DocSymbol,
  symbols: readonly DocSymbol[],
): number {
  const doc = state.doc;
  const header = doc.lineAt(symbol.from);
  if (symbol.kind === 'heading') {
    const next = symbols.find(
      (s) => s.line > symbol.line && s.kind === 'heading' && s.depth <= symbol.depth,
    );
    return next ? doc.line(next.line).from - 1 : doc.length;
  }
  // Follow a signature onto its next lines, but not past a finished statement, a blank
  // line or the next symbol: a field must not borrow the method below it.
  const starts = new Set(symbols.map((s) => s.line));
  for (let i = 0; i < 4 && header.number + i <= doc.lines; i++) {
    const line = doc.line(header.number + i);
    if (i > 0 && (!line.text.trim() || starts.has(line.number))) break;
    const range = foldable(state, line.from, line.to);
    if (range) return range.to;
    // A body opened without a fold range (no grammar): indentation decides below.
    if (/[{:]\s*$/.test(line.text)) break;
    // A statement that ended (a field): the scope is just that.
    if (/[;}]\s*$/.test(line.text)) return line.to;
  }
  const indent = indentOf(header.text);
  let end = header.to;
  for (let n = header.number + 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (!line.text.trim()) continue;
    if (indentOf(line.text) <= indent) {
      if (/^\s*[}\])]/.test(line.text)) end = line.to;
      break;
    }
    end = line.to;
  }
  return end;
}

/** The symbols whose bodies contain `pos`, outermost first: class › method. */
export function enclosingSymbols(
  state: EditorState,
  symbols: readonly DocSymbol[],
  pos: number,
): DocSymbol[] {
  const line = state.doc.lineAt(pos).number;
  const stack: DocSymbol[] = [];
  for (const s of symbols) {
    if (s.line > line) break;
    while (stack.length && stack[stack.length - 1]!.depth >= s.depth) stack.pop();
    stack.push(s);
  }
  const chain: DocSymbol[] = [];
  for (const s of stack) {
    // Once a scope has ended, everything nested in it has too.
    if (s.line !== line && scopeEnd(state, s, symbols) < pos) break;
    chain.push(s);
  }
  return chain;
}
