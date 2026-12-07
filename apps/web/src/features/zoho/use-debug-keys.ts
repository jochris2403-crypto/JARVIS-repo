import { useEffect } from 'react';
import { getActiveView } from '../friday/friday-store';
import { debugAction, keySession, runToLine, toggleBreakpoint } from './debug-store';
import { activeAbsolutePath } from './zoho-editor';

/**
 * VS Code's debug keys: F5 continue, ⇧F5 stop, F6 pause, F10 / F11 / ⇧F11 step, F9
 * breakpoint; and Eclipse's Run to Line, Ctrl+R (only while paused, in the editor).
 */
export function useDebugKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inEditor = e.target instanceof Element && !!e.target.closest('.cm-editor');
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyR' && inEditor) {
        const session = keySession();
        const view = getActiveView();
        const file = activeAbsolutePath();
        if (session?.state !== 'stopped' || !view || !file) return;
        e.preventDefault();
        e.stopPropagation();
        void runToLine(file, view.state.doc.lineAt(view.state.selection.main.head).number);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'F9') {
        const view = getActiveView();
        const file = activeAbsolutePath();
        if (!view || !file) return;
        e.preventDefault();
        toggleBreakpoint(file, view.state.doc.lineAt(view.state.selection.main.head).number);
        return;
      }
      const session = keySession();
      if (!session) return;
      const stopped = session.state === 'stopped';
      let action: Parameters<typeof debugAction>[1] | null = null;
      if (e.key === 'F5') action = e.shiftKey ? 'stop' : stopped ? 'continue' : null;
      else if (e.key === 'F6' && !stopped) action = 'pause';
      else if (e.key === 'F10' && stopped) action = 'next';
      else if (e.key === 'F11' && stopped) action = e.shiftKey ? 'stepOut' : 'stepIn';
      if (!action) return;
      e.preventDefault();
      debugAction(session.id, action);
    };
    // Capture: ahead of the editor's own keys (Ctrl+R is not CodeMirror's while paused).
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);
}
