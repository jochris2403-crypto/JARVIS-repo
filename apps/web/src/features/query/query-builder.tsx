import type { DatabaseSchema } from '@jarvis/shared';
import { Blocks, CircleSlash, Eraser, Play, SquareTerminal } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Kbd } from '@/components/ui/kbd';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Tooltip } from '@/components/ui/tooltip';
import { modKeyLabel } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore, type QueryMode } from '@/stores/sql-store';
import { AdvancedSection, CorrelationCard, NestedHeader } from './advanced-section';
import { AggregatesSection } from './aggregates-section';
import { ColumnsSection } from './columns-section';
import { ConditionEditor } from './condition-editor';
import {
  countConditions,
  findCondition,
  getScope,
  isExistsOperator,
  scopeSchema,
  validateScope,
  type BuilderIssue,
  type BuilderSection,
  type ScopePath,
} from './model';
import { Hint, Section } from './parts';
import { ScopeContext, useBuilderScope, type ScopeNavigation } from './scope';
import { ResultsPanel } from './results-panel';
import { SortSection } from './sort-section';
import { SqlEditor } from './sql-editor';
import { SqlPreview } from './sql-preview';
import { useLivePolling } from './use-live-polling';
import { QueryLibraryActions } from '@/features/saved/query-library-actions';
import { TablesSection } from './tables-section';

const MODE_OPTIONS = [
  { value: 'visual', label: 'Visual', icon: Blocks },
  { value: 'sql', label: 'SQL', icon: SquareTerminal },
] as const satisfies readonly { value: QueryMode; label: string; icon: typeof Blocks }[];

/**
 * The Query Builder workspace. Visual mode builds a SELECT with controls and shows
 * the SQL the server generates; SQL mode runs any statement typed by hand.
 */
export function QueryBuilder({ schema }: { schema: DatabaseSchema }) {
  const mode = useSqlStore((s) => s.mode);
  return mode === 'sql' ? (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <ModeSwitch />
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        <div className="ml-auto flex items-center gap-1.5">
          <QueryLibraryActions />
        </div>
      </header>
      <SqlEditor database={schema.database} />
    </div>
  ) : (
    <VisualBuilder schema={schema} />
  );
}

function ModeSwitch() {
  const mode = useSqlStore((s) => s.mode);
  const setMode = useSqlStore((s) => s.setMode);
  return (
    <>
      <h1 className="sr-only">Query Builder</h1>
      <SegmentedControl
        aria-label="Query mode"
        value={mode}
        onChange={setMode}
        options={MODE_OPTIONS}
      />
    </>
  );
}

const MAIN_QUERY: ScopePath = [];

function VisualBuilder({ schema }: { schema: DatabaseSchema }) {
  const activeId = useConnectionStore((s) => s.activeId);
  const state = useQueryStore((s) => s.builder);
  const issues = useQueryStore((s) => s.issues);
  const running = useQueryStore((s) => s.run.status === 'running');
  const execute = useQueryStore((s) => s.execute);
  const cancel = useQueryStore((s) => s.cancel);
  const clear = useQueryStore((s) => s.clear);
  const ensureContext = useQueryStore((s) => s.ensureContext);
  const revalidate = useQueryStore((s) => s.revalidate);
  const [confirmClear, setConfirmClear] = useState(false);
  // The nested query (WITH, UNION part, subquery) open in the steps panel; empty for the
  // main one. It belongs to one draft context, and falls back to the main query when the
  // nested query is removed or the draft is cleared.
  const contextKey = `${activeId}:${schema.database}`;
  const [opened, setOpened] = useState<{ key: string; path: ScopePath }>({ key: '', path: [] });
  const path =
    opened.key === contextKey && getScope(state, opened.path) !== null ? opened.path : MAIN_QUERY;
  const navigation = useMemo<ScopeNavigation>(
    () => ({
      path,
      open: (step) => setOpened({ key: contextKey, path: [...path, step] }),
      back: (depth = 0) => setOpened({ key: contextKey, path: path.slice(0, depth) }),
    }),
    [path, contextKey],
  );
  useLivePolling();

  // A draft belongs to one database; switching connection or database starts a new one.
  useEffect(() => {
    ensureContext(contextKey);
  }, [contextKey, ensureContext]);

  // The schema may have been reloaded with tables or columns added or removed.
  useEffect(() => {
    revalidate();
  }, [schema, revalidate]);

  const hasTables = state.tables.length > 0;
  const canRun = hasTables && issues.length === 0 && !running;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void useQueryStore.getState().execute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <ModeSwitch />
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        <div className="ml-auto flex items-center gap-1.5">
          <QueryLibraryActions />
          <Tooltip
            content={
              hasTables
                ? 'Remove every table, column, filter and sort from the builder'
                : 'Nothing to clear yet'
            }
          >
            {/* The span keeps the tooltip working while the button is disabled. */}
            <span>
              <Button
                size="sm"
                variant="outline"
                disabled={!hasTables || running}
                onClick={() => setConfirmClear(true)}
              >
                <Eraser /> Clear all
              </Button>
            </span>
          </Tooltip>
          <div aria-hidden className="mx-0.5 h-5 w-px bg-border" />
          {running ? (
            <Button size="sm" onClick={() => void cancel()}>
              <CircleSlash /> Cancel
            </Button>
          ) : (
            <Tooltip
              content={
                canRun
                  ? 'Run query'
                  : hasTables
                    ? 'Finish the highlighted steps first'
                    : 'Choose a table first'
              }
              shortcut={canRun ? [modKeyLabel, '↵'] : undefined}
            >
              {/* The span keeps the tooltip working while the button is disabled. */}
              <span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!canRun}
                  onClick={() => void execute()}
                >
                  <Play /> Run query
                </Button>
              </span>
            </Tooltip>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div
          aria-label="Query steps"
          className="flex w-[46%] max-w-3xl min-w-96 shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-border p-3"
        >
          <ScopeContext.Provider value={navigation}>
            {/* Keyed so each query opens with its own section state. */}
            <QuerySteps key={JSON.stringify(path)} schema={schema} rootIssues={issues} />
          </ScopeContext.Provider>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <SqlPreview className="max-h-[42%] shrink-0 border-b border-border" />
          <ResultsPanel className="flex-1" />
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear all selections?"
        description="All tables, columns, filters and results in the builder will be removed. Nothing in the database is affected."
        confirmLabel="Clear all"
        onConfirm={clear}
      />
    </div>
  );
}

