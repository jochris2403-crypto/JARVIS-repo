import type { EditorView } from '@codemirror/view';
import { fridayViewPath } from '@/app/modules';
import { notify } from '@/lib/notify';
import { isGitTarget, keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { editorStates, getActiveView, useFridayStore } from '../friday-store';
import type { IdeCommand } from '../shortcuts';
import { gotoBookmark, toggleBookmark } from './bookmarks';
import { gotoChange, peekAtCursor } from './git-gutter';
import { useIdeStore, type IdeSection } from './ide-store';
import { setIdeToggle } from './runtime';
import {
  atCursor,
  findReferences,
  openCallHierarchy,
  openDeclaration,
  openImplementation,
  openTypeDeclaration,
  openTypeHierarchy,
} from '../../zoho/java-nav';
import { organizeImports, quickFix, renameSymbol } from '../../zoho/java-edit';

type Navigate = (to: string) => void;

/** The buffer on screen (a tab, or the file of E.D.I.T.H.'s Conflicts view). */
function activeBuffer(): { id: string; view: EditorView } | null {
  const view = getActiveView();
  if (!view) return null;
  for (const [id, state] of editorStates) if (state === view.state) return { id, view };
  return null;
}

const MARKDOWN = /\.(md|markdown|mdx)$/i;

/** Opens the explorer with one of its sections expanded and scrolled into view. */
function showSection(section: IdeSection, navigate: Navigate) {
  useIdeStore.getState().setSection(section, true);
  navigate(fridayViewPath('explorer'));
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(`[data-ide-section="${section}"]`)
      ?.scrollIntoView({ block: 'nearest' }),
  );
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(`[data-ide-section="${section}"] [data-autofocus]`)
      ?.focus(),
  );
}

/** Runs one of the editor-feature commands (keys, palette, menus). */
export function runIdeCommand(command: IdeCommand, navigate: Navigate): void {
  const ide = useIdeStore.getState();
  const active = activeBuffer();
  switch (command) {
    case 'nextChange':
    case 'prevChange':
      if (active && !gotoChange(active.view, command === 'nextChange' ? 1 : -1)) {
        notify('info', 'No changes since HEAD in this file');
      }
      return;
    case 'peekChange':
      if (active && !peekAtCursor(active.view)) notify('info', 'No change at the cursor');
      return;
    case 'javaDeclaration':
      return atCursor(active?.view ?? null, openDeclaration);
    case 'javaImplementation':
      return atCursor(active?.view ?? null, openImplementation);
    case 'javaTypeDeclaration':
      return atCursor(active?.view ?? null, openTypeDeclaration);
    case 'javaReferences':
      return atCursor(active?.view ?? null, findReferences);
    case 'javaCallHierarchy':
      return atCursor(active?.view ?? null, (v, p) => openCallHierarchy(v, p));
    case 'javaTypeHierarchy':
      return atCursor(active?.view ?? null, (v, p) => openTypeHierarchy(v, p));
    case 'javaRename':
      if (active) void renameSymbol(active.view);
      return;
    case 'javaQuickFix':
      if (active) void quickFix(active.view);
      return;
    case 'javaOrganizeImports':
      if (active) void organizeImports(active.view);
      return;
    case 'compareHead':
      if (active && !isGitTarget(useFridayStore.getState().buffers[active.id]?.target)) {
        notify('info', 'This folder has no Git, so there is no HEAD to compare with');
        return;
      }
      if (active) ide.setCompare({ bufferId: active.id, kind: 'revision', rev: 'HEAD' });
      return;
    case 'compareWith':
      if (active) ide.setCompare({ bufferId: active.id, kind: 'ask' });
      return;
    case 'compareClipboard':
      if (!active) return;
      void navigator.clipboard
        .readText()
        .then((text) =>
          ide.setCompare({
            bufferId: active.id,
            kind: 'text',
            label: 'Clipboard',
            text,
            restorable: false,
          }),
        )
        .catch(() => notify('warning', 'The browser did not allow reading the clipboard'));
      return;
    case 'toggleBlame':
      setIdeToggle('blame');
      return;
    case 'toggleGitGutter':
      setIdeToggle('gitGutter');
      return;
    case 'toggleBreadcrumbs':
      setIdeToggle('breadcrumbs');
      return;
    case 'toggleStickyScroll':
      setIdeToggle('stickyScroll');
      return;
    case 'toggleBookmark':
      if (active) toggleBookmark(active.view);
      return;
    case 'nextBookmark':
    case 'prevBookmark':
      if (active && !gotoBookmark(active.view, command === 'nextBookmark' ? 1 : -1)) {
        showSection('bookmarks', navigate);
      }
      return;
    case 'recentFiles':
      ide.setRecentOpen(true);
      return;
    case 'reopenTab': {
      const key = keyOf(selectFridayTarget(useEdithStore.getState()));
      if (!key) return;
      const store = useFridayStore.getState();
      const open = new Set((store.tabs[key] ?? []).map((id) => store.buffers[id]?.path));
      const path = ide.popClosed(key, (p) => open.has(p));
      if (path) void store.open(path);
      else notify('info', 'No closed tab to reopen');
      return;
    }
    case 'toggleZen':
      ide.setZen(!ide.zen);
      return;
    case 'markdownPreview': {
      if (!active) return;
      const path = useFridayStore.getState().buffers[active.id]?.path ?? '';
      if (!MARKDOWN.test(path)) {
        notify('info', 'The preview is for Markdown files (.md)');
        return;
      }
      const current = ide.markdown[active.id] ?? 'code';
      ide.setMarkdown(active.id, current === 'code' ? 'split' : 'code');
      return;
    }
    case 'showOutline':
      showSection('outline', navigate);
      return;
    case 'showBookmarks':
      showSection('bookmarks', navigate);
      return;
    case 'showTimeline':
      showSection('timeline', navigate);
      return;
    case 'showTodos':
      showSection('todos', navigate);
      return;
  }
}

export const isMarkdownPath = (path: string) => MARKDOWN.test(path);
