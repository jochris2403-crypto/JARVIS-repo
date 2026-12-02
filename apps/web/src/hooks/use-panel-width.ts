import { useCallback, useState } from 'react';

const read = (key: string): number | null => {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
};

/** A side panel's width, dragged by the user and remembered in this browser. */
export function usePanelWidth(key: string, initial: number, min: number, max: number) {
  const storageKey = `stark.panel.${key}`;
  const clamp = useCallback((w: number) => Math.round(Math.min(max, Math.max(min, w))), [min, max]);
  const [width, setWidthState] = useState(() => clamp(read(storageKey) ?? initial));
  const setWidth = useCallback(
    (w: number) => {
      const next = clamp(w);
      setWidthState(next);
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        // Storage may be unavailable (private mode); the width just isn't remembered.
      }
    },
    [clamp, storageKey],
  );
  const reset = useCallback(() => setWidth(initial), [initial, setWidth]);
  return { width, setWidth, reset, min, max };
}
