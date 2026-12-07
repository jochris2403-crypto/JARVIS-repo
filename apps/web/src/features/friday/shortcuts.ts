import { isMac } from '@/lib/utils';

/** Commands F.R.I.D.A.Y. runs itself; everything else in the table is handled by the editor. */
export type FridayCommand =
  | 'quickOpen'
  | 'searchFiles'
  | 'find'
  | 'replace'
  | 'gotoLine'
  | 'save'
  | 'saveAll'
  | 'newFile'
  | 'closeTab'
  | 'nextTab'
  | 'prevTab'
  | 'nextConflict'
  | 'prevConflict'
  | 'goToSymbol'
  | 'nextMember'
  | 'prevMember'
  | 'formatDocument'
  | 'toggleTerminal'
  | 'newTerminal'
  | 'runSelection'
  | 'mentionClaude'
  | 'toggleChat'
  | 'addToChat'
  | IdeCommand;

/** The editor features of `ide/` (git gutter, blame, bookmarks, zen, compare…). */
export type IdeCommand =
  | 'nextChange'
  | 'prevChange'
  | 'peekChange'
  | 'compareHead'
  | 'compareWith'
  | 'compareClipboard'
  | 'toggleBlame'
  | 'toggleGitGutter'
  | 'toggleBookmark'
  | 'nextBookmark'
  | 'prevBookmark'
  | 'recentFiles'
  | 'reopenTab'
  | 'toggleZen'
  | 'markdownPreview'
  | 'toggleBreadcrumbs'
  | 'toggleStickyScroll'
  | 'showOutline'
  | 'showBookmarks'
  | 'showTimeline'
  | 'showTodos'
  | 'javaDeclaration'
  | 'javaImplementation'
  | 'javaTypeDeclaration'
  | 'javaReferences'
  | 'javaCallHierarchy'
  | 'javaTypeHierarchy'
  | 'javaRename'
  | 'javaQuickFix'
  | 'javaOrganizeImports';

export interface KeyCombo {
  /** ⌘ on macOS, Ctrl on Windows and Linux. */
  mod?: boolean;
  /** The Control key on every platform (macOS included). */
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  /** `KeyboardEvent.code` — layout-independent, and unaffected by ⌥ producing symbols on macOS. */
  code: string;
  /** Only offered on this platform. */
  platform?: 'mac' | 'other';
}

/** Groups in the order Settings lists them. */
export const SHORTCUT_GROUPS = [
  'Files',
  'Navigation',
  'Search',
  'Editing',
  'View',
  'Git',
  'Terminal',
  'Conflicts',
] as const;

export interface ShortcutDef {
  id: string;
  label: string;
  group: (typeof SHORTCUT_GROUPS)[number];
  /** Set when F.R.I.D.A.Y. handles the keys; unset for the editor's own bindings (listed for reference). */
  command?: FridayCommand;
  /**
   * Keys that only apply with the focus there (they may reuse keys the editor uses).
   * `java`: in a .java file; the editor's own keymap runs them (`zoho/java-editor.ts`),
   * and elsewhere the key keeps its usual meaning (F3 find next, ⌘⇧G find previous).
   */
  scope?: 'terminal' | 'java';
  combos: KeyCombo[];
}

/**
 * Every F.R.I.D.A.Y. shortcut. One table drives the key handling and the list in
 * Settings, so the two cannot drift apart. The editor's own keys follow Eclipse where
 * it has a binding (`editor/eclipse-keymap.ts`): ⌘D deletes the line, ⌘⌥↓ copies
 * lines, ⇧⏎ inserts a line below, ⌘⇧X / ⌘⇧Y change case, ⌘I corrects indentation. Keys browsers reserve and never pass to
 * a page (Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+PageUp/Down, ⌘H, ⌘Q) are avoided, except ⌘W /
 * Ctrl+W, which closes the tab when STARK runs in its own app window, with Alt+W as well.
 */
