import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

export type SymbolKind =
  | 'class'
  | 'interface'
  | 'enum'
  | 'type'
  | 'constructor'
  | 'method'
  | 'function'
  | 'field'
  | 'heading';

/** A class, method, function… in the open file, for the outline (⌘O) and member navigation. */
export interface DocSymbol {
  name: string;
  kind: SymbolKind;
  /** Position of the name, where the cursor goes. */
  from: number;
  /** 1-based line of the name. */
  line: number;
  /** Nesting: 0 for top level, 1 for a member of a class… */
  depth: number;
  /** Parameters, e.g. "(int a, String b)", collapsed to one line. */
  detail: string;
}

/**
 * Syntax node → kind, for the grammars CodeMirror ships (Java, JavaScript/TypeScript,
 * Python, Rust, Go, C/C++, PHP, Markdown).
 */
const NODE_KINDS: Record<string, SymbolKind> = {
  // Java
  ClassDeclaration: 'class',
  InterfaceDeclaration: 'interface',
  EnumDeclaration: 'enum',
  RecordDeclaration: 'class',
  AnnotationTypeDeclaration: 'interface',
  ConstructorDeclaration: 'constructor',
  MethodDeclaration: 'method',
  FieldDeclaration: 'field',
  // JavaScript / TypeScript (ClassDeclaration, MethodDeclaration… shared with Java/PHP)
  FunctionDeclaration: 'function',
  PropertyDeclaration: 'field',
  TypeAliasDeclaration: 'type',
  VariableDeclaration: 'function', // only when it holds a function, see below
  // Python
  ClassDefinition: 'class',
  FunctionDefinition: 'function', // also C/C++ and PHP
  // Rust
  StructItem: 'class',
  EnumItem: 'enum',
  TraitItem: 'interface',
  FunctionItem: 'function',
  // Go
  FunctionDecl: 'function',
  MethodDecl: 'method',
  TypeSpec: 'type',
  // C / C++
  ClassSpecifier: 'class',
  StructSpecifier: 'class',
  // Markdown
  ATXHeading1: 'heading',
  ATXHeading2: 'heading',
  ATXHeading3: 'heading',
  ATXHeading4: 'heading',
  ATXHeading5: 'heading',
  ATXHeading6: 'heading',
  SetextHeading1: 'heading',
  SetextHeading2: 'heading',
};

const NAME_NODES = new Set([
  'Definition',
  'VariableDefinition',
  'PropertyDefinition',
  'TypeDefinition',
  'VariableName',
  'BoundIdentifier',
  'TypeIdentifier',
  'DefName',
  'FieldName',
  'Name',
  'Identifier',
  'FieldIdentifier',
]);

/** Where the name hides one level down: Java fields, C functions, Go types. */
const NAME_WRAPPERS = new Set(['VariableDeclarator', 'FunctionDeclarator', 'TypeSpec']);
const PARAM_NODES = new Set(['FormalParameters', 'ParamList', 'Parameters', 'ParameterList']);
const FUNCTION_VALUES = new Set(['ArrowFunction', 'FunctionExpression']);
const CALLABLE: ReadonlySet<SymbolKind> = new Set(['method', 'function', 'constructor']);

function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}

function findName(node: SyntaxNode): SyntaxNode | null {
  const kids = children(node);
  // Go methods name the receiver first (DefName inside Parameters) and the method in FieldName.
  const direct = kids.find((c) => NAME_NODES.has(c.name));
  if (direct) return direct;
  for (const c of kids) {
    if (!NAME_WRAPPERS.has(c.name)) continue;
    const inner = children(c).find((g) => NAME_NODES.has(g.name));
    if (inner) return inner;
  }
  return null;
}

function findParams(node: SyntaxNode, after: number): SyntaxNode | null {
  for (const c of children(node)) {
    if (PARAM_NODES.has(c.name) && c.from >= after) return c;
    if (c.name === 'FunctionDeclarator' || FUNCTION_VALUES.has(c.name)) {
      const p = children(c).find((g) => PARAM_NODES.has(g.name));
      if (p) return p;
    }
  }
  return null;
}

