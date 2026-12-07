import type { Diagnostic } from '@codemirror/lint';
import { ensureSyntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/*
 * Syntax errors for files no language server checks: JSON (the parser's own message),
 * XML (well-formedness, as the browser's XML parser reports it) and every language with
 * a Lezer grammar (JavaScript/TypeScript, CSS, Python, Java, Go, Rust, C/C++, PHP, YAML…),
 * from the error nodes of its syntax tree. Java files the language server checks get
 * its errors instead (see `problems.ts`).
 */

const MAX_DIAGNOSTICS = 100;
const MAX_CHARS = 2_000_000;

const ext = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
const base = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Files where JSON allows comments (VS Code's JSONC files). */
const JSONC =
  /(^|[\\/])(tsconfig[^/\\]*\.json|jsconfig[^/\\]*\.json|\.vscode[\\/].*\.json|devcontainer\.json|\.eslintrc\.json)$/i;

const XML_EXTS = new Set(['xml', 'xsd', 'xsl', 'xslt', 'wsdl', 'tld', 'xhtml', 'svg', 'fxml']);
const XML_NAMES = new Set(['.classpath', '.project', 'pom.xml', 'web.xml']);

/** Languages whose Lezer grammar marks syntax errors reliably. */
const TREE_EXTS = new Set([
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'mts',
  'cts',
  'tsx',
  'css',
  'scss',
  'less',
  'py',
  'java',
  'go',
  'rs',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'php',
  'yaml',
  'yml',
]);

export type SyntaxKind = 'json' | 'xml' | 'tree' | null;

export function syntaxKind(path: string): SyntaxKind {
  const e = ext(path);
  if (e === 'json') return JSONC.test(path) ? null : 'json';
  if (XML_EXTS.has(e) || XML_NAMES.has(base(path))) return 'xml';
  if (TREE_EXTS.has(e)) return 'tree';
  return null;
}

/**
 * A one-character range at `pos` that can be seen: parsers often report the end of a
 * line or of the file, where a mark would cover only a line break.
 */
export function visibleRange(text: string, pos: number): { from: number; to: number } {
  let from = Math.max(0, Math.min(pos, text.length));
  while (from > 0 && (from >= text.length || /\s/.test(text[from]!))) from--;
  return { from, to: Math.min(text.length, from + 1) };
}

/** The offset of a 1-based line and column, clamped to the document. */
function offsetOf(text: string, line: number, column: number): number {
  let pos = 0;
  for (let l = 1; l < line; l++) {
    const next = text.indexOf('\n', pos);
    if (next < 0) return text.length;
    pos = next + 1;
  }
  return Math.min(text.length, pos + Math.max(0, column - 1));
}

export function jsonDiagnostics(text: string): Diagnostic[] {
  if (!text.trim()) return [];
  try {
    JSON.parse(text);
    return [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let from = text.length;
    const at = /position (\d+)/.exec(message);
    const lc = /line (\d+) column (\d+)/.exec(message);
    if (lc) from = offsetOf(text, Number(lc[1]), Number(lc[2]));
    else if (at) from = Math.min(text.length, Number(at[1]));
    return [
      {
        ...visibleRange(text, from),
        severity: 'error',
        message: message.replace(/^JSON\.parse: /, ''),
        source: 'JSON',
      },
    ];
  }
}

export function xmlDiagnostics(text: string): Diagnostic[] {
  if (!text.trim() || typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const error = doc.getElementsByTagName('parsererror')[0];
  if (!error) return [];
  const raw = (error.textContent ?? 'Not well-formed XML').replace(/\s+/g, ' ').trim();
  // Chrome: "error on line 3 at column 7: …"; Firefox: "… Line Number 3, Column 7: …".
  const m = /line (\d+) at column (\d+)/i.exec(raw) ?? /Line Number (\d+), Column (\d+)/i.exec(raw);
  const from = m ? offsetOf(text, Number(m[1]), Number(m[2])) : 0;
  const message =
    /: (.+?)(?: Below is a rendering.*)?$/.exec(raw)?.[1]?.trim() ?? 'Not well-formed XML';
  return [
    {
      ...visibleRange(text, from),
      severity: 'error',
      message,
      source: 'XML',
    },
  ];
}

/** Error nodes of the syntax tree (the grammar recovered from a mistake there). */
export function treeDiagnostics(state: EditorState): Diagnostic[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 200);
  // Parsing has not finished: no errors rather than false ones at the cut.
  if (!tree || tree.length < state.doc.length) return [];
  const out: Diagnostic[] = [];
  tree.iterate({
    enter(node) {
      if (out.length >= MAX_DIAGNOSTICS) return false;
      if (!node.type.isError) return;
      let { from, to } = node;
      if (to <= from) {
        to = Math.min(state.doc.length, from + 1);
        if (to <= from) from = Math.max(0, to - 1);
      }
      const prev = out[out.length - 1];
      // Neighbouring error nodes are one mistake.
      if (prev && from <= prev.to + 1) {
        prev.to = Math.max(prev.to, to);
        return;
      }
      const found = state
        .sliceDoc(from, Math.min(to, from + 20))
        .split('\n')[0]
        ?.trim();
      out.push({
        from,
        to,
        severity: 'error',
        message: found ? `Syntax error at “${found}”` : 'Syntax error: something is missing here',
        source: 'Syntax',
      });
    },
  });
  return out;
}

/** Syntax problems of a file's text, or none for languages without a checker. */
export function syntaxDiagnostics(state: EditorState, path: string): Diagnostic[] {
  if (state.doc.length > MAX_CHARS) return [];
  switch (syntaxKind(path)) {
    case 'json':
      return jsonDiagnostics(state.doc.toString());
    case 'xml':
      return xmlDiagnostics(state.doc.toString());
    case 'tree':
      return treeDiagnostics(state);
    default:
      return [];
  }
}
