/** Drag type the explorer uses for a file's repository path (dropped on a terminal). */
export const PATH_DRAG_TYPE = 'application/x-stark-path';

/**
 * Live terminals register a controller here, so code that must not load xterm (the
 * store, the shortcuts, the palette) can still type into a shell or focus it.
 */
export interface TerminalController {
  send: (data: string) => void;
  /** Pastes text the way a user would (bracketed paste, when the shell asks for it). */
  paste: (text: string) => void;
  focus: () => void;
  clear: () => void;
  openFind: () => void;
  hasFocus: () => boolean;
}

const controllers = new Map<string, TerminalController>();
const waiting = new Map<string, ((c: TerminalController) => void)[]>();

export function registerController(id: string, controller: TerminalController): () => void {
  controllers.set(id, controller);
  for (const resolve of waiting.get(id) ?? []) resolve(controller);
  waiting.delete(id);
  return () => {
    if (controllers.get(id) === controller) controllers.delete(id);
  };
}

export function controllerOf(id: string | null | undefined): TerminalController | undefined {
  return id ? controllers.get(id) : undefined;
}

/** Resolves once the terminal is connected (or after `timeoutMs`, with undefined). */
export function whenReady(id: string, timeoutMs = 8000): Promise<TerminalController | undefined> {
  const now = controllers.get(id);
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const list = waiting.get(id) ?? [];
    list.push(resolve);
    waiting.set(id, list);
    setTimeout(() => resolve(controllers.get(id)), timeoutMs);
  });
}

/** True when keyboard focus is inside a terminal. */
export function isInTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-terminal]') !== null;
}