const oneLine = (text: string, max = 80) => {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** Symbols from a parsed syntax tree, in document order. */
export function symbolsFromTree(
  tree: Tree,
  slice: (from: number, to: number) => string,
  lineAt: (pos: number) => number,
): DocSymbol[] {
  const out: DocSymbol[] = [];
  // Symbols whose range we are inside, for nesting and to skip locals.
  const stack: { to: number; kind: SymbolKind }[] = [];
  tree.iterate({
    enter: (ref) => {
      const kind = NODE_KINDS[ref.name];
      if (!kind) return;
      const node = ref.node;
      while (stack.length && stack[stack.length - 1]!.to <= node.from) stack.pop();
      const insideCallable = stack.some((s) => CALLABLE.has(s.kind));

      if (kind === 'heading') {
        const text = slice(node.from, node.to)
          .split('\n')[0]!
          .replace(/^#+\s*/, '')
          .replace(/\s#+\s*$/, '');
        const level = Number(ref.name.slice(-1));
        out.push({
          name: oneLine(text),
          kind,
          from: node.from,
          line: lineAt(node.from),
          depth: level - 1,
          detail: '',
        });
        return false;
      }
      // `const f = () => …` counts as a function, but not inside another function.
      if (ref.name === 'VariableDeclaration') {
        if (insideCallable || !children(node).some((c) => FUNCTION_VALUES.has(c.name))) return;
      }
      // C/C++ fields are methods when they declare a function.
      let finalKind = kind;
      if (
        ref.name === 'FieldDeclaration' &&
        children(node).some((c) => c.name === 'FunctionDeclarator')
      ) {
        finalKind = 'method';
      }
      if (finalKind === 'field' && insideCallable) return;
      if (ref.name === 'FunctionDefinition' && stack.some((s) => s.kind === 'class')) {
        finalKind = 'method'; // Python and PHP methods
      }
      const name = findName(node);
      if (!name) return;
      const params = CALLABLE.has(finalKind) ? findParams(node, name.to) : null;
      out.push({
        name: slice(name.from, name.to),
        kind: finalKind,
        from: name.from,
        line: lineAt(name.from),
        depth: stack.length,
        detail: params ? oneLine(slice(params.from, params.to)) : '',
      });
      stack.push({ to: node.to, kind: finalKind });
    },
  });
  return out;
}

const MODIFIERS =
  '(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|override|open|suspend|async|export|virtual|inline|transient|volatile)\\s+)*';
const CLASS_RE = new RegExp(
  `^\\s*(?:<%!\\s*)?${MODIFIERS}(class|interface|enum|record|object|struct|trait)\\s+([A-Za-z_$][\\w$]*)`,
);
// A return type, then name(…): Java, C#, Kotlin-less C-like languages, JSP declarations.
const METHOD_RE = new RegExp(
  `^\\s*(?:<%!\\s*)?${MODIFIERS}(?:<[^>]+>\\s+)?[\\w$.\\[\\]<>,?]+\\s+([A-Za-z_$][\\w$]*)\\s*(\\([^)]*\\)?)`,
);
const FUNCTION_RES: RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(\([^)]*\)?)/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)?)/,
  /^\s*(?:[\w\s]*\s)?fun\s+(?:<[^>]+>\s*)?([A-Za-z_]\w*)\s*(\([^)]*\)?)/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*(\([^)]*\)?)/,
  /^\s*sub\s+([A-Za-z_]\w*)()/,
];
const NOT_METHODS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'new',
  'else',
  'throw',
  'synchronized',
  'when',
  'try',
]);

