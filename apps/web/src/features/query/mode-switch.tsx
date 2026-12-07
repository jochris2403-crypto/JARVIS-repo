import { getEngine } from '@jarvis/shared';
import { Blocks, SquareTerminal, Table2 } from 'lucide-react';
import { useMemo } from 'react';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { useSqlStore, type QueryMode } from '@/stores/sql-store';
import { names } from '@/lib/names';
import { WorkspaceName } from '@/components/names';

/**
 * The Workshop's mode switch, first in its header: Browse a table, Build a query
 * visually, or type SQL (CQL on Cassandra). Engines without the visual builder have
 * no Build mode.
 */
export function ModeSwitch() {
  const mode = useSqlStore((s) => s.mode);
  const setMode = useSqlStore((s) => s.setMode);
  const engine = getEngine(useActiveEngine());
  const options = useMemo(
    () => [
      { value: 'browse' as QueryMode, label: engine.browseLabel, icon: Table2 },
      ...(engine.visualQuery
        ? [{ value: 'visual' as QueryMode, label: 'Build', icon: Blocks }]
        : []),
      { value: 'sql' as QueryMode, label: engine.language, icon: SquareTerminal },
    ],
    [engine.visualQuery, engine.language, engine.browseLabel],
  );
  return (
    <>
      <h1 className="sr-only">
        <WorkspaceName id="query" />
      </h1>
      <SegmentedControl
        aria-label={`${names().workspace('query')} mode`}
        value={mode}
        onChange={setMode}
        options={options}
      />
    </>
  );
}
