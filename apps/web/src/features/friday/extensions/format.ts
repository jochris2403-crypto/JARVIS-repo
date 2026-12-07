import type { ChangeSpec, EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { isEnabled, settingsOf } from './extensions-store';
import { formattersFor, type ExtensionDef } from './registry';
import { names } from '@/lib/names';

type Options = Record<string, string | number | boolean>;

function prettierParser(path: string): string | null {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  if (['js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'babel';
  if (['ts', 'tsx', 'mts', 'cts'].includes(ext)) return 'typescript';
  if (ext === 'json') return 'json';
  if (ext === 'json5') return 'json5';
  if (ext === 'jsonc') return 'jsonc';
  if (['css', 'scss', 'less'].includes(ext)) return ext;
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'vue') return 'vue';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext === 'yml' || ext === 'yaml') return 'yaml';
  if (ext === 'graphql' || ext === 'gql') return 'graphql';
  return null;
}

async function prettierPlugins(parser: string) {
  const estree = () => import('prettier/plugins/estree');
  const babel = () => import('prettier/plugins/babel');
  const loaders: Record<string, (() => Promise<unknown>)[]> = {
    babel: [babel, estree],
    json: [babel, estree],
    json5: [babel, estree],
    jsonc: [babel, estree],
    typescript: [() => import('prettier/plugins/typescript'), estree],
    css: [() => import('prettier/plugins/postcss')],
    scss: [() => import('prettier/plugins/postcss')],
    less: [() => import('prettier/plugins/postcss')],
    // HTML and Vue embed scripts and styles.
    html: [
      () => import('prettier/plugins/html'),
      babel,
      estree,
      () => import('prettier/plugins/postcss'),
    ],
    vue: [
      () => import('prettier/plugins/html'),
      babel,
      estree,
      () => import('prettier/plugins/postcss'),
    ],
    markdown: [() => import('prettier/plugins/markdown')],
    yaml: [() => import('prettier/plugins/yaml')],
    graphql: [() => import('prettier/plugins/graphql')],
  };
  return Promise.all((loaders[parser] ?? []).map((load) => load()));
}

/** Runs one formatter over `text`. Throws with the formatter's message on a syntax error. */
async function runFormatter(
  def: ExtensionDef,
  text: string,
  path: string,
  o: Options,
): Promise<string> {
  switch (def.id) {
    case 'prettier': {
      const parser = prettierParser(path);
      if (!parser) return text;
      const [prettier, plugins] = await Promise.all([
        import('prettier/standalone'),
        prettierPlugins(parser),
      ]);
      return prettier.format(text, {
        parser,
        plugins: plugins as never,
        tabWidth: Number(o.tabWidth),
        useTabs: Boolean(o.useTabs),
        printWidth: Number(o.printWidth),
        semi: Boolean(o.semi),
        singleQuote: Boolean(o.singleQuote),
        trailingComma: o.trailingComma as 'all' | 'es5' | 'none',
      });
    }
    case 'java-formatter': {
      const [prettier, java] = await Promise.all([
        import('prettier/standalone'),
        import('prettier-plugin-java'),
      ]);
      return prettier.format(text, {
        parser: 'java',
        plugins: [java.default as never],
        tabWidth: Number(o.tabWidth),
        useTabs: Boolean(o.useTabs),
        printWidth: Number(o.printWidth),
      });
    }
    case 'xml-formatter': {
      const [prettier, xml] = await Promise.all([
        import('prettier/standalone'),
        import('@prettier/plugin-xml'),
      ]);
      return prettier.format(text, {
        parser: 'xml',
        plugins: [xml.default as never],
        tabWidth: Number(o.tabWidth),
        useTabs: Boolean(o.useTabs),
        printWidth: Number(o.printWidth),
        xmlWhitespaceSensitivity: o.whitespace as 'ignore' | 'strict',
      } as never);
    }
    case 'sql-formatter': {
      const { format } = await import('sql-formatter');
      return format(text, {
        language: o.language as 'mysql',
        keywordCase: o.keywordCase as 'upper' | 'lower' | 'preserve',
        tabWidth: Number(o.tabWidth),
      });
    }
    case 'jsp-formatter': {
      const { formatJsp } = await import('./jsp-format');
      return formatJsp(text, { indentSize: Number(o.tabWidth), useTabs: Boolean(o.useTabs) });
    }
    default:
      return text;
  }
}

/** The enabled formatter for this file, or — when there is none — the ones that could be enabled. */
export function formatterFor(path: string): {
  enabled: ExtensionDef | null;
  available: ExtensionDef[];
} {
  const all = formattersFor(path);
  return { enabled: all.find((f) => isEnabled(f.id)) ?? null, available: all };
}

/** The smallest change turning `before` into `after`, so the cursor and undo stay sensible. */
export function minimalChange(
  before: string,
  after: string,
): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let endB = before.length;
  let endA = after.length;
  while (
    endB > start &&
    endA > start &&
    before.charCodeAt(endB - 1) === after.charCodeAt(endA - 1)
  ) {
    endB--;
    endA--;
  }
  return { from: start, to: endB, insert: after.slice(start, endA) };
}

/**
 * Formats the document of `state` (lines joined by \n, whatever the file's line
 * endings: CodeMirror's line separator puts them back). Null when no formatter is
 * enabled for this file or nothing changed.
 */
export async function formatState(state: EditorState, path: string): Promise<ChangeSpec | null> {
  const { enabled } = formatterFor(path);
  if (!enabled) return null;
  // Positions are computed on \n-joined text, where a line break is one character as
  // in CodeMirror; the inserted text uses the document's own separator (CRLF files
  // set one), or CodeMirror would not split it into lines.
  const before = state.doc.toString();
  const raw = await runFormatter(enabled, before, path, settingsOf(enabled.id));
  const after = raw.replace(/\r\n?/g, '\n');
  const change = minimalChange(before, after);
  if (!change || state.lineBreak === '\n') return change;
  return { ...change, insert: change.insert.split('\n').join(state.lineBreak) };
}

/** The "Format document" command (⇧⌥F): formats the file on screen, or says why it can't. */
export async function formatView(view: EditorView, path: string): Promise<boolean> {
  if (view.state.readOnly) return false;
  const name = path.split('/').pop() ?? path;
  const { enabled, available } = formatterFor(path);
  if (!enabled) {
    notify(
      'info',
      available.length
        ? `Enable ${available.map((f) => f.name).join(' or ')} to format ${name}`
        : `No formatter for ${name}`,
      {
        description: available.length
          ? `Formatters are off until you turn them on in ${names().module('friday')} → Extensions.`
          : 'Formatters cover Java, JSP, JavaScript/TypeScript, CSS, HTML, JSON, Markdown, YAML, XML and SQL.',
      },
    );
    return false;
  }
  const doc = view.state.doc;
  try {
    const change = await formatState(view.state, path);
    // Typed into while formatting: don't overwrite the new text.
    if (view.state.doc !== doc) return false;
    if (change) view.dispatch({ changes: change, userEvent: 'format', scrollIntoView: true });
    return true;
  } catch (error) {
    notify('error', `${enabled.name} could not format ${name}`, {
      description: errorMessage(error).split('\n').slice(0, 3).join(' '),
    });
    return false;
  }
}
