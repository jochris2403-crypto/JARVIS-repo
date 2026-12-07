import {
  ArrowUpRight,
  ListOrdered,
  TextCursorInput,
  Wrench,
  Bookmark,
  Braces,
  GitFork,
  Network,
  Search,
  Workflow,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Eye,
  FileClock,
  GitCompareArrows,
  GitCommitHorizontal,
  History,
  ListTodo,
  ListTree,
  Maximize,
  Navigation,
  PanelTop,
  RotateCcw,
  ScanEye,
  SquareSplitVertical,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import type { IdeCommand } from '../shortcuts';

export interface IdeCommandInfo {
  id: IdeCommand;
  label: string;
  icon: LucideIcon;
  /** Words the palette also matches. */
  keywords: string;
}

/** Every editor-feature command, in the order the palette lists them. */
export const IDE_COMMANDS: readonly IdeCommandInfo[] = [
  { id: 'recentFiles', label: 'Recent files', icon: FileClock, keywords: 'switcher history mru' },
  { id: 'reopenTab', label: 'Reopen closed tab', icon: RotateCcw, keywords: 'undo close' },
  { id: 'showOutline', label: 'Show outline', icon: ListTree, keywords: 'symbols structure' },
  { id: 'toggleBookmark', label: 'Toggle bookmark', icon: BookmarkPlus, keywords: 'mark line' },
  { id: 'nextBookmark', label: 'Next bookmark', icon: ChevronDown, keywords: 'mark' },
  { id: 'prevBookmark', label: 'Previous bookmark', icon: ChevronUp, keywords: 'mark' },
  { id: 'showBookmarks', label: 'Show bookmarks', icon: Bookmark, keywords: 'marks list' },
  {
    id: 'showTimeline',
    label: 'Show timeline',
    icon: History,
    keywords: 'local history saves commits',
  },
  { id: 'showTodos', label: 'Show TODOs', icon: ListTodo, keywords: 'fixme hack tasks' },
  { id: 'nextChange', label: 'Next change', icon: ChevronDown, keywords: 'diff git gutter hunk' },
  { id: 'prevChange', label: 'Previous change', icon: ChevronUp, keywords: 'diff git gutter hunk' },
  { id: 'peekChange', label: 'Peek change at cursor', icon: ScanEye, keywords: 'diff hunk revert' },
  {
    id: 'javaDeclaration',
    label: 'Java: Open Declaration',
    icon: ArrowUpRight,
    keywords: 'go to definition f3 navigate method class',
  },
  {
    id: 'javaImplementation',
    label: 'Java: Open Implementation',
    icon: GitFork,
    keywords: 'implementations override interface subclass',
  },
  {
    id: 'javaTypeDeclaration',
    label: 'Java: Open Type Declaration',
    icon: Braces,
    keywords: 'type definition class of variable',
  },
  {
    id: 'javaReferences',
    label: 'Java: References in workspace',
    icon: Search,
    keywords: 'find usages callers uses',
  },
  {
    id: 'javaCallHierarchy',
    label: 'Java: Call Hierarchy',
    icon: Workflow,
    keywords: 'callers callees incoming outgoing calls',
  },
  {
    id: 'javaTypeHierarchy',
    label: 'Java: Type Hierarchy',
    icon: Network,
    keywords: 'supertypes subtypes extends implements f4',
  },
  {
    id: 'javaRename',
    label: 'Java: Rename',
    icon: TextCursorInput,
    keywords: 'refactor rename symbol method class variable',
  },
  {
    id: 'javaQuickFix',
    label: 'Java: Quick Fix',
    icon: Wrench,
    keywords: 'code action fix error import cmd+1',
  },
  {
    id: 'javaOrganizeImports',
    label: 'Java: Organize Imports',
    icon: ListOrdered,
    keywords: 'imports unused missing sort',
  },
  { id: 'compareHead', label: 'Compare with HEAD', icon: GitCompareArrows, keywords: 'diff git' },
  {
    id: 'compareWith',
    label: 'Compare with branch, tag or commit…',
    icon: GitCommitHorizontal,
    keywords: 'diff revision',
  },
  {
    id: 'compareClipboard',
    label: 'Compare with clipboard',
    icon: ClipboardCopy,
    keywords: 'diff paste',
  },
  {
    id: 'toggleBlame',
    label: 'Toggle inline blame',
    icon: UserRound,
    keywords: 'annotate author git lens',
  },
  {
    id: 'toggleGitGutter',
    label: 'Toggle change markers',
    icon: SquareSplitVertical,
    keywords: 'git gutter diff',
  },
  {
    id: 'toggleBreadcrumbs',
    label: 'Toggle breadcrumbs',
    icon: Navigation,
    keywords: 'path symbols',
  },
  {
    id: 'toggleStickyScroll',
    label: 'Toggle sticky scroll',
    icon: PanelTop,
    keywords: 'scope header pin',
  },
  { id: 'markdownPreview', label: 'Markdown preview', icon: Eye, keywords: 'render md split' },
  {
    id: 'toggleZen',
    label: 'Zen mode',
    icon: Maximize,
    keywords: 'distraction free focus fullscreen',
  },
];
