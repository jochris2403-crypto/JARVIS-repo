import { useEffect, useSyncExternalStore } from 'react';
import { getTheme, type ColorMode, type ThemeId } from '@/lib/themes';
import { useUiStore } from '@/stores/ui-store';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function subscribe(callback: () => void) {
  const mql = window.matchMedia(DARK_QUERY);
  mql.addEventListener('change', callback);
  return () => mql.removeEventListener('change', callback);
}

function systemPrefersDark() {
  return window.matchMedia(DARK_QUERY).matches;
}

/** Whether the OS asks for dark mode, kept up to date. */
export function useSystemPrefersDark(): boolean {
  return useSyncExternalStore(subscribe, systemPrefersDark, () => true);
}

/** The theme actually rendered, after resolving the `system` preference. */
function useResolvedThemeId(): ThemeId {
  const preference = useUiStore((s) => s.theme);
  const prefersDark = useSystemPrefersDark();
  if (preference === 'system') return prefersDark ? 'dark' : 'light';
  return preference;
}

/** Whether the rendered theme is dark or light (for libraries that only know the two). */
export function useResolvedTheme(): ColorMode {
  const mode = getTheme(useResolvedThemeId()).mode;
  return mode === 'light' ? 'light' : 'dark';
}

/** Applies theme and motion preferences to the document root. Mount once. */
export function useApplyAppearance(): void {
  const themeId = useResolvedThemeId();
  const mode = useResolvedTheme();
  const reducedMotion = useUiStore((s) => s.reducedMotion);

  useEffect(() => {
    document.documentElement.dataset.theme = themeId;
    document.documentElement.dataset.mode = mode;
  }, [themeId, mode]);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = String(reducedMotion);
  }, [reducedMotion]);

  const uiScale = useUiStore((s) => s.uiScale);
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(uiScale));
  }, [uiScale]);
}
