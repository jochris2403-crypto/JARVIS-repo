import type { DatabaseEngine, ModuleId } from '@jarvis/shared';
import { moduleNav, type ModuleNavItem } from '@/app/modules';
import { useConnectionStore } from '@/stores/connection-store';
import { useUiStore } from '@/stores/ui-store';

/** The engine of the active database connection (undefined when none is active). */
export function useActiveEngine(): DatabaseEngine | undefined {
  return useConnectionStore((s) => s.profiles.find((p) => p.id === s.activeId)?.engine);
}

/** The same, outside React (keyboard handlers). */
export function activeEngine(): DatabaseEngine | undefined {
  const s = useConnectionStore.getState();
  return s.profiles.find((p) => p.id === s.activeId)?.engine;
}

/** The module's tabs as they apply to the active connection, in the chosen names. */
export function useModuleNav(module: ModuleId): readonly ModuleNavItem[] {
  return moduleNav(
    module,
    useActiveEngine(),
    useUiStore((s) => s.starkTheme),
  );
}