/** A best-effort outline from text alone, for languages without a syntax tree (JSP, Groovy…). */
export function symbolsFromText(
  lines: readonly string[],
  lineStarts?: readonly number[],
): DocSymbol[] {
  const out: DocSymbol[] = [];
  let offset = 0;
  let braceDepth = 0;
  lines.forEach((text, i) => {
    const start = lineStarts?.[i] ?? offset;
    offset += text.length + 1;
    const trimmed = text.trim();
    const depth = Math.max(0, braceDepth);
    braceDepth += (text.match(/\{/g)?.length ?? 0) - (text.match(/\}/g)?.length ?? 0);
    if (!trimmed || /^(\/\/|\*|\/\*|#|<%--)/.test(trimmed)) return;
    const cls = CLASS_RE.exec(text);
    if (cls) {
      const kind: SymbolKind =
        cls[1] === 'interface' || cls[1] === 'trait'
          ? 'interface'
          : cls[1] === 'enum'
            ? 'enum'
            : 'class';
      out.push({
        name: cls[2]!,
        kind,
        from: start + text.indexOf(cls[2]!, cls.index),
        line: i + 1,
        depth,
        detail: '',
      });
      return;
    }
    for (const re of FUNCTION_RES) {
      const m = re.exec(text);
      if (m) {
        out.push({
          name: m[1]!,
          kind: 'function',
          from: start + text.indexOf(m[1]!),
          line: i + 1,
          depth,
          detail: oneLine(m[2] ?? ''),
        });
        return;
      }
    }
    const method = METHOD_RE.exec(text);
    if (method && !NOT_METHODS.has(method[1]!) && !/[=;]\s*$/.test(trimmed.replace(/\{.*$/, ''))) {
      // `a = b(c);` and `return x(y);` are calls, not declarations.
      const before = text.slice(0, text.indexOf(method[1]!)).trim().split(/\s+/).pop() ?? '';
      if (NOT_METHODS.has(before) || before.endsWith('=') || before === '.') return;
      out.push({
        name: method[1]!,
        kind: 'method',
        from: start + text.indexOf(method[1]!, method.index),
        line: i + 1,
        depth,
        detail: oneLine(method[2] ?? ''),
      });
    }
  });
  return out;
}

const SCRIPTLET_FILES = /\.(jsp|jspf|jspx|tag|tagx)$/i;

/** Lines inside JSP's `<% … %>` / `<%! … %>` blocks (directives and comments excluded); others blanked. */
export function scriptletLines(lines: readonly string[]): string[] {
  let inside = false;
  return lines.map((line) => {
    let out = '';
    let i = 0;
    while (i < line.length) {
      if (!inside) {
        const open = line.indexOf('<%', i);
        if (open < 0) break;
        const mark = line[open + 2];
        if (mark === '@' || mark === '-' || mark === '=') {
          // Directives, comments and expressions declare nothing.
          const close = line.indexOf('%>', open + 2);
          if (close < 0) break;
          i = close + 2;
          continue;
        }
        inside = true;
        out += ' '.repeat(open + 2 + (mark === '!' ? 1 : 0) - out.length);
        i = open + 2 + (mark === '!' ? 1 : 0);
      } else {
        const close = line.indexOf('%>', i);
        const end = close < 0 ? line.length : close;
        out += line.slice(i, end);
        if (close < 0) break;
        inside = false;
        i = close + 2;
      }
    }
    return out;
  });
}

/**
 * The open file's symbols: from the syntax tree when the language has one;
 * from the text when it has none (or for JSP, from the Java inside `<% %>`).
 */
export function documentSymbols(state: EditorState, path = ''): DocSymbol[] {
  const doc = state.doc;
  // The whole file, not only what has been parsed around the viewport.
  const tree = ensureSyntaxTree(state, doc.length, 300) ?? syntaxTree(state);
  const jsp = SCRIPTLET_FILES.test(path);
  if (tree.length && !jsp) {
    return symbolsFromTree(
      tree,
      (from, to) => doc.sliceString(from, to),
      (pos) => doc.lineAt(pos).number,
    );
  }
  if (doc.length > 2_000_000) return [];
  const lines: string[] = [];
  const starts: number[] = [];
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    lines.push(line.text);
    starts.push(line.from);
  }
  return symbolsFromText(jsp ? scriptletLines(lines) : lines, starts);
}
