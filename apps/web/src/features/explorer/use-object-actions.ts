import { getEngine } from '@jarvis/shared';
import { activeEngine } from '@/hooks/use-module-nav';
import {
  ClipboardCopy,
  Code2,
  Eraser,
  Trash2,
  Hash,
  Network,
  Rows3,
  PanelRightOpen,
  Plus,
  RefreshCw,
  TextCursorInput,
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
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { dataPath } from '@/features/data/paths';
import { relationshipsPath } from '@/features/erd/paths';
import { structurePath } from '@/features/structure/paths';
import { useExplorerStore } from './explorer-store';
import type { ObjectRef } from './tree-model';
import { names } from '@/lib/names';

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
  const engineId = activeEngine();
  const engine = getEngine(engineId);
  const quoteName = (name: string) =>
    engineId && engineId !== 'mysql' ? `"${name.replace(/"/g, '""')}"` : quote(name);

  const actions: ObjectAction[] = [
    {
      id: 'open',
      label: `Open in ${names().workspace('schema')}`,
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
      ...(engine.workspaces.includes('relationships')
        ? [
            {
              id: 'erd',
              label: `Show in ${names().workspace('relationships')}`,
              icon: Network,
              run: () => void navigate(relationshipsPath(ref.name)),
            },
          ]
        : []),
      ...(engine.visualQuery
        ? [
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
          ]
        : []),
      // Counting a Cassandra table reads every partition: not offered.
      ...(engineId !== 'cassandra'
        ? [
            {
              id: 'count',
              label: 'Count rows exactly',
              icon: Hash,
              run: () => void countRowsExactly(ref.name),
            },
          ]
        : []),
    );
  }

  // Table changes open as Schematics dialogs from the URL, on every engine.
  if (ref.kind === 'table') {
    const { profiles, activeId } = useConnectionStore.getState();
    const readOnly = profiles.find((p) => p.id === activeId)?.readOnly ?? false;
    // Engines without DDL tools (ClickHouse, Elasticsearch) change objects in the Workshop.
    if (!readOnly && engine.ddlTools) {
      actions.push(
        ...(engineId !== 'cassandra'
          ? [
              {
                id: 'rename',
                label: 'Rename…',
                icon: TextCursorInput,
                separated: true,
                run: () => void navigate(structurePath(ref.name, 'rename')),
              },
            ]
          : []),
        {
          id: 'truncate',
          label: 'Truncate…',
          icon: Eraser,
          separated: engineId === 'cassandra',
          run: () => void navigate(structurePath(ref.name, 'truncate')),
        },
        {
          id: 'drop',
          label: 'Drop…',
          icon: Trash2,
          run: () => void navigate(structurePath(ref.name, 'drop')),
        },
      );
    }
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
          `SELECT * FROM ${quoteName(context.database)}.${quoteName(ref.name)} LIMIT 100;`,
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
