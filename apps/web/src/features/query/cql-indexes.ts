import type { CqlIndexDescription } from '@jarvis/shared';
import { create } from 'zustand';
import { listKeyspaceObjects } from '@/api/manage';

/*
 * The indexes of the keyspace the Cassandra builder works in, with their class and
 * target (SAI or secondary index, values() or keys()), which the schema summary does
 * not keep. The builder's CQL rules need them to tell an indexed filter from one that
 * needs ALLOW FILTERING. Until they load, every non-key filter reads as unindexed.
 */

interface CqlIndexState {
  /** `connectionId:keyspace:schemaLoadedAt` the indexes were read for. */
  key: string | null;
  indexes: CqlIndexDescription[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Reads them unless already read for `key`; resolves once they are in the store. */
  load: (connectionId: string, keyspace: string, schemaLoadedAt: string) => Promise<void>;
}

let controller: AbortController | undefined;

export const useCqlIndexStore = create<CqlIndexState>()((set, get) => ({
  key: null,
  indexes: [],
  status: 'idle',
  load: async (connectionId, keyspace, schemaLoadedAt) => {
    const key = `${connectionId}:${keyspace}:${schemaLoadedAt}`;
    if (get().key === key) return;
    controller?.abort();
    const current = new AbortController();
    controller = current;
    set({ key, indexes: [], status: 'loading' });
    try {
      const objects = await listKeyspaceObjects(connectionId, keyspace, current.signal);
      if (!current.signal.aborted) set({ indexes: objects.indexes, status: 'ready' });
    } catch {
      // The server still checks every query; the builder just cannot say which filters
      // an index answers.
      if (!current.signal.aborted) set({ status: 'error' });
    }
  },
}));
