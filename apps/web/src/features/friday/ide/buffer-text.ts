import { editorStates, getActiveView } from '../friday-store';
import { patchTo } from './text-patch';

/** Makes the buffer on screen hold `text`, as one undoable edit of only the lines that differ. */
export function replaceBufferText(bufferId: string, text: string): boolean {
  const view = getActiveView();
  if (!view || view.state !== editorStates.get(bufferId)) return false;
  view.dispatch({ changes: patchTo(view.state.doc, text), userEvent: 'restore' });
  view.focus();
  return true;
}
