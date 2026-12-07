import { Compartment, type Extension, type StateEffect } from '@codemirror/state';
import { notify } from '@/lib/notify';
import { errorMessage } from '@/lib/errors';
import { isGitTarget, useEdithStore } from '../../edith/edith-store';
import { editorStates, reconfigureStates, useFridayStore, type Buffer } from '../friday-store';
import { blameState, inlineBlameView, setBlame } from './blame';
import { bookmarksExtension, setBookmarkLines } from './bookmarks';
import { fetchBlame, fetchRevisionFile } from './friday-api';
import { gitDiffState, gitGutterView, setGitBase } from './git-gutter';
import { useIdeStore, type IdeToggle } from './ide-store';
import { addSnapshot, historyFile } from './local-history';
import { bufferPathFacet, stickyScrollView } from './sticky-scroll';
import { chatReviewExtension } from '../chat/chat-review';
import { javaEditorExtensions } from '../../zoho/java-editor';
import { problemsGutter, startProblems } from './problems';

/* Wires the editor features into F.R.I.D.A.Y.'s buffers: what every buffer's state
   carries, what is loaded for it (HEAD text, blame, bookmarks), and the switches. */

/** The visible parts that can be turned off: gutter, inline blame, sticky scroll. */
export const ideViewCompartment = new Compartment();

export function currentIdeView(): Extension {
  const t = useIdeStore.getState().toggles;
  return [
    t.gitGutter ? gitGutterView() : [],
    t.blame ? inlineBlameView() : [],
    t.stickyScroll ? stickyScrollView() : [],
  ];
}

/** Extensions for one buffer's state, created with it. */
export function bufferIdeExtensions(buffer: Pick<Buffer, 'key' | 'path'>): Extension {
  return [
    bufferPathFacet.of(buffer.path),
    gitDiffState,
    blameState,
    bookmarksExtension((lines) =>
      useIdeStore.getState().setBookmarks(buffer.key, buffer.path, lines),
    ),
    ideViewCompartment.of(currentIdeView()),
    javaEditorExtensions(),
    problemsGutter(),
    chatReviewExtension(),
  ];
}

/** Dispatches effects into one buffer's state, on screen or not. */
function applyTo(id: string, effects: StateEffect<unknown>[]): void {
  reconfigureStates((bufferId) => (bufferId === id ? effects : null));
}

const usable = (b: Buffer | undefined): b is Buffer =>
  !!b && b.status === 'ready' && !b.binary && b.utf8 && editorStates.has(b.id);

/** Loads HEAD's version for the git gutter. */
async function loadBase(id: string): Promise<void> {
  const b = useFridayStore.getState().buffers[id];
  if (!usable(b) || !isGitTarget(b.target)) return;
  try {
    const file = await fetchRevisionFile(b.target, b.path);
    if (!editorStates.has(id)) return;
    applyTo(id, [setGitBase.of(file.binary ? null : file.content)]);
  } catch {
    // No gutter is better than an error for a file git cannot show.
  }
}

/** Loads blame for the file on disk; only applied while the editor holds that same text. */
async function loadBlame(id: string): Promise<void> {
  const b = useFridayStore.getState().buffers[id];
  if (!usable(b) || b.dirty || b.hash === null || !isGitTarget(b.target)) return;
  try {
    const blame = await fetchBlame(b.target, b.path);
    const now = useFridayStore.getState().buffers[id];
    if (!usable(now) || now.dirty || now.hash !== b.hash) return;
    applyTo(id, [setBlame.of(blame.lines)]);
  } catch {
    // Blame is a nicety.
  }
}

/** Called once a buffer's text is installed: bookmarks back, then HEAD and blame. */
export function bufferInstalled(id: string): void {
  const b = useFridayStore.getState().buffers[id];
  if (!b) return;
  const lines = useIdeStore.getState().bookmarks[b.key]?.[b.path];
  if (lines?.length) applyTo(id, [setBookmarkLines.of(lines)]);
  void loadBase(id);
  void loadBlame(id);
}

/** Called after a successful save: a local-history copy and fresh blame. */
export function bufferSaved(id: string): void {
  const b = useFridayStore.getState().buffers[id];
  const state = editorStates.get(id);
  if (!b || !state) return;
  void addSnapshot(historyFile(b.key, b.path), state.doc.toString()).catch((error: unknown) =>
    notify('warning', 'Could not keep a local history copy', { description: errorMessage(error) }),
  );
  void loadBlame(id);
}

/** Every open buffer of a repository: reload HEAD (after a commit, checkout, reset…). */
function refreshAll(): void {
  for (const b of Object.values(useFridayStore.getState().buffers)) {
    void loadBase(b.id);
    void loadBlame(b.id);
  }
}

export function setIdeToggle(name: IdeToggle, on?: boolean): void {
  useIdeStore.getState().toggle(name, on);
}

let started = 0;
let stop: (() => void) | null = null;

/**
 * Starts the background parts while F.R.I.D.A.Y. is on screen: switches reconfigure
 * every buffer, HEAD moving reloads the gutter, open and closed tabs feed recent files.
 */
export function startIdeRuntime(): () => void {
  if (started++ === 0) {
    const offToggles = useIdeStore.subscribe((s, prev) => {
      if (s.toggles === prev.toggles) return;
      const view = currentIdeView();
      reconfigureStates(() => [ideViewCompartment.reconfigure(view)]);
    });
    const offHead = useEdithStore.subscribe((s, prev) => {
      if (s.status?.head !== prev.status?.head && prev.status) refreshAll();
    });
    const offTabs = useFridayStore.subscribe((s, prev) => {
      const ide = useIdeStore.getState();
      for (const [key, active] of Object.entries(s.active)) {
        if (active && active !== prev.active[key]) {
          const path = s.buffers[active]?.path;
          if (path) ide.pushRecent(key, path);
        }
      }
      for (const [key, tabs] of Object.entries(prev.tabs)) {
        const now = s.tabs[key] ?? [];
        for (const id of tabs) {
          if (!now.includes(id)) {
            const path = prev.buffers[id]?.path;
            if (path) ide.pushClosed(key, path);
          }
        }
      }
    });
    const offProblems = startProblems();
    stop = () => {
      offProblems();
      offToggles();
      offHead();
      offTabs();
    };
  }
  return () => {
    if (--started === 0) {
      stop?.();
      stop = null;
    }
  };
}
