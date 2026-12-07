import { Bookmark, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { useHistoryStore } from '@/features/history/history-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { useSavedStore } from './saved-store';

/** Workshop header buttons (Build and SQL modes): save the query on screen, and open the history. */
export function QueryLibraryActions() {
  const canSave = useSqlStore((s) => (s.mode === 'sql' ? s.text.trim() !== '' : null));
  const hasTables = useQueryStore((s) => s.builder.tables.length > 0);
  const savable = canSave ?? hasTables;
  const setSaveDialog = useSavedStore((s) => s.setDialog);
  const setHistoryOpen = useHistoryStore((s) => s.setDialogOpen);
  return (
    <>
      <Tooltip content="Query history">
        <Button
          size="sm"
          variant="ghost"
          aria-label="Query history"
          onClick={() => setHistoryOpen(true)}
        >
          <History />
        </Button>
      </Tooltip>
      <Tooltip content={savable ? 'Save this query' : 'Nothing to save yet'}>
        {/* The span keeps the tooltip working while the button is disabled. */}
        <span>
          <Button
            size="sm"
            variant="ghost"
            disabled={!savable}
            onClick={() => setSaveDialog({ mode: 'create' })}
          >
            <Bookmark /> Save
          </Button>
        </span>
      </Tooltip>
    </>
  );
}
