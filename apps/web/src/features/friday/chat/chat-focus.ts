import { useDockStore } from '../layout/dock-store';

export function focusChat() {
  // The panel mounts on the next frame when it was just opened.
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('[data-chat-input]')?.focus(),
    ),
  );
}

/** Closed: open and focus the chat. Open: focus it. Focused: hide it. */
export function toggleChatPanel() {
  const dock = useDockStore.getState();
  const panel = document.querySelector('[data-dock-panel="chat"]');
  if (dock.chatOpen && panel?.contains(document.activeElement)) {
    dock.setChatOpen(false);
    return;
  }
  dock.setChatOpen(true);
  focusChat();
}
