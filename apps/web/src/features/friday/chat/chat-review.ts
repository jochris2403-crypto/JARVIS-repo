import type { ChatHunk } from '@jarvis/shared';
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  showTooltip,
  WidgetType,
  type DecorationSet,
  type Tooltip,
} from '@codemirror/view';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { editorStates, reconfigureStates, useFridayStore } from '../friday-store';
import { bufferPathFacet } from '../ide/sticky-scroll';
import { shortcutHint } from '../shortcuts';
import { resolveChange } from './chat-client';
import { addSelectionToChat } from './chat-context';
import { useChatStore } from './chat-store';

/**
 * The agent's changes in the editor itself: each change shows what it took out (red)
 * and put in (green) with its own Keep and Undo. And a small "Add to chat" button over
 * a selection.
 */

interface Review {
  conversation: string;
  path: string;
  hunks: ChatHunk[];
}

const setReview = StateEffect.define<Review | null>();

function currentConversation(): string | null {
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  return key ? (useChatStore.getState().conversationByTarget[key] ?? null) : null;
}

/** The changes waiting in one file of the current conversation. */
function reviewFor(path: string | null): Review | null {
  if (!path) return null;
  const conversation = currentConversation();
  if (!conversation) return null;
  const file = useChatStore.getState().changes[conversation]?.find((f) => f.path === path);
  if (!file || file.binary || file.hunks.length === 0) return null;
  return { conversation, path, hunks: file.hunks };
}

class ActionsWidget extends WidgetType {
  constructor(
    readonly review: Review,
    readonly hunk: ChatHunk,
  ) {
    super();
  }
  override eq(other: ActionsWidget) {
    return other.hunk.id === this.hunk.id && other.review.conversation === this.review.conversation;
  }
  override toDOM() {
    const bar = document.createElement('div');
    bar.className = 'cm-chat-actions';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Agent change');
    const label = document.createElement('span');
    label.textContent =
      this.hunk.removed.length && this.hunk.added.length
        ? 'Changed by the agent'
        : this.hunk.added.length
          ? 'Added by the agent'
          : 'Removed by the agent';
    bar.append(label);
    for (const [action, text] of [
      ['keep', 'Keep'],
      ['undo', 'Undo'],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `cm-chat-${action}`;
      button.textContent = text;
      button.setAttribute('aria-label', `${text} this change`);
      button.onmousedown = (e) => e.preventDefault();
      button.onclick = (e) => {
        e.preventDefault();
        resolveChange(this.review.conversation, action, this.review.path, this.hunk.id);
      };
      bar.append(button);
    }
    return bar;
  }
  override ignoreEvent() {
    return true;
  }
}

class RemovedWidget extends WidgetType {
  constructor(readonly lines: string[]) {
    super();
  }
  override eq(other: RemovedWidget) {
    return other.lines.join('\n') === this.lines.join('\n');
  }
  override toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-chat-removed';
    box.setAttribute('aria-label', 'Removed lines');
    for (const line of this.lines) {
      const row = document.createElement('div');
      row.textContent = line || ' ';
      box.append(row);
    }
    return box;
  }
}

/** Decorations for the changes whose new lines are what the editor shows right now. */
function decorate(state: EditorState, review: Review | null): DecorationSet {
  if (!review) return Decoration.none;
  const doc = state.doc;
  const ranges = [];
  for (const h of review.hunks) {
    // The buffer may not have the agent's text yet (it reloads), or the user changed it.
    const matches =
      h.newStart + h.newLines - 1 <= doc.lines &&
      h.added.every((text, i) => doc.line(h.newStart + i).text === text.replace(/\r$/, ''));
    if (!matches) continue;
    // Where the change sits: its first new line, or after line newStart for a removal.
    const at =
      h.newLines > 0
        ? doc.line(h.newStart).from
        : h.newStart >= doc.lines
          ? doc.length
          : doc.line(h.newStart + 1).from;
    const after = h.newLines === 0 && h.newStart >= doc.lines;
    ranges.push(
      Decoration.widget({
        widget: new ActionsWidget(review, h),
        block: true,
        side: after ? 1 : -1,
      }).range(at),
    );
    if (h.removed.length) {
      ranges.push(
        Decoration.widget({
          widget: new RemovedWidget(h.removed.map((l) => l.replace(/\r$/, ''))),
          block: true,
          side: after ? 2 : -1,
        }).range(at),
      );
    }
    for (let i = 0; i < h.newLines; i++) {
      ranges.push(Decoration.line({ class: 'cm-chat-added' }).range(doc.line(h.newStart + i).from));
    }
  }
  return Decoration.set(ranges, true);
}

