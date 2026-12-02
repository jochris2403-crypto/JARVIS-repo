/** The keys a terminal key event is matched on. */
export type KeyLike = Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/**
 * Line-editing keys, sent as the bytes shells understand (like iTerm's "natural text
 * editing"). xterm alone sends a bare ESC for Option+Backspace, which leaves the shell
 * waiting for the rest of an escape sequence and swallows the next keys.
 */
export function editingKeySequence(e: KeyLike, mac: boolean): string | null {
  const only = (alt: boolean, ctrl: boolean, meta: boolean) =>
    e.altKey === alt && e.ctrlKey === ctrl && e.metaKey === meta && !e.shiftKey;
  // Delete the word before the cursor.
  if (e.code === 'Backspace' && only(true, false, false)) return '\x1b\x7f';
  // Back-tab, sent even where the browser would move focus.
  if (e.code === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return '\x1b[Z';
  if (!mac) return null;
  if (only(true, false, false)) {
    if (e.code === 'ArrowLeft') return '\x1bb'; // word back
    if (e.code === 'ArrowRight') return '\x1bf'; // word forward
    if (e.code === 'Delete') return '\x1bd'; // delete the next word
  }
  if (only(false, false, true)) {
    if (e.code === 'Backspace') return '\x15'; // delete to the start of the line
    if (e.code === 'ArrowLeft') return '\x01'; // start of line
    if (e.code === 'ArrowRight') return '\x05'; // end of line
  }
  return null;
}
