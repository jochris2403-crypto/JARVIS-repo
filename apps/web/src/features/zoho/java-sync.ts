import type { Text } from '@codemirror/state';
import { editorStates, onBufferSaved, useFridayStore } from '../friday/friday-store';
import { absolutePath } from './zoho-editor';
import { sendZoho } from './zoho-client';

/*
 * Tells the Java language server what the editor holds for each open .java file, as
 * VS Code does: it then checks the text as you type (errors without saving) and answers
 * navigation for the code on screen, not the version on disk.
 */

const MAX_CHARS = 3_000_000;
const DEBOUNCE_MS = 300;

let sent = new Map<string, { path: string; doc: Text }>();
let timer: ReturnType<typeof setTimeout> | undefined;

function sync() {
  timer = undefined;
  const { buffers } = useFridayStore.getState();
  const seen = new Set<string>();
  for (const buffer of Object.values(buffers)) {
    if (buffer.status !== 'ready' || buffer.binary || !buffer.utf8) continue;
    if (!buffer.path.endsWith('.java')) continue;
    const state = editorStates.get(buffer.id);
    const path = absolutePath(buffer);
    if (!state || !path || state.doc.length > MAX_CHARS) continue;
    seen.add(buffer.id);
    const known = sent.get(buffer.id);
    if (known && known.path === path && known.doc === state.doc) continue;
    if (known && known.path !== path)
      sendZoho({ t: 'javaDocument', event: 'close', path: known.path });
    sendZoho({
      t: 'javaDocument',
      event: known && known.path === path ? 'change' : 'open',
      path,
      text: state.doc.toString(),
    });
    sent.set(buffer.id, { path, doc: state.doc });
  }
  for (const [id, { path }] of sent) {
    if (seen.has(id)) continue;
    sent.delete(id);
    // Another tab may still show the same file.
    if (![...sent.values()].some((s) => s.path === path)) {
      sendZoho({ t: 'javaDocument', event: 'close', path });
    }
  }
}

const schedule = () => {
  if (timer === undefined) timer = setTimeout(sync, DEBOUNCE_MS);
};

/** Starts syncing (while Zoho Services is connected); returns the stop function. */
export function startJavaSync(): () => void {
  sent = new Map();
  sync();
  const stopStore = useFridayStore.subscribe(schedule);
  const stopSave = onBufferSaved((buffer) => {
    if (!buffer.path.endsWith('.java')) return;
    const path = absolutePath(buffer);
    if (!path) return;
    // The saved text first, so the server builds what is on disk.
    if (timer !== undefined) {
      clearTimeout(timer);
      sync();
    }
    sendZoho({ t: 'javaDocument', event: 'save', path });
  });
  return () => {
    stopStore();
    stopSave();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
