import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/**
 * The editor takes every colour from STARK's CSS variables, so it follows the
 * chosen theme (light, dark and the Marvel palettes) without its own theme set.
 */
const mix = (color: string, amount: number, base = 'var(--fg)') =>
  `color-mix(in oklab, ${color} ${amount}%, ${base})`;

export const starkEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg)',
    color: 'var(--fg)',
    fontSize: 'var(--text-sm)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
  },
  '.cm-content': { caretColor: 'var(--accent)', padding: '6px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
    { backgroundColor: 'color-mix(in oklab, var(--accent) 28%, transparent) !important' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--fg) 4%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in oklab, var(--accent) 16%, transparent)' },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in oklab, var(--warning) 30%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--warning) 60%, transparent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in oklab, var(--accent) 40%, transparent)',
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'color-mix(in oklab, var(--accent) 22%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--accent) 50%, transparent)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--surface)',
    color: 'var(--fg-subtle)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface-hover)', color: 'var(--fg)' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--surface-raised)',
    border: '1px solid var(--border-strong)',
    color: 'var(--fg-muted)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--surface-overlay)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--fg)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent-muted)',
    color: 'var(--fg)',
  },
  // Search / replace / go-to-line panels.
  '.cm-panels': {
    backgroundColor: 'var(--surface)',
    color: 'var(--fg)',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--text-xs)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panel.cm-search, .cm-panel.cm-goto-line': {
    position: 'relative',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '6px 32px 6px 10px',
  },
  '.cm-panel.cm-goto-line form': { display: 'flex', alignItems: 'center', gap: '6px' },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: 0, content: '""' },
  '.cm-panel input[type=text], .cm-textfield': {
    backgroundColor: 'var(--surface-raised)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--fg)',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-xs)',
    height: '26px',
    width: '240px',
    margin: '0',
    padding: '0 8px',
    outline: 'none',
  },
  '.cm-panel input[type=text]:focus, .cm-textfield:focus': {
    borderColor: 'var(--accent)',
    boxShadow: '0 0 0 2px color-mix(in oklab, var(--accent) 25%, transparent)',
  },
  '.cm-panel button, .cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--surface-raised)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--fg)',
    cursor: 'pointer',
    fontSize: 'var(--text-xs)',
    height: '26px',
    margin: '0',
    padding: '0 10px',
    textTransform: 'capitalize',
  },
  '.cm-panel button:hover, .cm-button:hover': { backgroundColor: 'var(--surface-hover)' },
  '.cm-panel label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    color: 'var(--fg-muted)',
    cursor: 'pointer',
    fontSize: 'var(--text-xs)',
    margin: '0 2px',
    textTransform: 'capitalize',
  },
  '.cm-panel input[type=checkbox]': {
    accentColor: 'var(--accent)',
    margin: '0',
    width: '13px',
    height: '13px',
  },
  '.cm-panel.cm-search [name=close], .cm-panel .cm-dialog-close': {
    position: 'absolute',
    top: '6px',
    right: '8px',
    color: 'var(--fg-muted)',
    cursor: 'pointer',
    fontSize: '16px',
    lineHeight: '1',
    background: 'none',
    border: 'none',
    padding: '2px 4px',
    height: 'auto',
  },

  // Conflict blocks (see conflicts.ts).
  '.cm-cf-ours': { backgroundColor: 'color-mix(in oklab, var(--success) 12%, transparent)' },
  '.cm-cf-base': { backgroundColor: 'color-mix(in oklab, var(--fg) 6%, transparent)' },
  '.cm-cf-theirs': { backgroundColor: 'color-mix(in oklab, var(--accent) 12%, transparent)' },
  '.cm-cf-marker': { color: 'var(--fg-subtle)', fontWeight: '600' },
  '.cm-cf-marker-ours': { backgroundColor: 'color-mix(in oklab, var(--success) 26%, transparent)' },
  '.cm-cf-marker-base': { backgroundColor: 'color-mix(in oklab, var(--fg) 12%, transparent)' },
  '.cm-cf-marker-middle': { backgroundColor: 'color-mix(in oklab, var(--fg) 10%, transparent)' },
  '.cm-cf-marker-theirs': {
    backgroundColor: 'color-mix(in oklab, var(--accent) 26%, transparent)',
  },
  '.cm-cf-actions': {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px 8px 3px 6px',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--text-2xs)',
    color: 'var(--fg-muted)',
    backgroundColor: 'color-mix(in oklab, var(--warning) 14%, var(--bg))',
    borderTop: '1px solid color-mix(in oklab, var(--warning) 45%, transparent)',
  },
  '.cm-cf-actions strong': { color: 'var(--warning)', marginRight: '6px', fontWeight: '600' },
  '.cm-cf-actions button': {
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--fg)',
    padding: '0 7px',
    lineHeight: '18px',
    cursor: 'pointer',
  },
  '.cm-cf-actions button:hover': { backgroundColor: 'var(--surface-hover)' },
  '.cm-cf-actions .cm-cf-ours-btn': {
    borderColor: 'color-mix(in oklab, var(--success) 55%, transparent)',
  },
  '.cm-cf-actions .cm-cf-theirs-btn': {
    borderColor: 'color-mix(in oklab, var(--accent) 55%, transparent)',
  },
});

export const starkHighlight = syntaxHighlighting(
  HighlightStyle.define([
    {
      tag: [t.keyword, t.moduleKeyword, t.controlKeyword, t.operatorKeyword],
      color: 'var(--accent)',
    },
    { tag: [t.definitionKeyword, t.modifier], color: 'var(--accent)', fontStyle: 'italic' },
    { tag: [t.string, t.special(t.string), t.character], color: 'var(--success)' },
    { tag: [t.regexp, t.escape], color: mix('var(--success)', 70, 'var(--warning)') },
    { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--warning)' },
    {
      tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
      color: 'var(--fg-subtle)',
      fontStyle: 'italic',
    },
    {
      tag: [t.function(t.variableName), t.function(t.propertyName)],
      color: mix('var(--accent)', 55),
    },
    { tag: [t.typeName, t.className, t.namespace], color: mix('var(--warning)', 65) },
    { tag: [t.tagName], color: 'var(--danger)' },
    { tag: [t.attributeName, t.propertyName], color: mix('var(--fg)', 80, 'var(--accent)') },
    { tag: [t.definition(t.variableName)], color: 'var(--fg)' },
    { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--fg-muted)' },
    { tag: [t.meta, t.annotation, t.processingInstruction], color: mix('var(--danger)', 60) },
    { tag: t.heading, color: 'var(--accent)', fontWeight: '700' },
    { tag: t.strong, fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.link, color: 'var(--accent)', textDecoration: 'underline' },
    { tag: [t.inserted], color: 'var(--success)' },
    { tag: [t.deleted], color: 'var(--danger)' },
    { tag: t.invalid, color: 'var(--danger)' },
  ]),
);
