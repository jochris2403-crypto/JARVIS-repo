import {
  ClipboardCopy,
  Code2,
  Hash,
  Network,
  Rows3,
  PanelRightOpen,
  Plus,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { countTableRows } from '@/api/schema-objects';
import { schemaObjectPath, workspacePath } from '@/app/paths';
import { addTable } from '@/features/query/model';
import { copyText } from '@/lib/clipboard';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useErdStore } from '@/stores/erd-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { dataPath } from '@/features/data/paths';
import { useExplorerStore } from './explorer-store';
import type { ObjectRef } from './tree-model';

export interface ObjectAction {
  id: string;
  label: string;
  icon: LucideIcon;
  run: () => void;
  /** Draw a separator above this action. */
  separated?: boolean;
}

const quote = (identifier: string) => `\`${identifier.replaceAll('`', '``')}\``;

/** `connectionId:database` of the open schema, or null. */
function currentContext(): { connectionId: string; database: string; key: string } | null {
  const { activeId, schema } = useConnectionStore.getState();
  if (!activeId || !schema) return null;
  return {
    connectionId: activeId,
    database: schema.database,
    key: `${activeId}:${schema.database}`,
  };
}

/** Runs an exact COUNT(*) and remembers the result for the details panel. */
export async function countRowsExactly(table: string): Promise<void> {
  const context = currentContext();
  if (!context) return;
  const store = useExplorerStore.getState();
  store.setCounting(context.key, table, true);
  try {
    const result = await countTableRows(context.connectionId, context.database, table);
    useExplorerStore.getState().setCount(context.key, table, {
      rows: result.rows,
      durationMs: result.durationMs,
      countedAt: Date.now(),
    });
    const rows = typeof result.rows === 'number' ? formatCount(result.rows) : result.rows;
    notify('success', `${table}: ${rows} rows`, {
      description: `Exact count in ${formatCount(result.durationMs)} ms.`,
    });
  } catch (error) {
    notify('error', `Could not count the rows of ${table}`, { description: errorMessage(error) });
  } finally {
    useExplorerStore.getState().setCounting(context.key, table, false);
  }
}

async function copy(text: string, what: string) {
  if (await copyText(text)) notify('success', `Copied ${what}`, { silent: false });
  else notify('error', 'Could not copy to the clipboard');
}

/** The actions available on one database object, in menu order. */
export function useObjectActions(ref: ObjectRef): ObjectAction[] {
  return objectActions(ref, useNavigate());
}

/** As `useObjectActions`, for callers that resolve the object when a menu opens. */
export function objectActions(ref: ObjectRef, navigate: NavigateFunction): ObjectAction[] {
  const isTableLike = ref.kind === 'table' || ref.kind === 'view';

  const actions: ObjectAction[] = [
    {
      id: 'open',
      label: 'Open in Schema Explorer',
      icon: PanelRightOpen,
      run: () => void navigate(schemaObjectPath(ref)),
    },
    {
      id: 'definition',
      label: 'Show definition',
      icon: Code2,
      run: () => void navigate(schemaObjectPath(ref, 'definition')),
    },
  ];

  if (isTableLike) {
    actions.push(
      {
        id: 'data',
        label: 'Browse data',
        icon: Rows3,
        run: () => void navigate(dataPath(ref.name)),
      },
      {
        id: 'erd',
        label: 'Show in Relationship Designer',
        icon: Network,
        run: () => {
          useErdStore.getState().requestFocus([ref.name]);
          void navigate(workspacePath('relationships'));
        },
      },
      {
        id: 'query',
        label: 'Add to query',
        icon: Plus,
        run: () => {
          const { activeId, schema } = useConnectionStore.getState();
          if (!schema) return;
          const query = useQueryStore.getState();
          query.ensureContext(`${activeId}:${schema.database}`);
          query.update((builder) => addTable(builder, schema, ref.name));
          // The table goes into the visual builder, so show it even if SQL mode was last used.
          useSqlStore.getState().setMode('visual');
          void navigate(workspacePath('query'));
        },
      },
      {
        id: 'count',
        label: 'Count rows exactly',
        icon: Hash,
        run: () => void countRowsExactly(ref.name),
      },
    );
  }

  actions.push({
    id: 'copy-name',
    label: 'Copy name',
    icon: ClipboardCopy,
    separated: true,
    run: () => void copy(ref.name, 'name'),
  });
  if (isTableLike) {
    actions.push({
      id: 'copy-select',
      label: 'Copy SELECT statement',
      icon: ClipboardCopy,
      run: () => {
        const context = currentContext();
        if (!context) return;
        void copy(
          `SELECT * FROM ${quote(context.database)}.${quote(ref.name)} LIMIT 100;`,
          'SELECT statement',
        );
      },
    });
  }
  actions.push({
    id: 'refresh',
    label: 'Refresh schema',
    icon: RefreshCw,
    separated: true,
    run: () => void useConnectionStore.getState().refreshSchema(),
  });
  return actions;
}
