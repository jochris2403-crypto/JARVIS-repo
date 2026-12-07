import type { ChangeSpec, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { create } from 'zustand';
import { EXTERNAL_FILES_REPO, fetchFile, saveFile } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { editorStates, useFridayStore } from '../friday/friday-store';
import { isJavaPath, javaReady, lspPosition } from './java-nav';
import { javaRequest } from './zoho-client';
import { absolutePath, activeAbsolutePath, rootOf } from './zoho-editor';
import { useZohoStore } from './zoho-store';

/*
 * Eclipse's Java edits in F.R.I.D.A.Y., computed by JDT LS: Rename (⌥⌘R / Alt+Shift+R),
 * Quick Fix (⌘1 / ⌘.), Organize Imports (⌘⇧O). The server answers with a WorkspaceEdit;
 * it is applied to open tabs as an undoable edit and written to files that are not open.
 */

interface LspPosition {
  line: number;
  character: number;
}
interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface TextEdit {
  range: LspRange;
  newText: string;
}

interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: (
    | { textDocument: { uri: string; path?: string }; edits: TextEdit[] }
    | { kind: 'create'; uri: string; path?: string }
    | { kind: 'rename'; oldUri: string; newUri: string; oldPath?: string; newPath?: string }
    | { kind: 'delete'; uri: string; path?: string }
  )[];
}

interface CodeAction {
  title: string;
  kind?: string;
  edit?: WorkspaceEdit;
  data?: unknown;
  command?: { title: string; command: string; arguments?: unknown[] };
  isPreferred?: boolean;
  disabled?: { reason: string };
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** Line start offsets of a text with \n, \r\n or \r line breaks (as LSP counts lines). */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      starts.push(i + 1);
    } else if (c === '\n') starts.push(i + 1);
  }
  return starts;
}

/** Applies LSP text edits (all relative to the original text) to a string. */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  const starts = lineStarts(text);
  const offset = (p: LspPosition) => {
    if (p.line >= starts.length) return text.length;
    return Math.min(text.length, starts[p.line]! + p.character);
  };
  const ranges = edits
    .map((e) => ({ from: offset(e.range.start), to: offset(e.range.end), text: e.newText }))
    .sort((a, b) => b.from - a.from || b.to - a.to);
  let out = text;
  for (const r of ranges) out = out.slice(0, r.from) + r.text + out.slice(r.to);
  return out;
}

/** LSP text edits as CodeMirror changes on a document (its own line breaks). */
export function editsToChanges(doc: Text, edits: TextEdit[]): ChangeSpec[] {
  const offset = (p: LspPosition) => {
    if (p.line + 1 > doc.lines) return doc.length;
    const line = doc.line(p.line + 1);
    return Math.min(line.to, line.from + p.character);
  };
  return edits.map((e) => ({
    from: offset(e.range.start),
    to: offset(e.range.end),
    insert: e.newText,
  }));
}

type Step =
  | { kind: 'edit'; path: string; edits: TextEdit[] }
  | { kind: 'create'; path: string }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'unsupported'; what: string };

/** A WorkspaceEdit as ordered steps on absolute paths. */
export function workspaceSteps(edit: WorkspaceEdit | null | undefined): Step[] {
  if (!edit) return [];
  const steps: Step[] = [];
  if (edit.documentChanges?.length) {
    for (const change of edit.documentChanges) {
      if ('textDocument' in change) {
        const path = change.textDocument.path;
        if (path) steps.push({ kind: 'edit', path, edits: change.edits });
        else steps.push({ kind: 'unsupported', what: change.textDocument.uri });
      } else if (change.kind === 'rename' && change.oldPath && change.newPath) {
        steps.push({ kind: 'rename', from: change.oldPath, to: change.newPath });
      } else if (change.kind === 'create' && change.path) {
        steps.push({ kind: 'create', path: change.path });
      } else {
        steps.push({ kind: 'unsupported', what: `${change.kind} a file` });
      }
    }
    return steps;
  }
  for (const [path, edits] of Object.entries(edit.changes ?? {})) {
    steps.push({ kind: 'edit', path, edits });
  }
  return steps;
}

// ── Applying an edit ─────────────────────────────────────────────────────────

const EXTERNAL = { repoId: EXTERNAL_FILES_REPO, worktree: null };

function openBufferOf(path: string) {
  const { buffers } = useFridayStore.getState();
  return Object.values(buffers).find(
    (b) => b.status === 'ready' && editorStates.has(b.id) && absolutePath(b) === path,
  );
}

