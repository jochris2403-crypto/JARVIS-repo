import type { EditorView } from '@codemirror/view';
import { create } from 'zustand';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useDockStore } from '../friday/layout/dock-store';
import { useOutputStore } from './output-store';
import { javaRequest } from './zoho-client';
import { activeAbsolutePath, openAbsolute } from './zoho-editor';
import { useZohoStore } from './zoho-store';

/*
 * Eclipse's Java navigation in F.R.I.D.A.Y., answered by JDT LS through Zoho Services:
 * Open Declaration (F3, ⌘-click), Open Implementation, Open Type Declaration,
 * References, Call Hierarchy, Type Hierarchy. Results with one place open it; more show
 * in the Output panel's References / Hierarchy tabs.
 */

interface LspPosition {
  line: number;
  character: number;
}
interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** A place in a file (or, for a library class, a jdt:// URI). */
export interface JavaLocation {
  path: string | null;
  uri: string;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
}

/** A call or type hierarchy item, as JDT LS returns it (sent back to expand it). */
export interface HierarchyItem {
  name: string;
  kind: number;
  detail?: string;
  uri: string;
  path?: string;
  range: LspRange;
  selectionRange: LspRange;
  data?: unknown;
}

export type HierarchyMode = 'callers' | 'callees' | 'supertypes' | 'subtypes';

export interface JavaResults {
  title: string;
  locations: JavaLocation[];
}

export interface JavaHierarchy {
  mode: HierarchyMode;
  root: HierarchyItem;
}

interface JavaNavState {
  results: JavaResults | null;
  hierarchy: JavaHierarchy | null;
  setResults: (results: JavaResults | null) => void;
  setHierarchy: (hierarchy: JavaHierarchy | null) => void;
}

export const useJavaNavStore = create<JavaNavState>()((set) => ({
  results: null,
  hierarchy: null,
  setResults: (results) => set({ results }),
  setHierarchy: (hierarchy) => set({ hierarchy }),
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

export const isJavaPath = (path: string | null | undefined): path is string =>
  !!path && path.endsWith('.java');

/** Whether the Java language server can answer now. */
export function javaReady(): boolean {
  return useZohoStore.getState().status?.java?.server === 'ready';
}

/** The LSP position of a document offset (CodeMirror counts UTF-16 units, like LSP). */
export function lspPosition(view: EditorView, pos: number): LspPosition {
  const line = view.state.doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

/** Any of Location, Location[], LocationLink[] (or null) as a flat list of places. */
export function toLocations(result: unknown): JavaLocation[] {
  const list = Array.isArray(result) ? result : result ? [result] : [];
  const out: JavaLocation[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const link = typeof item.targetUri === 'string';
    const uri = (link ? item.targetUri : item.uri) as string | undefined;
    const range = (link ? (item.targetSelectionRange ?? item.targetRange) : item.range) as
      LspRange | undefined;
    if (!uri || !range) continue;
    const path = (link ? item.targetPath : item.path) as string | undefined;
    out.push({
      path: path ?? null,
      uri,
      line: range.start.line,
      character: range.start.character,
      endLine: range.end.line,
      endCharacter: range.end.character,
    });
  }
  // The same place twice (declaration and definition) once.
  const seen = new Set<string>();
  return out.filter((l) => {
    const key = `${l.uri}:${l.line}:${l.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Opens a place: a project file, or a library class's source (saved read-only). */
export async function openLocation(location: {
  path?: string | null;
  uri: string;
  line: number;
  character: number;
}): Promise<void> {
  let path = location.path ?? null;
  if (!path && location.uri.startsWith('jdt://')) {
    const saved = await javaRequest<{ path: string }>('stark/openClassFile', {
      uri: location.uri,
    });
    path = saved.path;
  }
  if (!path) {
    notify('info', 'That place is not in a file STARK can open', { description: location.uri });
    return;
  }
  await openAbsolute(path, location.line, location.character);
}

/** Where the cursor (or a clicked position) is, for a request; null outside a Java file. */
function documentAt(view: EditorView, pos: number) {
  const path = activeAbsolutePath();
  if (!isJavaPath(path)) return null;
  return { textDocument: { path }, position: lspPosition(view, pos) };
}

function guard(view: EditorView, pos: number) {
  const at = documentAt(view, pos);
  if (!at) {
    notify('info', 'Java navigation works in .java files of a Zoho project');
    return null;
  }
  if (!javaReady()) {
    const server = useZohoStore.getState().status?.java?.server;
    notify(
      'info',
      server === 'importing' || server === 'starting'
        ? 'Java is still importing the projects; try again in a moment'
        : 'Turn on Zoho Services (with VS Code’s Java extension) to use Java navigation',
    );
    return null;
  }
  return at;
}

const fail = (what: string) => (error: unknown) =>
  notify('error', `Could not ${what}`, { description: errorMessage(error) });

function showOutputTab(kind: 'references' | 'hierarchy') {
  useOutputStore.getState().show({ kind });
  useDockStore.getState().setOutputOpen(true);
}

/** One place: open it. Several: list them (Eclipse's "Search" view). */
async function goOrList(title: string, locations: JavaLocation[], none: string) {
  if (!locations.length) {
    notify('info', none);
    return;
  }
  if (locations.length === 1) {
    await openLocation(locations[0]!);
    return;
  }
  useJavaNavStore.getState().setResults({ title, locations });
  showOutputTab('references');
}

// ── Commands ─────────────────────────────────────────────────────────────────

const symbolAt = (view: EditorView, pos: number) => {
  const word = view.state.wordAt(pos);
  return word ? view.state.sliceDoc(word.from, word.to) : 'the symbol';
};

/** F3 / ⌘-click: the declaration of what is at `pos`. */
export async function openDeclaration(view: EditorView, pos: number): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  try {
    const result = await javaRequest('textDocument/definition', at);
    await goOrList(
      `Declarations of ${symbolAt(view, pos)}`,
      toLocations(result),
      `No declaration found for ${symbolAt(view, pos)}`,
    );
  } catch (error) {
    fail('open the declaration')(error);
  }
}

/** Open Implementation: the classes implementing an interface or overriding a method. */
export async function openImplementation(view: EditorView, pos: number): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  try {
    const result = await javaRequest('textDocument/implementation', at);
    await goOrList(
      `Implementations of ${symbolAt(view, pos)}`,
      toLocations(result),
      `No implementation found for ${symbolAt(view, pos)}`,
    );
  } catch (error) {
    fail('find the implementations')(error);
  }
}

/** Open Type Declaration: the declared type of a variable or expression. */
export async function openTypeDeclaration(view: EditorView, pos: number): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  try {
    const result = await javaRequest('textDocument/typeDefinition', at);
    await goOrList(
      `Type of ${symbolAt(view, pos)}`,
      toLocations(result),
      `No type found for ${symbolAt(view, pos)}`,
    );
  } catch (error) {
    fail('open the type declaration')(error);
  }
}

/** References in the workspace (Eclipse ⌘⇧G). */
export async function findReferences(view: EditorView, pos: number): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  const name = symbolAt(view, pos);
  try {
    const result = await javaRequest('textDocument/references', {
      ...at,
      context: { includeDeclaration: false },
    });
    const locations = toLocations(result);
    useJavaNavStore.getState().setResults({
      title: `${locations.length} reference${locations.length === 1 ? '' : 's'} to ${name}`,
      locations,
    });
    showOutputTab('references');
  } catch (error) {
    fail('find the references')(error);
  }
}

/** Call Hierarchy (Ctrl+Alt+H): who calls the method at `pos`, expandable level by level. */
export async function openCallHierarchy(
  view: EditorView,
  pos: number,
  mode: 'callers' | 'callees' = 'callers',
): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  try {
    const items =
      (await javaRequest<HierarchyItem[] | null>('textDocument/prepareCallHierarchy', at)) ?? [];
    const root = items[0];
    if (!root) {
      notify('info', `${symbolAt(view, pos)} is not a method or constructor`);
      return;
    }
    useJavaNavStore.getState().setHierarchy({ mode, root });
    showOutputTab('hierarchy');
  } catch (error) {
    fail('open the call hierarchy')(error);
  }
}

/** Type Hierarchy (F4): the supertypes or subtypes of the type at `pos`. */
export async function openTypeHierarchy(
  view: EditorView,
  pos: number,
  mode: 'supertypes' | 'subtypes' = 'subtypes',
): Promise<void> {
  const at = guard(view, pos);
  if (!at) return;
  try {
    const items =
      (await javaRequest<HierarchyItem[] | null>('textDocument/prepareTypeHierarchy', at)) ?? [];
    const root = items[0];
    if (!root) {
      notify('info', `${symbolAt(view, pos)} is not a type`);
      return;
    }
    useJavaNavStore.getState().setHierarchy({ mode, root });
    showOutputTab('hierarchy');
  } catch (error) {
    fail('open the type hierarchy')(error);
  }
}

/** The next level of a hierarchy, for the tree view. */
export async function hierarchyChildren(
  item: HierarchyItem,
  mode: HierarchyMode,
): Promise<{ item: HierarchyItem; ranges: LspRange[] }[]> {
  switch (mode) {
    case 'callers': {
      const calls =
        (await javaRequest<{ from: HierarchyItem; fromRanges: LspRange[] }[] | null>(
          'callHierarchy/incomingCalls',
          { item },
        )) ?? [];
      return calls.map((c) => ({ item: c.from, ranges: c.fromRanges }));
    }
    case 'callees': {
      const calls =
        (await javaRequest<{ to: HierarchyItem; fromRanges: LspRange[] }[] | null>(
          'callHierarchy/outgoingCalls',
          { item },
        )) ?? [];
      return calls.map((c) => ({ item: c.to, ranges: c.fromRanges }));
    }
    case 'supertypes':
    case 'subtypes': {
      const types =
        (await javaRequest<HierarchyItem[] | null>(`typeHierarchy/${mode}`, { item })) ?? [];
      return types.map((t) => ({ item: t, ranges: [] }));
    }
  }
}

/** Opens a hierarchy item: at a call site when there is one, else at its declaration. */
export function openHierarchyItem(item: HierarchyItem, range?: LspRange): Promise<void> {
  const at = range?.start ?? item.selectionRange.start;
  return openLocation({ path: item.path ?? null, uri: item.uri, ...at });
}

/** Javadoc and signature for a hover. */
export async function hoverText(view: EditorView, pos: number): Promise<string | null> {
  const at = documentAt(view, pos);
  if (!at || !javaReady()) return null;
  try {
    const hover = await javaRequest<{ contents?: unknown } | null>('textDocument/hover', at);
    return hoverMarkdown(hover?.contents);
  } catch {
    return null;
  }
}

/** MarkupContent, MarkedString or an array of them, as Markdown. */
export function hoverMarkdown(contents: unknown): string | null {
  const one = (c: unknown): string => {
    if (typeof c === 'string') return c;
    if (c && typeof c === 'object') {
      const o = c as { kind?: string; value?: string; language?: string };
      if (o.language && typeof o.value === 'string') {
        return `\`\`\`${o.language}\n${o.value}\n\`\`\``;
      }
      if (typeof o.value === 'string') return o.value;
    }
    return '';
  };
  const text = (Array.isArray(contents) ? contents.map(one) : [one(contents)])
    .filter((t) => t.trim())
    .join('\n\n---\n\n');
  return text.trim() ? text : null;
}

/** Runs a navigation command at the active editor's cursor. */
export function atCursor(
  view: EditorView | null,
  command: (view: EditorView, pos: number) => Promise<void>,
): void {
  if (!view) return;
  void command(view, view.state.selection.main.head);
}
