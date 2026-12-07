import { getEngine } from '@jarvis/shared';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';

/**
 * Whether Schematics only shows structure: on a read-only connection, and on engines
 * without DDL tools (ClickHouse, Elasticsearch), whose changes are made in the Workshop.
 */
export function useStructureLocked(): boolean {
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const ddlTools = getEngine(useActiveEngine()).ddlTools;
  return readOnly || !ddlTools;
}
