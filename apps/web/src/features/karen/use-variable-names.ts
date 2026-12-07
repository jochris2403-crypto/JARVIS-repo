import { useMemo } from 'react';
import { useKarenStore } from './karen-store';

/** Names defined by the active environment and the globals. */
export function useVariableNames(): Set<string> {
  const environments = useKarenStore((s) => s.environments);
  const environmentId = useKarenStore((s) => s.environmentId);
  return useMemo(() => {
    const names = new Set<string>();
    const env = environments?.environments.find((e) => e.id === environmentId);
    for (const layer of [env, environments?.globals])
      for (const v of layer?.variables ?? []) if (v.enabled && v.key) names.add(v.key);
    return names;
  }, [environments, environmentId]);
}
