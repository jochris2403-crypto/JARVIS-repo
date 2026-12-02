/**
 * A JSP / HTML re-indenter. It never touches anything but the whitespace at the
 * start and end of lines, so the page means exactly what it meant before:
 *
 * - HTML, JSTL and custom tags (`<c:if>`, `<jsp:include/>`…) indent their content;
 * - `<% … %>`, `<%! … %>`, `<%-- … --%>`, `${ … }`, comments and quoted attribute
 *   values are opaque; Java braces at the edges of scriptlets
 *   (`<% if (x) { %> … <% } %>`) indent the markup between them;
 * - multi-line scriptlets, `<script>`, `<style>` and comments keep their own
 *   relative indentation, moved to the right depth;
 * - `<pre>` and `<textarea>` content, and multi-line attribute values, are left as is.
 */

export interface JspFormatOptions {
  /** Spaces per level (also the width of a tab when measuring existing indentation). */
  indentSize: number;
  useTabs: boolean;
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'keygen',
  'command',
]);
/** Content kept verbatim (whitespace matters) or re-based (code). */
const RAW: Record<string, 'preserve' | 'rebase'> = {
  pre: 'preserve',
  textarea: 'preserve',
  script: 'rebase',
  style: 'rebase',
};

type LineMode =
  | { kind: 'normal' }
  /** Starts inside a multi-line tag: attributes go one level in from the tag. */
  | { kind: 'attr'; depth: number }
  /** Starts inside code or a comment: keeps its relative indentation. */
  | { kind: 'block'; block: number }
  /** Starts inside a quoted value, `<pre>`, `<textarea>`: left untouched. */
  | { kind: 'keep' };

interface Block {
  /** Depth of the block's content. */
  inner: number;
  /** Text that ends the block; a line starting with it goes one level out. */
  terminator: string;
  lines: number[];
}

const isSpace = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\r';

/** Strips Java string/char literals and comments, to count braces. */
function javaBraces(code: string): { leadingCloses: number; net: number } {
  const bare = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
  let leadingCloses = 0;
  let seenOpen = false;
  let net = 0;
  for (const ch of bare) {
    if (ch === '{') {
      seenOpen = true;
      net++;
    } else if (ch === '}') {
      net--;
      if (!seenOpen) leadingCloses++;
    }
  }
  return { leadingCloses, net };
}

