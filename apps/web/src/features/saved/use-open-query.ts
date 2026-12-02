import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { workspacePath } from '@/app/paths';
import { openQuery, runQuery, type QueryTarget } from './open-query';
import { useSavedStore } from './saved-store';

/**
 * Opens (or opens and runs) a query from history or the saved list, then shows the
 * Query Builder. Resolves to whether it opened. `savedId` names the saved query being
 * opened (so Save can offer to update it); opening anything else forgets it.
 */
export function useOpenQuery() {
  const navigate = useNavigate();
  return useCallback(
    async (
      target: QueryTarget,
      options: { run?: boolean; savedId?: string } = {},
    ): Promise<boolean> => {
      const outcome = await (options.run ? runQuery(target) : openQuery(target));
      if (outcome === 'failed') return false;
      useSavedStore.getState().setOpened(options.savedId ?? null);
      void navigate(workspacePath('query'));
      return true;
    },
    [navigate],
  );
}
