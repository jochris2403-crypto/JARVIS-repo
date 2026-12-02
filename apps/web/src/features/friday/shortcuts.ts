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
  | 'toggleChat';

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
  'Terminal',
  'Conflicts',
] as const;

export interface ShortcutDef {
  id: string;
  label: string;
  group: (typeof SHORTCUT_GROUPS)[number];
  /** Set when F.R.I.D.A.Y. handles the keys; unset for the editor's own bindings (listed for reference). */
  command?: FridayCommand;
  /** Keys that only apply with the focus there (they may reuse keys the editor uses). */
  scope?: 'terminal';
  combos: KeyCombo[];
}

/**
 * Every F.R.I.D.A.Y. shortcut. One table drives the key handling and the list in
 * Settings, so the two cannot drift apart. Keys browsers reserve and never pass to
 * a page (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+PageUp/Down, ⌘H, ⌘Q) are avoided.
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
    combos: [{ alt: true, code: 'KeyW' }],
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
    id: 'comment',
    label: 'Toggle comment',
    group: 'Editing',
    combos: [{ mod: true, code: 'Slash' }],
  },
  {
    id: 'nextOccurrence',
    label: 'Add next occurrence to selection',
    group: 'Editing',
    combos: [{ mod: true, code: 'KeyD' }],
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
    label: 'Duplicate line',
    group: 'Editing',
    combos: [{ alt: true, shift: true, code: 'ArrowDown' }],
  },
  {
    id: 'deleteLine',
    label: 'Delete line',
    group: 'Editing',
    combos: [{ mod: true, shift: true, code: 'KeyK' }],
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
    label: 'Show / focus / hide the Claude chat',
    group: 'Terminal',
    command: 'toggleChat',
    combos: [{ ctrl: true, alt: true, code: 'KeyI' }],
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

/** The F.R.I.D.A.Y. command these keys run, if any. */
export function commandForEvent(event: KeyLike, mac = isMac): FridayCommand | null {
  for (const def of FRIDAY_SHORTCUTS) {
    if (def.command && def.combos.some((c) => matchesCombo(event, c, mac))) return def.command;
  }
  return null;
}

const CODE_LABELS: Record<string, string> = {
  Slash: '/',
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