export function formatJsp(input: string, options: JspFormatOptions): string {
  const text = input;
  const lines = text.split('\n');
  const n = lines.length;
  const lineStart: number[] = [];
  {
    let pos = 0;
    for (const l of lines) {
      lineStart.push(pos);
      pos += l.length + 1;
    }
  }

  const modes: LineMode[] = lines.map(() => ({ kind: 'normal' }));
  const depthAtStart: number[] = new Array(n).fill(0);
  const leading: number[] = new Array(n).fill(0);
  const content: boolean[] = new Array(n).fill(false);
  const blocks: Block[] = [];

  let depth = 0;
  let line = 0;
  let i = 0;

  /** Moves to `to`, giving every line started on the way the mode `mode`. */
  const advance = (to: number, mode: LineMode) => {
    while (line + 1 < n && lineStart[line + 1]! <= to) {
      line++;
      depthAtStart[line] = depth;
      modes[line] = mode;
    }
    i = to;
  };
  const open = () => {
    depth++;
    content[line] = true;
  };
  const close = () => {
    if (!content[line]) leading[line] = (leading[line] ?? 0) + 1;
    depth = Math.max(0, depth - 1);
  };
  /** Skips `${…}` / `#{…}` from `at` (on the `$`); returns the index after it. */
  const skipEl = (at: number): number => {
    let k = at + 2;
    let braces = 1;
    while (k < text.length && braces > 0) {
      const ch = text[k];
      if (ch === '"' || ch === "'") {
        const end = text.indexOf(ch, k + 1);
        k = end < 0 ? text.length : end + 1;
        continue;
      }
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      k++;
    }
    return k;
  };
  /** A region with its own content (code, comment): its lines become a block. */
  const region = (start: number, end: number, terminator: string, extraDepth: number) => {
    const startLine = line;
    const id = blocks.length;
    const block: Block = { inner: depth + extraDepth, terminator, lines: [] };
    blocks.push(block);
    content[startLine] = true;
    advance(end, { kind: 'block', block: id });
    for (let l = startLine + 1; l <= line; l++) block.lines.push(l);
    return start;
  };

  depthAtStart[0] = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\n') {
      advance(i + 1, { kind: 'normal' });
      continue;
    }
    if (isSpace(ch)) {
      i++;
      continue;
    }
    if ((ch === '$' || ch === '#') && text[i + 1] === '{') {
      content[line] = true;
      advance(skipEl(i), { kind: 'keep' });
      continue;
    }
    if (ch !== '<') {
      content[line] = true;
      i++;
      continue;
    }

    // JSP comment.
    if (text.startsWith('<%--', i)) {
      const end = text.indexOf('--%>', i + 4);
      region(i, end < 0 ? text.length : end + 4, '--%>', 1);
      continue;
    }
    // Scriptlet, declaration, expression, directive.
    if (text.startsWith('<%', i)) {
      const mark = text[i + 2];
      const end = text.indexOf('%>', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      const startLine = line;
      const isCode = mark !== '@' && mark !== '=' && mark !== '-';
      const braces = isCode
        ? javaBraces(text.slice(i + 2 + (mark === '!' ? 1 : 0), end < 0 ? text.length : end))
        : { leadingCloses: 0, net: 0 };
      // Closing braces at the start dedent this very line (`<% } else { %>`).
      for (let k = 0; k < braces.leadingCloses; k++) close();
      const multiLine = text.slice(i, stop).includes('\n');
      if (multiLine) region(i, stop, '%>', 1);
      else {
        content[startLine] = true;
        i = stop;
      }
      const opens = braces.net + braces.leadingCloses;
      if (opens > 0) depth += opens;
      else for (let k = 0; k < -opens; k++) depth = Math.max(0, depth - 1);
      continue;
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      region(i, end < 0 ? text.length : end + 3, '-->', 1);
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i);
      content[line] = true;
      advance(end < 0 ? text.length : end + 3, { kind: 'keep' });
      continue;
    }
    if (text[i + 1] === '!' || text[i + 1] === '?') {
      // <!DOCTYPE …>, <?xml …?>
      const end = text.indexOf('>', i);
      content[line] = true;
      advance(end < 0 ? text.length : end + 1, { kind: 'attr', depth: depth + 1 });
      continue;
    }

    const closing = text[i + 1] === '/';
    const nameMatch = /^[A-Za-z][\w:.-]*/.exec(text.slice(i + (closing ? 2 : 1), i + 80));
    if (!nameMatch) {
      // A lone `<` in text.
      content[line] = true;
      i++;
      continue;
    }
    const name = nameMatch[0];
    const lower = name.toLowerCase();
    if (closing) {
      close();
      const end = text.indexOf('>', i);
      advance(end < 0 ? text.length : end + 1, { kind: 'attr', depth: depth + 1 });
      content[line] = true;
      continue;
    }

    // An opening tag: scan attributes up to `>` (quotes, EL and JSP inside are opaque).
    const tagDepth = depth;
    content[line] = true;
    let k = i + 1 + name.length;
    let selfClosing = false;
    while (k < text.length) {
      const c = text[k]!;
      if (c === '\n') {
        advance(k + 1, { kind: 'attr', depth: tagDepth + 1 });
        k = i;
        continue;
      }
      if (c === '"' || c === "'") {
        // A quoted value; may hold <%= … %> or ${…} with quotes of their own.
        let q = k + 1;
        while (q < text.length && text[q] !== c) {
          if (text.startsWith('<%', q)) {
            const e = text.indexOf('%>', q + 2);
            q = e < 0 ? text.length : e + 2;
          } else if ((text[q] === '$' || text[q] === '#') && text[q + 1] === '{') {
            q = skipEl(q);
          } else q++;
        }
        advance(Math.min(q + 1, text.length), { kind: 'keep' });
        k = i;
        continue;
      }
      if (text.startsWith('<%', k)) {
        const e = text.indexOf('%>', k + 2);
        advance(e < 0 ? text.length : e + 2, { kind: 'attr', depth: tagDepth + 1 });
        k = i;
        continue;
      }
      if ((c === '$' || c === '#') && text[k + 1] === '{') {
        advance(skipEl(k), { kind: 'attr', depth: tagDepth + 1 });
        k = i;
        continue;
      }
      if (c === '/' && text[k + 1] === '>') {
        selfClosing = true;
        k += 2;
        break;
      }
      if (c === '>') {
        k += 1;
        break;
      }
      k++;
    }
    advance(Math.min(k, text.length), { kind: 'attr', depth: tagDepth + 1 });
    if (selfClosing || VOID.has(lower)) continue;
    open();
    const raw = RAW[lower];
    if (raw) {
      const endRe = new RegExp(`</${lower}\\s*>`, 'ig');
      endRe.lastIndex = i;
      const m = endRe.exec(text);
      const end = m ? m.index : text.length;
      if (raw === 'preserve') advance(end, { kind: 'keep' });
      else region(i, end, `</${lower}`, 0);
    }
  }

  // Second pass: write each line.
  const unit = options.useTabs ? '\t' : ' '.repeat(options.indentSize);
  const width = (s: string) => {
    let w = 0;
    for (const ch of s) w += ch === '\t' ? options.indentSize - (w % options.indentSize) : 1;
    return w;
  };
  const pad = (columns: number) =>
    options.useTabs
      ? '\t'.repeat(Math.floor(columns / options.indentSize)) +
        ' '.repeat(columns % options.indentSize)
      : ' '.repeat(columns);

  const blockMin = blocks.map((b) => {
    let min = Infinity;
    for (const l of b.lines) {
      const s = lines[l]!;
      const trimmed = s.trim();
      if (!trimmed || trimmed.startsWith(b.terminator)) continue;
      min = Math.min(min, width(/^[ \t]*/.exec(s)![0]));
    }
    return Number.isFinite(min) ? min : 0;
  });

  const out = lines.map((s, l) => {
    const mode = modes[l]!;
    if (mode.kind === 'keep') return s;
    const trimmed = s.replace(/[ \t\r]+$/, '').replace(/^[ \t]+/, '');
    const cr = s.endsWith('\r') ? '\r' : '';
    if (!trimmed.replace(/\r$/, '')) return cr;
    if (mode.kind === 'block') {
      const b = blocks[mode.block]!;
      if (trimmed.startsWith(b.terminator))
        return unit.repeat(Math.max(0, b.inner - 1)) + trimmed + cr;
      const rel = width(/^[ \t]*/.exec(s)![0]) - blockMin[mode.block]!;
      return pad(b.inner * options.indentSize + Math.max(0, rel)) + trimmed + cr;
    }
    const level = mode.kind === 'attr' ? mode.depth : Math.max(0, depthAtStart[l]! - leading[l]!);
    return unit.repeat(level) + trimmed + cr;
  });
  return out.join('\n');
}
