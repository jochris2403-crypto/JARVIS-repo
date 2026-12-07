import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/** Editor features that can be turned on and off (from the palette or the editor's View menu). */
export type IdeToggle = 'gitGutter' | 'blame' | 'breadcrumbs' | 'stickyScroll';

/** The extra sections under the explorer's file tree. */
export type IdeSection = 'outline' | 'bookmarks' | 'timeline' | 'todos';

export type MarkdownView = 'code' | 'split' | 'preview';

const MAX_RECENT = 30;
const MAX_CLOSED = 20;

interface IdeState {
  toggles: Record<IdeToggle, boolean>;
  /** Distraction-free: only the editor, full screen. Not remembered across reloads. */
  zen: boolean;
  sections: Record<IdeSection, boolean>;
  /** Bookmarked lines (1-based) per repository key, then per path. */
  bookmarks: Record<string, Record<string, number[]>>;
  /** Files opened most recently first, per repository key. */
  recent: Record<string, string[]>;
  /** Tabs closed most recently first, per repository key (reopened with Alt+Shift+T). */
  closed: Record<string, string[]>;
  /** How Markdown files are shown, per buffer id (not remembered). */
  markdown: Record<string, MarkdownView>;
  /** The recent-files switcher (⌘E). */
  recentOpen: boolean;
  /** The Compare dialog: what is compared with the open file. */
  compare: CompareRequest | null;

  toggle: (name: IdeToggle, on?: boolean) => void;
  setZen: (on: boolean) => void;
  setSection: (id: IdeSection, open: boolean) => void;
  setBookmarks: (key: string, path: string, lines: number[]) => void;
  pushRecent: (key: string, path: string) => void;
  pushClosed: (key: string, path: string) => void;
  /** Takes the most recently closed path that is not open any more. */
  popClosed: (key: string, isOpen: (path: string) => boolean) => string | null;
  setMarkdown: (bufferId: string, view: MarkdownView) => void;
  setRecentOpen: (open: boolean) => void;
  setCompare: (request: CompareRequest | null) => void;
}

/** What the open file (`bufferId`) is compared with. */
export type CompareRequest =
  | { bufferId: string; kind: 'revision'; rev: string }
  | { bufferId: string; kind: 'text'; label: string; text: string; restorable: boolean }
  | { bufferId: string; kind: 'ask' };

export const useIdeStore = create<IdeState>()(
  persist(
    (set, get) => ({
      toggles: { gitGutter: true, blame: true, breadcrumbs: true, stickyScroll: true },
      zen: false,
      sections: { outline: true, bookmarks: false, timeline: false, todos: false },
      bookmarks: {},
      recent: {},
      closed: {},
      markdown: {},
      recentOpen: false,
      compare: null,

      toggle: (name, on) =>
        set((s) => ({ toggles: { ...s.toggles, [name]: on ?? !s.toggles[name] } })),
      setZen: (zen) => set({ zen }),
      setSection: (id, open) => set((s) => ({ sections: { ...s.sections, [id]: open } })),
      setBookmarks: (key, path, lines) =>
        set((s) => {
          const repo = { ...s.bookmarks[key] };
          if (lines.length) repo[path] = lines;
          else delete repo[path];
          return { bookmarks: { ...s.bookmarks, [key]: repo } };
        }),
      pushRecent: (key, path) =>
        set((s) => {
          const list = s.recent[key] ?? [];
          if (list[0] === path) return {};
          return {
            recent: {
              ...s.recent,
              [key]: [path, ...list.filter((p) => p !== path)].slice(0, MAX_RECENT),
            },
          };
        }),
      pushClosed: (key, path) =>
        set((s) => ({
          closed: {
            ...s.closed,
            [key]: [path, ...(s.closed[key] ?? []).filter((p) => p !== path)].slice(0, MAX_CLOSED),
          },
        })),
      popClosed: (key, isOpen) => {
        const list = get().closed[key] ?? [];
        const index = list.findIndex((p) => !isOpen(p));
        if (index < 0) return null;
        set((s) => ({ closed: { ...s.closed, [key]: list.filter((_, i) => i !== index) } }));
        return list[index]!;
      },
      setMarkdown: (bufferId, view) =>
        set((s) => ({ markdown: { ...s.markdown, [bufferId]: view } })),
      setRecentOpen: (recentOpen) => set({ recentOpen }),
      setCompare: (compare) => set({ compare }),
    }),
    {
      name: 'stark.friday.ide',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ toggles, sections, bookmarks, recent, closed }) => ({
        toggles,
        sections,
        bookmarks,
        recent,
        closed,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<IdeState>;
        return {
          ...current,
          ...saved,
          toggles: { ...current.toggles, ...saved.toggles },
          sections: { ...current.sections, ...saved.sections },
        };
      },
    },
  ),
);
