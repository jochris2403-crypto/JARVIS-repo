import type { ChangeSpec, EditorState } from '@codemirror/state';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { isEnabled, settingsOf } from './extensions-store';
import { formatState, formatterFor } from './format';

/**
 * What enabled extensions do to a file just before it is written: Format on Save,
 * then Trailing Whitespace's trim / final newline. Each step is applied as its own
 * edit (so it can be undone) through `apply`.
 */
export async function runSaveSteps(
  path: string,
  current: () => EditorState,
  apply: (changes: ChangeSpec) => void,
): Promise<void> {
  if (current().readOnly) return;
  if (isEnabled('format-on-save') && formatterFor(path).enabled) {
    try {
      const change = await formatState(current(), path);
      if (change) apply(change);
    } catch (error) {
      notify('warning', `Saved ${path.split('/').pop()} without formatting`, {
        description: errorMessage(error).split('\n').slice(0, 2).join(' '),
      });
    }
  }
  if (isEnabled('whitespace')) {
    const settings = settingsOf('whitespace');
    const state = current();
    const changes: ChangeSpec[] = [];
    // Markdown uses two trailing spaces for a line break.
    if (settings.trimOnSave && !/\.(md|markdown)$/i.test(path)) {
      for (let n = 1; n <= state.doc.lines; n++) {
        const line = state.doc.line(n);
        const m = /[ \t]+$/.exec(line.text);
        if (m) changes.push({ from: line.from + m.index, to: line.to });
      }
    }
    if (settings.finalNewline && state.doc.length > 0) {
      const last = state.doc.line(state.doc.lines);
      if (last.text !== '') changes.push({ from: state.doc.length, insert: state.lineBreak });
    }
    if (changes.length) apply(changes);
  }
}
