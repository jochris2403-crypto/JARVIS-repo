import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  LanguageDescription,
  type LanguageSupport,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { addonsCompartment, currentAddons } from '../extensions/addons';
import { isEnabled } from '../extensions/extensions-store';
import { JSP_FILES } from '../extensions/registry';
import { conflictField } from './conflicts';
import { eclipseKeymap } from './eclipse-keymap';
import { starkEditorTheme, starkHighlight } from './theme';

/** Per-buffer language, swapped in once its parser has loaded. */
export const languageCompartment = new Compartment();

export interface BufferOptions {
  /** `\r\n` keeps Windows line endings intact on save. */
  eol: '\n' | '\r\n';
  readOnly: boolean;
}

/** Everything every editor state shares. The keymaps here are the ones Settings lists as editor shortcuts. */
function baseExtensions(): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ activateOnTyping: false }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([
      ...eclipseKeymap,
      indentWithTab,
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
    ]),
    starkEditorTheme,
    starkHighlight,
    conflictField,
  ];
}

export function createBufferState(
  doc: string | Text,
  options: BufferOptions,
  extra: Extension[] = [],
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      baseExtensions(),
      EditorState.lineSeparator.of(options.eol),
      EditorState.readOnly.of(options.readOnly),
      EditorView.editable.of(!options.readOnly),
      languageCompartment.of([]),
      addonsCompartment.of(currentAddons()),
      extra,
    ],
  });
}

const loaded = new Map<string, Promise<LanguageSupport | null>>();

/** The language for a file name, loaded on demand (each grammar is its own chunk). */
export function loadLanguage(path: string): Promise<LanguageSupport | null> {
  const name = path.split('/').pop() ?? path;
  // JSP Language Support: HTML (with its embedded JavaScript and CSS) for JSP pages.
  if (JSP_FILES.test(name) && isEnabled('jsp-language')) {
    let jsp = loaded.get('JSP');
    if (!jsp) {
      jsp = import('@codemirror/lang-html').then((m) => m.html()).catch(() => null);
      loaded.set('JSP', jsp);
    }
    return jsp;
  }
  const desc = LanguageDescription.matchFilename(languages, name);
  if (!desc) return Promise.resolve(null);
  let p = loaded.get(desc.name);
  if (!p) {
    p = desc.load().catch(() => null);
    loaded.set(desc.name, p);
  }
  return p;
}

/** A readable language name for the status bar. */
export function languageName(path: string): string {
  const name = path.split('/').pop() ?? path;
  if (JSP_FILES.test(name)) return isEnabled('jsp-language') ? 'JSP' : 'JSP (plain text)';
  return LanguageDescription.matchFilename(languages, name)?.name ?? 'Plain text';
}