const reviewField = StateField.define<{ review: Review | null; deco: DecorationSet }>({
  create(state) {
    const review = reviewFor(state.facet(bufferPathFacet));
    return { review, deco: decorate(state, review) };
  },
  update(value, tr) {
    let review = value.review;
    for (const e of tr.effects) if (e.is(setReview)) review = e.value;
    if (review === value.review && !tr.docChanged) return value;
    return { review, deco: decorate(tr.state, review) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** "Add to chat" over a non-empty selection. */
const selectionTooltip = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    if (!tr.docChanged && !tr.selection) return tip;
    const sel = tr.state.selection.main;
    if (sel.empty || tr.state.selection.ranges.length > 1) return null;
    if (tip && tip.pos === sel.head) return tip;
    return {
      pos: sel.head,
      above: sel.head === sel.from,
      strictSide: false,
      arrow: false,
      create: (view) => {
        const dom = document.createElement('div');
        dom.className = 'cm-chat-add';
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Add to chat';
        const hint = shortcutHint('addToChat');
        button.title = hint
          ? `Add the selection to the chat (${hint})`
          : 'Add the selection to the chat';
        button.setAttribute('aria-label', 'Add the selection to the chat');
        // Keep the selection: the click must not move the cursor.
        button.onmousedown = (e) => e.preventDefault();
        button.onclick = () => addSelectionToChat(view);
        dom.append(button);
        return { dom };
      },
    };
  },
  provide: (f) => showTooltip.from(f),
});

const theme = EditorView.baseTheme({
  '.cm-chat-added': {
    backgroundColor: 'color-mix(in srgb, var(--color-success, #2ea043) 16%, transparent)',
  },
  '.cm-chat-removed': {
    backgroundColor: 'color-mix(in srgb, var(--color-danger, #f85149) 14%, transparent)',
    color: 'var(--color-fg-muted, #999)',
    textDecoration: 'line-through',
    textDecorationColor: 'color-mix(in srgb, var(--color-danger, #f85149) 50%, transparent)',
    padding: '0 0 0 6px',
    whiteSpace: 'pre',
  },
  '.cm-chat-actions': {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '1px 6px',
    fontFamily: 'var(--font-sans, system-ui)',
    fontSize: '11px',
    color: 'var(--color-fg-muted, #999)',
    borderTop: '1px solid color-mix(in srgb, var(--color-accent, #4c8dff) 40%, transparent)',
  },
  '.cm-chat-actions button': {
    font: 'inherit',
    padding: '0 6px',
    borderRadius: '3px',
    cursor: 'pointer',
    border: '1px solid var(--color-border-strong, #555)',
    background: 'var(--color-surface-raised, #222)',
    color: 'var(--color-fg, #eee)',
  },
  '.cm-chat-actions .cm-chat-keep': {
    background: 'var(--color-accent, #4c8dff)',
    borderColor: 'transparent',
    color: 'var(--color-accent-fg, #fff)',
  },
  '.cm-tooltip.cm-tooltip-chat, .cm-chat-add': { border: 'none', background: 'transparent' },
  '.cm-chat-add button': {
    fontFamily: 'var(--font-sans, system-ui)',
    fontSize: '11px',
    padding: '1px 8px',
    borderRadius: '4px',
    cursor: 'pointer',
    border: '1px solid var(--color-border-strong, #555)',
    background: 'var(--color-surface-raised, #222)',
    color: 'var(--color-fg, #eee)',
    boxShadow: '0 2px 6px rgb(0 0 0 / 0.25)',
  },
});

let syncing = false;

/** Pushes each open file's changes into its editor whenever the review changes. */
function startSync() {
  if (syncing) return;
  syncing = true;
  const shown = new Map<string, string>();
  const push = () => {
    reconfigureStates((id, state) => {
      const path = state.facet(bufferPathFacet);
      const review = reviewFor(path);
      const sig = review ? `${review.conversation}|${review.hunks.map((h) => h.id).join(',')}` : '';
      if ((shown.get(id) ?? '') === sig) return null;
      shown.set(id, sig);
      return [setReview.of(review)];
    });
  };
  useChatStore.subscribe((s, prev) => {
    if (s.changes !== prev.changes || s.conversationByTarget !== prev.conversationByTarget) push();
  });
  useEdithStore.subscribe((s, prev) => {
    if (s.fridayRepoId !== prev.fridayRepoId) push();
  });
  useFridayStore.subscribe((s, prev) => {
    if (s.buffers !== prev.buffers) {
      for (const id of [...shown.keys()]) if (!editorStates.has(id)) shown.delete(id);
    }
  });
}

/** For every buffer of the folder. */
export function chatReviewExtension(): Extension {
  startSync();
  return [reviewField, selectionTooltip, theme];
}
