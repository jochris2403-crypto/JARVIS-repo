import type { ModuleId } from '@jarvis/shared';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { moduleOfPath } from '@/app/modules';
import { useUiStore } from '@/stores/ui-store';

/**
 * The module on screen. Suite pages (settings, not found) keep the module the
 * user came from, so the sidebar and tabs don't jump.
 */
export function useActiveModule(): ModuleId {
  const { pathname } = useLocation();
  const lastModule = useUiStore((s) => s.lastModule);
  return moduleOfPath(pathname) ?? lastModule;
}

/** Remembers the last module visited (mounted once, in the shell). */
export function useTrackActiveModule(): void {
  const { pathname } = useLocation();
  const setLastModule = useUiStore((s) => s.setLastModule);
  useEffect(() => {
    const current = moduleOfPath(pathname);
    if (current) setLastModule(current);
  }, [pathname, setLastModule]);
}
