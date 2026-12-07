import type { EditorView } from '@codemirror/view';
import { isExternalTarget } from '@/api/git';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { languageName } from '../editor/setup';
import { editorStates, getActiveView, useFridayStore, type Buffer } from '../friday-store';
import { focusChat } from './chat-focus';
import { useChatStore } from './chat-store';
import { useDockStore } from '../layout/dock-store';

/** The open file the editor view shows. */
export function bufferOfView(view: EditorView | null): Buffer | null {
  if (!view) return null;
  const buffers = useFridayStore.getState().buffers;
  for (const [id, state] of editorStates) if (state === view.state) return buffers[id] ?? null;
  return null;
}

/** The active tab's file in F.R.I.D.A.Y.'s folder (not a Zoho deployment file). */
export function activeBuffer(): Buffer | null {
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  if (!key) return null;
  const s = useFridayStore.getState();
  const id = s.active[key];
  return id ? (s.buffers[id] ?? null) : null;
}

/** Whether a file can go to the chat: it belongs to the folder the agent works in. */
function inFolder(b: Buffer | null): b is Buffer {
  if (!b) return false;
  if (isExternalTarget(b.target) || b.binary) return false;
  return b.key === keyOf(selectFridayTarget(useEdithStore.getState()));
}

function showChat() {
  useDockStore.getState().setChatOpen(true);
  focusChat();
}

/** Attaches a whole file; its unsaved text goes along when it has any. */
export function addFileToChat(b: Buffer | null = activeBuffer()): boolean {
  if (!inFolder(b)) {
    notify('info', 'Only files of this folder can go to the chat');
    return false;
  }
  const state = editorStates.get(b.id);
  useChatStore.getState().attach({
    kind: 'file',
    path: b.path,
    ...(b.dirty && state ? { content: state.doc.toString() } : {}),
  });
  showChat();
  return true;
}

/** Attaches a file of the folder by its path (its open tab's unsaved text, if any). */
export function addPathToChat(path: string): boolean {
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  const open = Object.values(useFridayStore.getState().buffers).find(
    (b) => b.key === key && b.path === path,
  );
  if (open) return addFileToChat(open);
  useChatStore.getState().attach({ kind: 'file', path });
  showChat();
  return true;
}

/** Attaches the selection (or, with none, the file) of the editor on screen. */
export function addSelectionToChat(view: EditorView | null = getActiveView()): boolean {
  const b = bufferOfView(view);
  if (!view || !inFolder(b)) {
    notify('info', 'Open a file of this folder first');
    return false;
  }
  const sel = view.state.selection.main;
  if (sel.empty) return addFileToChat(b);
  const doc = view.state.doc;
  const from = doc.lineAt(sel.from).number;
  // A selection ending at the start of a line does not include that line.
  const endLine = doc.lineAt(sel.to);
  const to = endLine.from === sel.to && endLine.number > from ? endLine.number - 1 : endLine.number;
  const language = languageName(b.path)
    .toLowerCase()
    .replace(/[^a-z0-9+#-]/g, '');
  useChatStore.getState().attach({
    kind: 'selection',
    path: b.path,
    fromLine: from,
    toLine: to,
    text: view.state.sliceDoc(sel.from, sel.to),
    ...(language && language !== 'plaintext' ? { language: language.slice(0, 40) } : {}),
  });
  showChat();
  return true;
}
