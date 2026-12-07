import type { ChangeSpec, Text } from '@codemirror/state';
import { diffLines } from './line-diff';

/**
 * The edits that turn `doc` into `text`, one per changed block of lines. Lines that stay
 * the same are not touched, so their blame, bookmarks and folds survive a restore.
 */
export function patchTo(doc: Text, text: string): ChangeSpec[] {
  // Every line of both, the last (maybe empty) one included, so indexes match doc lines.
  const a = doc.toJSON();
  const b = text.split(/\r\n|\n/);
  const out: ChangeSpec[] = [];
  for (const c of diffLines(a, b)) {
    const insert = b.slice(c.newFrom, c.newTo).join('\n');
    if (c.oldTo > c.oldFrom && c.newTo > c.newFrom) {
      out.push({ from: doc.line(c.oldFrom + 1).from, to: doc.line(c.oldTo).to, insert });
    } else if (c.newTo > c.newFrom) {
      out.push(
        c.oldFrom < a.length
          ? { from: doc.line(c.oldFrom + 1).from, insert: insert + '\n' }
          : { from: doc.length, insert: '\n' + insert },
      );
    } else if (c.oldTo < a.length) {
      out.push({ from: doc.line(c.oldFrom + 1).from, to: doc.line(c.oldTo + 1).from });
    } else {
      out.push({ from: c.oldFrom > 0 ? doc.line(c.oldFrom).to : 0, to: doc.length });
    }
  }
  return out;
}