export const FRIDAY_SHORTCUTS: readonly ShortcutDef[] = [
  {
    id: 'quickOpen',
    label: 'Open file by name',
    group: 'Files',
    command: 'quickOpen',
    combos: [
      { mod: true, shift: true, code: 'KeyR' },
      { mod: true, code: 'KeyP' },
    ],
  },
  {
    id: 'save',
    label: 'Save',
    group: 'Files',
    command: 'save',
    combos: [{ mod: true, code: 'KeyS' }],
  },
  {
    id: 'saveAll',
    label: 'Save all',
    group: 'Files',
    command: 'saveAll',
    combos: [{ mod: true, shift: true, code: 'KeyS' }],
  },
  {
    id: 'newFile',
    label: 'New file',
    group: 'Files',
    command: 'newFile',
    combos: [{ alt: true, code: 'KeyN' }],
  },
  {
    id: 'closeTab',
    label: 'Close tab',
    group: 'Files',
    command: 'closeTab',
    // A browser tab keeps ⌘W / Ctrl+W for itself; they reach STARK when it runs as an
    // installed app (its own window). Alt+W works everywhere.
    combos: [
      { mod: true, code: 'KeyW' },
      { alt: true, code: 'KeyW' },
    ],
  },
  {
    id: 'nextTab',
    label: 'Next tab',
    group: 'Files',
    command: 'nextTab',
    combos: [
      { alt: true, code: 'PageDown' },
      { alt: true, shift: true, code: 'BracketRight' },
    ],
  },
  {
    id: 'prevTab',
    label: 'Previous tab',
    group: 'Files',
    command: 'prevTab',
    combos: [
      { alt: true, code: 'PageUp' },
      { alt: true, shift: true, code: 'BracketLeft' },
    ],
  },
  {
    id: 'searchFiles',
    label: 'Search in all files',
    group: 'Search',
    command: 'searchFiles',
    combos: [
      { ctrl: true, code: 'KeyH' },
      { mod: true, shift: true, code: 'KeyF' },
    ],
  },
  {
    id: 'find',
    label: 'Find in file',
    group: 'Search',
    command: 'find',
    combos: [
      { mod: true, code: 'KeyF' },
      { ctrl: true, code: 'KeyF', platform: 'mac' },
    ],
  },
  {
    id: 'replace',
    label: 'Find and replace in file',
    group: 'Search',
    command: 'replace',
    combos: [{ mod: true, alt: true, code: 'KeyF' }],
  },
  {
    id: 'findNext',
    label: 'Next / previous match',
    group: 'Search',
    combos: [{ code: 'F3' }, { shift: true, code: 'F3' }, { mod: true, code: 'KeyG' }],
  },
  {
    id: 'selectMatches',
    label: 'Select all matches',
    group: 'Search',
    combos: [{ mod: true, shift: true, code: 'KeyL' }],
  },
  {
    id: 'goToSymbol',
    label: 'Go to method / class in file',
    group: 'Navigation',
    command: 'goToSymbol',
    combos: [
      { mod: true, code: 'KeyO' },
      { mod: true, shift: true, code: 'KeyO' },
    ],
  },
  // Java (Eclipse keys, in .java files of a Zoho project while Java is ready; the editor
  // handles them, so outside Java F3 and ⌘⇧G stay find next / previous).
  {
    id: 'javaDeclaration',
    label: 'Java: Open Declaration (also ⌘/Ctrl-click)',
    group: 'Navigation',
    command: 'javaDeclaration',
    scope: 'java',
    combos: [{ code: 'F3' }],
  },
  {
    id: 'javaImplementation',
    label: 'Java: Open Implementation (also ⌘⌥/Ctrl+Alt-click)',
    group: 'Navigation',
    command: 'javaImplementation',
    scope: 'java',
    combos: [{ alt: true, code: 'F3' }],
  },
  {
    id: 'javaTypeDeclaration',
    label: 'Java: Open Type Declaration',
    group: 'Navigation',
    command: 'javaTypeDeclaration',
    scope: 'java',
    combos: [{ alt: true, shift: true, code: 'F3' }],
  },
  {
    id: 'javaReferences',
    label: 'Java: References in workspace',
    group: 'Navigation',
    command: 'javaReferences',
    scope: 'java',
    combos: [{ mod: true, shift: true, code: 'KeyG' }],
  },
  {
    id: 'javaCallHierarchy',
    label: 'Java: Call Hierarchy',
    group: 'Navigation',
    command: 'javaCallHierarchy',
    scope: 'java',
    combos: [{ ctrl: true, alt: true, code: 'KeyH' }],
  },
  {
    id: 'javaTypeHierarchy',
    label: 'Java: Type Hierarchy',
    group: 'Navigation',
    command: 'javaTypeHierarchy',
    scope: 'java',
    combos: [{ code: 'F4' }],
  },
  {
    id: 'javaRename',
    label: 'Java: Rename (everywhere it is used)',
    group: 'Editing',
    command: 'javaRename',
    scope: 'java',
    combos: [
      { mod: true, alt: true, code: 'KeyR' },
      { alt: true, shift: true, code: 'KeyR' },
    ],
  },
  {
    id: 'javaQuickFix',
    label: 'Java: Quick Fix',
    group: 'Editing',
    command: 'javaQuickFix',
    scope: 'java',
    combos: [
      { mod: true, code: 'Digit1' },
      { mod: true, code: 'Period' },
    ],
  },
  {
    id: 'javaOrganizeImports',
    label: 'Java: Organize Imports',
    group: 'Editing',
    command: 'javaOrganizeImports',
    scope: 'java',
    combos: [{ mod: true, shift: true, code: 'KeyO' }],
  },
  {
    id: 'nextMember',
    label: 'Next method / class',
    group: 'Navigation',
    command: 'nextMember',
    combos: [{ ctrl: true, shift: true, code: 'ArrowDown' }],
  },
  {
    id: 'prevMember',
    label: 'Previous method / class',
    group: 'Navigation',
    command: 'prevMember',
    combos: [{ ctrl: true, shift: true, code: 'ArrowUp' }],
  },
  {
    id: 'gotoLine',
    label: 'Go to line',
    group: 'Navigation',
    command: 'gotoLine',
    combos: [{ mod: true, code: 'KeyL' }],
  },
  {
    id: 'formatDocument',
    label: 'Format document (needs a formatter extension)',
    group: 'Editing',
    command: 'formatDocument',
    combos: [{ alt: true, shift: true, code: 'KeyF' }],
  },
  {
    id: 'undo',
    label: 'Undo / redo',
    group: 'Editing',
    combos: [
      { mod: true, code: 'KeyZ' },
      { mod: true, shift: true, code: 'KeyZ' },
      { mod: true, code: 'KeyY', platform: 'other' },
    ],
  },
  {
    id: 'deleteLine',
    label: 'Delete line',
    group: 'Editing',
    combos: [{ mod: true, code: 'KeyD' }],
  },
  {
    id: 'deleteToLineEnd',
    label: 'Delete to end of line',
    group: 'Editing',
    combos: [{ mod: true, shift: true, code: 'Delete' }],
  },
  {
    id: 'comment',
    label: 'Toggle line comment',
    group: 'Editing',
    combos: [
      { mod: true, code: 'Slash' },
      { mod: true, shift: true, code: 'KeyC' },
    ],
  },
  {
    id: 'blockComment',
    label: 'Toggle block comment',
    group: 'Editing',
    combos: [{ mod: true, shift: true, code: 'Slash' }],
  },
  {
    id: 'nextOccurrence',
    label: 'Add next occurrence to selection',
    group: 'Editing',
    combos: [{ mod: true, shift: true, code: 'KeyD' }],
  },
  {
    id: 'moveLine',
    label: 'Move line up / down',
    group: 'Editing',
    combos: [
      { alt: true, code: 'ArrowUp' },
      { alt: true, code: 'ArrowDown' },
    ],
  },
  {
    id: 'copyLine',
    label: 'Copy lines down / up',
    group: 'Editing',
    combos: [
      { mod: true, alt: true, code: 'ArrowDown' },
      { mod: true, alt: true, code: 'ArrowUp' },
      { alt: true, shift: true, code: 'ArrowDown' },
      { alt: true, shift: true, code: 'ArrowUp' },
    ],
  },
  {
    id: 'insertLine',
    label: 'Insert line below / above',
    group: 'Editing',
    combos: [
      { shift: true, code: 'Enter' },
      { mod: true, alt: true, code: 'Enter' },
    ],
  },
  {
    id: 'changeCase',
    label: 'To upper case / lower case',
    group: 'Editing',
    combos: [
      { mod: true, shift: true, code: 'KeyX' },
      { mod: true, shift: true, code: 'KeyY' },
    ],
  },
  {
    id: 'correctIndent',
    label: 'Correct indentation',
    group: 'Editing',
    combos: [{ mod: true, code: 'KeyI' }],
  },
  {
    id: 'matchingBracket',
    label: 'Go to matching bracket',
    group: 'Editing',
    combos: [{ mod: true, shift: true, code: 'KeyP' }],
  },
  {
    id: 'complete',
    label: 'Content assist (completions)',
    group: 'Editing',
    combos: [
      { ctrl: true, code: 'Space' },
      { alt: true, code: 'Slash' },
    ],
  },
  {
    id: 'indent',
    label: 'Indent / outdent',
    group: 'Editing',
    combos: [{ code: 'Tab' }, { shift: true, code: 'Tab' }],
  },
  {
    id: 'fold',
    label: 'Fold / unfold block',
    group: 'Editing',
    combos: [
      { mod: true, alt: true, code: 'BracketLeft', platform: 'mac' },
      { mod: true, alt: true, code: 'BracketRight', platform: 'mac' },
      { ctrl: true, shift: true, code: 'BracketLeft', platform: 'other' },
      { ctrl: true, shift: true, code: 'BracketRight', platform: 'other' },
    ],
  },
  {
    id: 'recentFiles',
    label: 'Recent files',
    group: 'Files',
    command: 'recentFiles',
    combos: [{ mod: true, code: 'KeyE' }],
  },
  {
    id: 'reopenTab',
    label: 'Reopen the last closed tab',
    group: 'Files',
    command: 'reopenTab',
    combos: [{ alt: true, shift: true, code: 'KeyT' }],
  },
  {
    id: 'toggleBookmark',
    label: 'Toggle bookmark',
    group: 'Navigation',
    command: 'toggleBookmark',
    combos: [{ ctrl: true, alt: true, code: 'KeyB' }],
  },
  {
    id: 'nextBookmark',
    label: 'Next bookmark',
    group: 'Navigation',
    command: 'nextBookmark',
    combos: [{ ctrl: true, alt: true, code: 'Period' }],
  },
  {
    id: 'prevBookmark',
    label: 'Previous bookmark',
    group: 'Navigation',
    command: 'prevBookmark',
    combos: [{ ctrl: true, alt: true, code: 'Comma' }],
  },
  {
    id: 'showOutline',
    label: 'Outline of the file',
    group: 'View',
    command: 'showOutline',
    combos: [{ ctrl: true, code: 'F12' }],
  },
  {
    id: 'showBookmarks',
    label: 'Bookmarks list',
    group: 'View',
    command: 'showBookmarks',
    combos: [{ shift: true, code: 'F11' }],
  },
  {
    id: 'showTimeline',
    label: 'Timeline (local history and commits of the file)',
    group: 'View',
    command: 'showTimeline',
    combos: [{ alt: true, shift: true, code: 'KeyH' }],
  },
  {
    id: 'showTodos',
    label: 'TODOs and FIXMEs in the repository',
    group: 'View',
    command: 'showTodos',
    combos: [{ ctrl: true, shift: true, code: 'F12' }],
  },
  {
    id: 'markdownPreview',
    label: 'Markdown preview beside the editor',
    group: 'View',
    command: 'markdownPreview',
    combos: [{ mod: true, shift: true, code: 'KeyV' }],
  },
  {
    id: 'toggleZen',
    label: 'Zen mode (only the editor)',
    group: 'View',
    command: 'toggleZen',
    combos: [{ ctrl: true, alt: true, code: 'KeyZ' }],
  },
  {
    id: 'nextChange',
    label: 'Next change since HEAD',
    group: 'Git',
    command: 'nextChange',
    combos: [{ alt: true, code: 'F5' }],
  },
  {
    id: 'prevChange',
    label: 'Previous change since HEAD',
    group: 'Git',
    command: 'prevChange',
    combos: [{ alt: true, shift: true, code: 'F5' }],
  },
  {
    id: 'peekChange',
    label: 'Show the change at the cursor inline (with Revert)',
    group: 'Git',
    command: 'peekChange',
    combos: [{ ctrl: true, alt: true, code: 'KeyG' }],
  },
  {
    id: 'compareHead',
    label: 'Compare the file with HEAD',
    group: 'Git',
    command: 'compareHead',
    combos: [{ ctrl: true, alt: true, code: 'KeyD' }],
  },
  {
    id: 'compareWith',
    label: 'Compare the file with a branch or commit',
    group: 'Git',
    command: 'compareWith',
    combos: [{ ctrl: true, alt: true, shift: true, code: 'KeyD' }],
  },
  {
    id: 'toggleBlame',
    label: 'Show / hide inline blame',
    group: 'Git',
    command: 'toggleBlame',
    combos: [{ alt: true, shift: true, code: 'KeyB' }],
  },
  {
    id: 'toggleGitGutter',
    label: 'Show / hide change markers',
    group: 'Git',
    command: 'toggleGitGutter',
    combos: [{ ctrl: true, alt: true, shift: true, code: 'KeyG' }],
  },
  {
    id: 'compareClipboard',
    label: 'Compare the file with the clipboard',
    group: 'Git',
    command: 'compareClipboard',
    combos: [{ ctrl: true, alt: true, shift: true, code: 'KeyC' }],
  },
  {
    id: 'toggleBreadcrumbs',
    label: 'Show / hide breadcrumbs',
    group: 'View',
    command: 'toggleBreadcrumbs',
    combos: [{ ctrl: true, alt: true, shift: true, code: 'KeyN' }],
  },
  {
    id: 'toggleStickyScroll',
    label: 'Show / hide sticky scroll',
    group: 'View',
    command: 'toggleStickyScroll',
    combos: [{ ctrl: true, alt: true, shift: true, code: 'KeyS' }],
  },
  {
    id: 'toggleTerminal',
    label: 'Show / focus / hide the terminal',
    group: 'Terminal',
    command: 'toggleTerminal',
    combos: [{ ctrl: true, code: 'Backquote' }],
  },
  {
    id: 'newTerminal',
    label: 'New terminal',
    group: 'Terminal',
    command: 'newTerminal',
    combos: [{ ctrl: true, shift: true, code: 'Backquote' }],
  },
  {
    id: 'runSelection',
    label: 'Run the selection (or line) in the terminal',
    group: 'Terminal',
    command: 'runSelection',
    combos: [{ mod: true, shift: true, code: 'Enter' }],
  },
  {
    id: 'toggleChat',
    label: 'Show / focus / hide the chat',
    group: 'Terminal',
    command: 'toggleChat',
    combos: [{ ctrl: true, alt: true, code: 'KeyI' }],
  },
  {
    id: 'addToChat',
    label: 'Add the selection (or the file) to the chat',
    group: 'Terminal',
    command: 'addToChat',
    combos: [{ ctrl: true, alt: true, code: 'KeyL' }],
  },
  {
    id: 'mentionClaude',
    label: 'Send the selection (or line) to Claude Code',
    group: 'Terminal',
    command: 'mentionClaude',
    combos: [{ mod: true, alt: true, code: 'KeyK' }],
  },
  {
    id: 'terminalFind',
    label: 'Find in terminal output',
    group: 'Terminal',
    scope: 'terminal',
    combos: [{ mod: true, code: 'KeyF' }],
  },
  {
    id: 'terminalClear',
    label: 'Clear the terminal',
    group: 'Terminal',
    scope: 'terminal',
    combos: [
      { mod: true, code: 'KeyK', platform: 'mac' },
      { ctrl: true, shift: true, code: 'KeyK', platform: 'other' },
    ],
  },
  {
    id: 'terminalZoom',
    label: 'Terminal text larger / smaller / reset',
    group: 'Terminal',
    scope: 'terminal',
    combos: [
      { mod: true, code: 'Equal' },
      { mod: true, code: 'Minus' },
      { mod: true, code: 'Digit0' },
    ],
  },
  {
    id: 'terminalCopy',
    label: 'Copy the selection',
    group: 'Terminal',
    scope: 'terminal',
    combos: [
      { mod: true, code: 'KeyC', platform: 'mac' },
      { ctrl: true, shift: true, code: 'KeyC', platform: 'other' },
    ],
  },
  {
    id: 'nextConflict',
    label: 'Next conflict',
    group: 'Conflicts',
    command: 'nextConflict',
    combos: [{ code: 'F7' }, { alt: true, shift: true, code: 'KeyN' }],
  },
  {
    id: 'prevConflict',
    label: 'Previous conflict',
    group: 'Conflicts',
    command: 'prevConflict',
    combos: [
      { shift: true, code: 'F7' },
      { alt: true, shift: true, code: 'KeyP' },
    ],
  },
];