const inside = (file: string, root: string) => file.startsWith(`${root.replace(/[\\/]+$/, '')}/`);
const relative = (file: string, root: string) => file.slice(root.replace(/[\\/]+$/, '').length + 1);

/**
 * Applies a WorkspaceEdit. Open tabs get an undoable edit (and are saved when they had
 * no unsaved changes before and `save` is set, as Eclipse's refactorings save); files
 * that are not open are written. Returns how many files changed.
 */
export async function applyWorkspaceEdit(
  edit: WorkspaceEdit | null | undefined,
  { save = false }: { save?: boolean } = {},
): Promise<number> {
  const steps = workspaceSteps(edit);
  const store = useFridayStore.getState();
  const changed = new Set<string>();
  const skipped: string[] = [];
  for (const step of steps) {
    if (step.kind === 'edit') {
      const buffer = openBufferOf(step.path);
      if (buffer) {
        const state = editorStates.get(buffer.id)!;
        const wasClean = !buffer.dirty;
        if (!store.applyChanges(buffer.id, editsToChanges(state.doc, step.edits))) {
          skipped.push(step.path);
          continue;
        }
        if (save && wasClean) await useFridayStore.getState().save(buffer.id);
      } else {
        const file = await fetchFile(EXTERNAL, step.path);
        if (file.binary || file.content === null) {
          skipped.push(step.path);
          continue;
        }
        await saveFile(EXTERNAL, {
          path: step.path,
          content: applyTextEdits(file.content, step.edits),
          expectedHash: file.hash,
        });
      }
      changed.add(step.path);
    } else if (step.kind === 'create') {
      await saveFile(EXTERNAL, { path: step.path, content: '', expectedHash: null });
      changed.add(step.path);
    } else if (step.kind === 'rename') {
      const root = rootOf(selectFridayTarget(useEdithStore.getState()));
      if (root && inside(step.from, root) && inside(step.to, root)) {
        const buffer = openBufferOf(step.from);
        if (buffer?.dirty) await useFridayStore.getState().save(buffer.id);
        await useFridayStore
          .getState()
          .renamePath(relative(step.from, root), relative(step.to, root));
        changed.add(step.to);
      } else {
        skipped.push(`rename ${step.from} to ${step.to}`);
      }
    } else {
      skipped.push(step.what);
    }
  }
  if (skipped.length) {
    notify('warning', 'Some changes were not made', { description: skipped.join('\n') });
  }
  return changed.size;
}

// ── The popup: a rename field or a list of actions at the cursor ────────────

export type JavaPopup =
  | { kind: 'rename'; x: number; y: number; initial: string; submit: (name: string) => void }
  | {
      kind: 'actions';
      x: number;
      y: number;
      title: string;
      items: { title: string; detail?: string; run: () => void }[];
    };

export const useJavaPopupStore = create<{
  popup: JavaPopup | null;
  show: (popup: JavaPopup | null) => void;
}>()((set) => ({ popup: null, show: (popup) => set({ popup }) }));

function cursorPoint(view: EditorView) {
  const coords = view.coordsAtPos(view.state.selection.main.head);
  return { x: coords?.left ?? 200, y: coords?.bottom ?? 200 };
}

function guard(): string | null {
  const path = activeAbsolutePath();
  if (!isJavaPath(path)) {
    notify('info', 'This works in .java files of a Zoho project');
    return null;
  }
  if (!javaReady()) {
    notify('info', 'Java is not ready yet: turn on Zoho Services and wait for the import');
    return null;
  }
  return path;
}

// ── Commands ─────────────────────────────────────────────────────────────────

/** Rename (⌥⌘R): the symbol everywhere it is used; a class's file too. */
export async function renameSymbol(view: EditorView): Promise<void> {
  const path = guard();
  if (!path) return;
  const position = lspPosition(view, view.state.selection.main.head);
  const at = { textDocument: { path }, position };
  try {
    const prepared = await javaRequest<
      LspRange | { range: LspRange; placeholder: string } | { defaultBehavior: boolean } | null
    >('textDocument/prepareRename', at);
    if (!prepared) {
      notify('info', 'That cannot be renamed');
      return;
    }
    let initial = '';
    if ('placeholder' in prepared) initial = prepared.placeholder;
    else if ('start' in prepared) {
      const changes = editsToChanges(view.state.doc, [{ range: prepared, newText: '' }])[0] as {
        from: number;
        to: number;
      };
      initial = view.state.sliceDoc(changes.from, changes.to);
    } else {
      const word = view.state.wordAt(view.state.selection.main.head);
      initial = word ? view.state.sliceDoc(word.from, word.to) : '';
    }
    useJavaPopupStore.getState().show({
      kind: 'rename',
      ...cursorPoint(view),
      initial,
      submit: (newName) => {
        if (!newName || newName === initial) return;
        void (async () => {
          try {
            const edit = await javaRequest<WorkspaceEdit | null>('textDocument/rename', {
              ...at,
              newName,
            });
            const files = await applyWorkspaceEdit(edit, { save: true });
            notify('success', `Renamed ${initial} to ${newName}`, {
              description: `${files} file${files === 1 ? '' : 's'} changed`,
            });
          } catch (error) {
            notify('error', 'Could not rename', { description: errorMessage(error) });
          }
        })();
      },
    });
  } catch (error) {
    notify('error', 'Could not rename', { description: errorMessage(error) });
  }
}