/** The builder steps for the query being edited: the main one or a nested one. */
function QuerySteps({
  schema,
  rootIssues,
}: {
  schema: DatabaseSchema;
  rootIssues: BuilderIssue[];
}) {
  const { state, kind, root, path, parent, outerTables } = useBuilderScope();
  const main = kind === 'main';
  const effective = useMemo(() => scopeSchema(schema, root, path), [schema, root, path]);
  const issues = useMemo(
    () =>
      main
        ? rootIssues
        : validateScope(state, effective, {
            kind,
            outer: outerTables,
            depth: path.filter((s) => s.kind === 'subquery').length,
          }),
    [main, rootIssues, state, effective, kind, outerTables, path],
  );
  const sectionHasIssue = (section: BuilderSection) =>
    issues.some((issue) => issue.section === section);
  const filterCount = countConditions(state.where);
  const hasTables = state.tables.length > 0;
  // EXISTS only asks whether rows match, so the subquery's columns do not matter.
  const exists =
    kind === 'subquery' &&
    isExistsOperator(findCondition(parent!.where, path.at(-1)!.id)?.operator ?? '');

  return (
    <>
      <NestedHeader />
      <TablesSection schema={effective} hasIssue={sectionHasIssue('tables')} />
      {kind === 'subquery' && hasTables && <CorrelationCard schema={effective} />}
      {hasTables ? (
        <>
          {exists ? (
            <Hint>EXISTS only checks whether any row matches, so no columns are needed.</Hint>
          ) : (
            <ColumnsSection schema={effective} />
          )}
          <Section
            step={3}
            title="Filter rows"
            summary={
              filterCount > 0
                ? `${filterCount} condition${filterCount === 1 ? '' : 's'}`
                : undefined
            }
            hasIssue={sectionHasIssue('filters')}
          >
            <ConditionEditor
              tree="where"
              schema={effective}
              tables={state.tables}
              includeAggregates={false}
            />
          </Section>
          <AggregatesSection schema={effective} hasIssue={sectionHasIssue('aggregates')} />
          {main && <SortSection schema={effective} hasIssue={sectionHasIssue('sort')} />}
          <AdvancedSection
            schema={effective}
            step={main ? 6 : 5}
            hasIssue={sectionHasIssue('advanced')}
          />
        </>
      ) : main ? (
        <EmptyState
          icon={Blocks}
          title="Start with a table"
          description={
            <>
              Choose a table above, or press <Kbd>+</Kbd> next to a table in the sidebar Explorer.
              Related tables are joined for you using their foreign keys.
            </>
          }
          className="py-10"
        />
      ) : (
        <Hint>Choose the table this query reads from.</Hint>
      )}
    </>
  );
}