const onPlatform = (combo: KeyCombo, mac: boolean) =>
  !combo.platform || combo.platform === (mac ? 'mac' : 'other');

/** The combos that apply on this platform. */
export function combosFor(def: ShortcutDef, mac = isMac): KeyCombo[] {
  return def.combos.filter((c) => onPlatform(c, mac));
}

export interface KeyLike {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function matchesCombo(event: KeyLike, combo: KeyCombo, mac = isMac): boolean {
  if (!onPlatform(combo, mac)) return false;
  const wantMeta = mac && !!combo.mod;
  const wantCtrl = (!mac && !!combo.mod) || !!combo.ctrl;
  return (
    event.code === combo.code &&
    event.metaKey === wantMeta &&
    event.ctrlKey === wantCtrl &&
    event.altKey === !!combo.alt &&
    event.shiftKey === !!combo.shift
  );
}

/** The Java command (editor-scoped) these keys run, if any. */
export function javaCommandForEvent(event: KeyLike, mac = isMac): FridayCommand | null {
  for (const def of FRIDAY_SHORTCUTS) {
    if (def.scope !== 'java') continue;
    if (def.command && def.combos.some((c) => matchesCombo(event, c, mac))) return def.command;
  }
  return null;
}

/** The F.R.I.D.A.Y. command these keys run, if any. */
export function commandForEvent(event: KeyLike, mac = isMac): FridayCommand | null {
  for (const def of FRIDAY_SHORTCUTS) {
    // Java keys belong to the editor (see `scope`).
    if (def.scope === 'java') continue;
    if (def.command && def.combos.some((c) => matchesCombo(event, c, mac))) return def.command;
  }
  return null;
}

const CODE_LABELS: Record<string, string> = {
  Slash: '/',
  Period: '.',
  Comma: ',',
  BracketLeft: '[',
  BracketRight: ']',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Tab: 'Tab',
  Backquote: '`',
  Enter: 'Enter',
  Equal: '=',
  Minus: '-',
  Delete: 'Del',
  Space: 'Space',
};

function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return CODE_LABELS[code] ?? code;
}

/** Key caps for display, in each platform's conventional order: ⌃⌥⇧⌘ on macOS, Ctrl+Alt+Shift elsewhere. */
export function comboKeys(combo: KeyCombo, mac = isMac): string[] {
  const keys: string[] = [];
  if (mac) {
    if (combo.ctrl) keys.push('⌃');
    if (combo.alt) keys.push('⌥');
    if (combo.shift) keys.push('⇧');
    if (combo.mod) keys.push('⌘');
  } else {
    if (combo.mod || combo.ctrl) keys.push('Ctrl');
    if (combo.alt) keys.push('Alt');
    if (combo.shift) keys.push('Shift');
  }
  keys.push(keyLabel(combo.code));
  return keys;
}

/** e.g. "⌘⇧R" or "Ctrl+Shift+R", for tooltips and hints. */
export function comboText(combo: KeyCombo, mac = isMac): string {
  return comboKeys(combo, mac).join(mac ? '' : '+');
}

/** The first applicable combo of a shortcut, as text. */
export function shortcutHint(id: string, mac = isMac): string {
  const def = FRIDAY_SHORTCUTS.find((d) => d.id === id);
  const combo = def ? combosFor(def, mac)[0] : undefined;
  return combo ? comboText(combo, mac) : '';
}