async function runAction(action: CodeAction): Promise<void> {
  try {
    let resolved = action;
    if (!resolved.edit && resolved.data !== undefined) {
      resolved = await javaRequest<CodeAction>('codeAction/resolve', action);
    }
    if (resolved.edit) await applyWorkspaceEdit(resolved.edit);
    const command = resolved.command;
    if (command) {
      if (command.command === 'java.apply.workspaceEdit' && command.arguments?.[0]) {
        await applyWorkspaceEdit(command.arguments[0] as WorkspaceEdit);
      } else if (!resolved.edit) {
        notify('info', `${resolved.title} is not supported in F.R.I.D.A.Y. yet`);
      }
    }
  } catch (error) {
    notify('error', `Could not ${action.title.toLowerCase()}`, {
      description: errorMessage(error),
    });
  }
}

/** The language server's problems at the cursor line, as LSP diagnostics. */
function diagnosticsAt(path: string, line: number) {
  const items = useZohoStore.getState().diagnostics[path] ?? [];
  return items
    .filter((d) => d.line <= line && d.endLine >= line)
    .map((d) => ({
      range: {
        start: { line: d.line, character: d.column },
        end: { line: d.endLine, character: d.endColumn },
      },
      message: d.message,
      severity: d.severity === 'error' ? 1 : d.severity === 'warning' ? 2 : 3,
      ...(d.code ? { code: d.code } : {}),
      source: d.source ?? 'Java',
    }));
}

/** Quick Fix (⌘1 / ⌘.): fixes for the problem at the cursor, and refactorings there. */
export async function quickFix(view: EditorView): Promise<void> {
  const path = guard();
  if (!path) return;
  const sel = view.state.selection.main;
  const start = lspPosition(view, sel.from);
  const end = lspPosition(view, sel.to);
  try {
    const actions =
      (await javaRequest<(CodeAction | { title: string; command: string })[] | null>(
        'textDocument/codeAction',
        {
          textDocument: { path },
          range: { start, end },
          context: { diagnostics: diagnosticsAt(path, start.line), triggerKind: 1 },
        },
      )) ?? [];
    const usable = actions
      .filter((a): a is CodeAction => 'title' in a && typeof (a as CodeAction).command !== 'string')
      .filter((a) => !a.disabled);
    if (!usable.length) {
      notify('info', 'No quick fixes here');
      return;
    }
    // Fixes first, preferred ones on top.
    const rank = (a: CodeAction) =>
      (a.kind?.startsWith('quickfix') ? 0 : 2) - (a.isPreferred ? 1 : 0);
    usable.sort((a, b) => rank(a) - rank(b));
    useJavaPopupStore.getState().show({
      kind: 'actions',
      ...cursorPoint(view),
      title: 'Quick Fix',
      items: usable.map((a) => ({
        title: a.title,
        ...(a.kind ? { detail: a.kind.split('.')[0] } : {}),
        run: () => void runAction(a),
      })),
    });
  } catch (error) {
    notify('error', 'Could not list quick fixes', { description: errorMessage(error) });
  }
}

/** Organize Imports (⌘⇧O): adds the missing imports, removes unused ones, sorts them. */
export async function organizeImports(view: EditorView): Promise<void> {
  const path = guard();
  if (!path) return;
  try {
    const actions =
      (await javaRequest<CodeAction[] | null>('textDocument/codeAction', {
        textDocument: { path },
        range: { start: lspPosition(view, 0), end: lspPosition(view, 0) },
        context: { diagnostics: [], only: ['source.organizeImports'] },
      })) ?? [];
    const action = actions.find((a) => a.kind?.startsWith('source.organizeImports'));
    if (!action) {
      notify('info', 'The imports are already organized');
      return;
    }
    await runAction(action);
  } catch (error) {
    notify('error', 'Could not organize the imports', { description: errorMessage(error) });
  }
}
