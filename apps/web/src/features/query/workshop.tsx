import type { DatabaseSchema } from '@jarvis/shared';
import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { WORKSHOP_MODE_PARAM } from '@/app/paths';
import { DataExplorer } from '@/features/data/data-explorer';
import { useSqlStore, type QueryMode } from '@/stores/sql-store';
import { QueryBuilder } from './query-builder';

const MODES: readonly QueryMode[] = ['browse', 'visual', 'sql'];

/**
 * The Workshop tab: everything that reads or changes rows. Browse pages through one
 * table (filter, sort, edit, export); Build makes a query with visual steps; SQL (CQL)
 * runs typed statements. The mode is remembered; a link can ask for one with `?mode=`.
 */
export function Workshop({ schema }: { schema: DatabaseSchema }) {
  const [params, setParams] = useSearchParams();
  const stored = useSqlStore((s) => s.mode);
  const setMode = useSqlStore((s) => s.setMode);
  const asked = params.get(WORKSHOP_MODE_PARAM);
  const requested = MODES.find((m) => m === asked) ?? null;
  // A requested mode shows at once; the store follows and the parameter is dropped,
  // so switching modes afterwards is not undone by the URL.
  const mode = requested ?? stored;

  useEffect(() => {
    if (!asked) return;
    if (requested) setMode(requested);
    const next = new URLSearchParams(params);
    next.delete(WORKSHOP_MODE_PARAM);
    setParams(next, { replace: true });
  }, [asked, requested, params, setMode, setParams]);

  return mode === 'browse' ? (
    <DataExplorer schema={schema} />
  ) : (
    <QueryBuilder schema={schema} mode={mode} />
  );
}
