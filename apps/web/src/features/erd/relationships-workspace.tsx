import { getEngine, type DatabaseSchema, type TableInfo } from '@jarvis/shared';
import { useActiveEngine } from '@/hooks/use-module-nav';
import {
  Background,
  Controls,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Blocks,
  ChevronRight,
  CircleAlert,
  Eye,
  Network,
  Repeat,
  Rows3,
  Search,
  Table2,
  Waypoints,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { workspacePath } from '@/app/paths';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { dataPath } from '@/features/data/paths';
import { structurePath } from '@/features/structure/paths';
import { useResolvedTheme } from '@/hooks/use-theme';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useErdStore } from '@/stores/erd-store';
import { useUiStore } from '@/stores/ui-store';
import { addTablesToQuery } from './add-to-query';
import {
  buildGraph,
  focusHighlight,
  relatedTables,
  type ErdGraph,
  type ErdRelationship,
  type HighlightMode,
  type RelatedTable,
  type Relations,
} from './graph';
import { layoutGraph } from './layout';
import { RELATIONSHIPS_TABLE_PARAM, RELATIONSHIPS_VIEW_PARAM, relationshipsPath } from './paths';
import { RelationshipDesigner } from './relationship-designer';
import { RelationshipEdge, type RelationshipEdgeType } from './relationship-edge';
import { nodeSize } from './sizes';
import { TableNode, type TableNodeType } from './table-node';
import { WorkspaceName } from '@/components/names';

const nodeTypes = { table: TableNode };
const edgeTypes = { relationship: RelationshipEdge };
const VIRTUALIZE_ABOVE = 60;
/** Stable empty trail, so the store selector does not return a new array each time. */
const NO_TRAIL: string[] = [];

const MODE_OPTIONS = [
  { value: 'direct', label: 'Direct parents & children' },
  { value: 'parents', label: 'All parents' },
  { value: 'children', label: 'All children' },
  { value: 'connected', label: 'Everything connected' },
] as const satisfies readonly { value: HighlightMode; label: string }[];

const CARDINALITY_TEXT: Record<ErdRelationship['cardinality'], string> = {
  'many-to-one': 'many-to-one',
  'one-to-one': 'one-to-one',
  'many-to-many': 'many-to-many',
};

/**
 * The Holomap tab. `/relationships` lists the tables; `?table=X`
 * shows X with the tables related to it (by the chosen mode) and lets you walk to a
 * parent or child; `?view=diagram` draws the whole database.
 */
export function RelationshipsWorkspace({ schema }: { schema: DatabaseSchema }) {
  const [params] = useSearchParams();
  if (params.get(RELATIONSHIPS_VIEW_PARAM) === 'diagram') {
    return <RelationshipDesigner schema={schema} />;
  }
  return <ByTable schema={schema} tableName={params.get(RELATIONSHIPS_TABLE_PARAM)} />;
}

function ByTable({ schema, tableName }: { schema: DatabaseSchema; tableName: string | null }) {
  const navigate = useNavigate();
  const activeId = useConnectionStore((s) => s.activeId);
  const noun = getEngine(useActiveEngine()).databaseNoun;
  const context = `${activeId}:${schema.database}`;
  const showInferred = useErdStore((s) => s.showInferred);
  const mergeJunctions = useErdStore((s) => s.mergeJunctions);
  const mode = useErdStore((s) => s.highlightMode);
  const store = useErdStore.getState;

  const graph = useMemo(
    () => buildGraph(schema, { includeInferred: showInferred, mergeJunctions }),
    [schema, showInferred, mergeJunctions],
  );
  const table = tableName
    ? (graph.tables.find((t) => t.name === tableName) ??
      graph.tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase()))
    : undefined;
  /** A junction table hidden by "Merge junctions" is still in the schema. */
  const merged =
    !table && tableName ? graph.junctions.find((j) => j.table === tableName) : undefined;

  /** Opens a table, starting a new trail (picked from the list rather than walked to). */
  const pick = (name: string) => {
    store().visit(name, context, 'restart');
    void navigate(relationshipsPath(name));
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <Network className="size-4 text-accent" />
        <h1 className="text-sm font-semibold">
          <WorkspaceName id="relationships" />
        </h1>
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        {graph.tables.length > 0 && (
          <Select
            aria-label="Table"
            className="ml-2 w-56"
            value={table?.name ?? ''}
            onChange={(e) =>
              e.target.value ? pick(e.target.value) : void navigate(relationshipsPath(null))
            }
          >
            <option value="">All tables…</option>
            {graph.tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-4">
          <ToggleOption
            id="erd-inferred"
            label="Show inferred"
            title="Also include guessed relationships (matching column names with no foreign key). The database does not enforce them."
            checked={showInferred}
            onChange={(value) => store().setShowInferred(value)}
          />
          <ToggleOption
            id="erd-merge"
            label="Merge junctions"
            title="Treat a junction table as a direct many-to-many link between the two tables it joins"
            checked={mergeJunctions}
            onChange={(value) => store().setMergeJunctions(value)}
          />
          <Button
            size="sm"
            title={`Draw every table and relationship of the ${noun} in one diagram`}
            onClick={() => {
              if (table) store().requestFocus([table.name]);
              void navigate(relationshipsPath(null, 'diagram'));
            }}
          >
            <Waypoints /> Whole {noun}
          </Button>
        </div>
      </header>

      {table ? (
        <ReactFlowProvider>
          <TableView
            key={context}
            schema={schema}
            graph={graph}
            table={table}
            mode={mode}
            context={context}
          />
        </ReactFlowProvider>
      ) : merged ? (
        <Centered>
          <EmptyState
            icon={Network}
            title={`${merged.table} is merged`}
            description={`It is drawn as a many-to-many link between ${merged.left} and ${merged.right} while “Merge junctions” is on.`}
            actions={<Button onClick={() => store().setMergeJunctions(false)}>Show it</Button>}
          />
        </Centered>
      ) : tableName ? (
        <Centered>
          <EmptyState
            icon={CircleAlert}
            title="Table not found"
            description={
              <>
                <span className="font-mono text-fg">{tableName}</span> is not in{' '}
                <span className="font-mono text-fg">{schema.database}</span>.
              </>
            }
          />
        </Centered>
      ) : (
        <TablePicker schema={schema} graph={graph} onPick={pick} />
      )}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center">{children}</div>;
}

function ToggleOption(props: {
  id: string;
  label: string;
  title: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-1.5" title={props.title}>
      <Switch id={props.id} checked={props.checked} onCheckedChange={props.onChange} />
      <Label htmlFor={props.id} className="cursor-pointer text-2xs font-normal text-fg-muted">
        {props.label}
      </Label>
    </div>
  );
}

/** Distinct parent and child tables of each table (self references not counted). */
function neighbourCounts(graph: ErdGraph) {
  const parents = new Map<string, Set<string>>();
  const children = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    let set = map.get(key);
    if (!set) map.set(key, (set = new Set()));
    set.add(value);
  };
  for (const rel of graph.relationships) {
    if (rel.parent === rel.child) continue;
    if (rel.source === 'many-to-many') {
      add(parents, rel.child, rel.parent);
      add(parents, rel.parent, rel.child);
      continue;
    }
    add(parents, rel.child, rel.parent);
    add(children, rel.parent, rel.child);
  }
  return (table: string) => ({
    parents: parents.get(table)?.size ?? 0,
    children: children.get(table)?.size ?? 0,
  });
}

function TablePicker({
  schema,
  graph,
  onPick,
}: {
  schema: DatabaseSchema;
  graph: ErdGraph;
  onPick: (table: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const counts = useMemo(() => neighbourCounts(graph), [graph]);
  const wanted = filter.trim().toLowerCase();
  const shown = graph.tables.filter((t) => t.name.toLowerCase().includes(wanted));

  if (graph.tables.length === 0) {
    return (
      <Centered>
        <EmptyState
          icon={Network}
          title="Nothing to show"
          description={`${schema.database} has no tables or views.`}
        />
      </Centered>
    );
  }
  const fkCount = graph.relationships.filter((r) => r.source !== 'inferred').length;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-6">
        <div>
          <h2 className="text-sm font-semibold">Choose a table</h2>
          <p className="text-xs text-fg-muted">
            See how it relates to other tables — its parents (the tables it refers to) and its
            children (the tables that refer to it) — and walk from one to the next.{' '}
            <span role="status" className="text-fg-subtle">
              {formatCount(graph.tables.length)} tables · {formatCount(fkCount)} relationship
              {fkCount === 1 ? '' : 's'}
            </span>
          </p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <input
            type="search"
            aria-label="Find a table"
            placeholder="Find a table"
            value={filter}
            autoFocus
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && shown[0]) onPick(shown[0].name);
            }}
            className="h-8 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-8 text-sm placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />
        </div>
        <ul
          aria-label="Tables"
          className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface"
        >
          {shown.map((t) => {
            const { parents, children } = counts(t.name);
            const Icon = t.type === 'view' ? Eye : Table2;
            return (
              <li key={t.name}>
                <button
                  type="button"
                  onClick={() => onPick(t.name)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                >
                  <Icon className="size-3.5 shrink-0 text-fg-subtle" />
                  <span className="truncate font-mono text-fg">{t.name}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-3 font-mono text-fg-subtle tabular-nums">
                    {parents + children === 0 ? (
                      <span>no relationships</span>
                    ) : (
                      <>
                        <span className={cn(parents > 0 && 'text-success')}>
                          {parents} parent{parents === 1 ? '' : 's'}
                        </span>
                        <span className={cn(children > 0 && 'text-warning')}>
                          {children} child{children === 1 ? '' : 'ren'}
                        </span>
                      </>
                    )}
                    <span>{t.columns.length} columns</span>
                  </span>
                  <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />
                </button>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="px-3 py-3 text-xs text-fg-muted">No table matches “{filter}”.</li>
          )}
        </ul>
      </div>
    </div>
  );
}

interface TableViewProps {
  schema: DatabaseSchema;
  graph: ErdGraph;
  table: TableInfo;
  mode: HighlightMode;
  context: string;
}

/** One table, the tables related to it by the chosen mode, and a way to walk between them. */
function TableView({ schema, graph, table, mode, context }: TableViewProps) {
  const navigate = useNavigate();
  const trail = useErdStore((s) => (s.trailContext === context ? s.trail : NO_TRAIL));
  const store = useErdStore.getState;
  const name = table.name;

  const relations = useMemo(
    () => relatedTables(graph.relationships, name, mode),
    [graph.relationships, name, mode],
  );
  const highlight = useMemo(
    () => focusHighlight(graph.relationships, name, mode, relations),
    [graph.relationships, name, mode, relations],
  );

  // The URL decides what is on screen (links, reloads, back and forward).
  useEffect(() => {
    useErdStore.getState().visit(name, context, 'jump');
  }, [name, context]);
  // Table nodes and edges take their styling from the store.
  useEffect(() => {
    const erd = useErdStore.getState();
    erd.setSelection([name]);
    erd.setHighlight(highlight);
  }, [name, highlight]);

  /** Walks from the table on screen to a related one. */
  const go = (next: string) => {
    if (next === name) return;
    store().visit(next, context, 'step');
    void navigate(relationshipsPath(next));
  };
  const shownTables = Object.keys(highlight.roles);
  const back = trail.length > 1 ? trail[trail.length - 2] : undefined;

  return (
    <>
      <nav
        aria-label="Table navigation"
        className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-3"
      >
        <Button
          size="sm"
          variant="ghost"
          disabled={!back}
          title={back ? `Back to ${back}` : 'Nothing to go back to'}
          onClick={() => {
            if (!back) return;
            store().truncateTrail(trail.length - 1);
            void navigate(relationshipsPath(back));
          }}
        >
          <ArrowLeft /> Back
        </Button>
        <ol aria-label="Visited tables" className="flex min-w-0 items-center gap-1 overflow-hidden">
          <li className="shrink-0">
            <button
              type="button"
              onClick={() => void navigate(relationshipsPath(null))}
              className="rounded-sm px-1 text-xs text-fg-muted hover:text-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              All tables
            </button>
          </li>
          {(trail.length > 0 ? trail : [name]).map((visited, index, all) => {
            const current = index === all.length - 1;
            return (
              <li key={`${index}:${visited}`} className="flex min-w-0 items-center gap-1">
                <ChevronRight className="size-3 shrink-0 text-fg-subtle" />
                {current ? (
                  <span aria-current="page" className="truncate font-mono text-xs font-semibold">
                    {visited}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      store().truncateTrail(index + 1);
                      void navigate(relationshipsPath(visited));
                    }}
                    className="truncate rounded-sm font-mono text-xs text-fg-muted hover:text-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {visited}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span className="text-2xs text-fg-subtle">Show</span>
          <SegmentedControl
            aria-label="Show"
            value={mode}
            onChange={(value) => store().setHighlightMode(value)}
            options={MODE_OPTIONS}
          />
        </div>
      </nav>

      <div className="flex min-h-0 flex-1">
        <FocusDiagram
          graph={graph}
          table={name}
          mode={mode}
          shownTables={shownTables}
          edgeIds={highlight.edges}
          empty={relations.related.length === 0}
          onGo={go}
        />
        <RelationsPanel
          schema={schema}
          graph={graph}
          table={table}
          mode={mode}
          relations={relations}
          shownTables={shownTables}
          onGo={go}
        />
      </div>
    </>
  );
}

function FocusDiagram({
  graph,
  table,
  mode,
  shownTables,
  edgeIds,
  empty,
  onGo,
}: {
  graph: ErdGraph;
  table: string;
  mode: HighlightMode;
  shownTables: string[];
  edgeIds: Record<string, unknown>;
  empty: boolean;
  onGo: (table: string) => void;
}) {
  const theme = useResolvedTheme();
  const rem = 16 * useUiStore((s) => s.uiScale);
  const junctionNames = useMemo(
    () => new Set(graph.junctions.map((j) => j.table)),
    [graph.junctions],
  );

  const { nodes, edges, key } = useMemo(() => {
    const shown = new Set(shownTables);
    const tables = graph.tables.filter((t) => shown.has(t.name));
    const rels = graph.relationships.filter((r) => r.id in edgeIds);
    const positions = layoutGraph(
      tables.map((t) => ({ id: t.name, ...nodeSize(t, 'keys', rem) })),
      rels.map((r) => ({ source: r.parent, target: r.child })),
      { nodeGap: 1.75 * rem, rankGap: 6 * rem },
    );
    const nodes: TableNodeType[] = tables.map((t) => ({
      id: t.name,
      type: 'table',
      position: positions[t.name] ?? { x: 0, y: 0 },
      data: { table: t, detail: 'keys', junction: junctionNames.has(t.name) },
      selectable: false,
      className: t.name === table ? undefined : 'cursor-pointer',
    }));
    const edges: RelationshipEdgeType[] = rels.map((relationship) => ({
      id: relationship.id,
      source: relationship.parent,
      target: relationship.child,
      type: 'relationship',
      data: { relationship },
      focusable: false,
      selectable: false,
    }));
    // A new set of tables starts a fresh diagram, fitted to the view.
    const key = `${table}|${mode}|${tables.map((t) => t.name).join(',')}|${rels.map((r) => r.id).join(',')}`;
    return { nodes, edges, key };
  }, [graph, table, mode, shownTables, edgeIds, rem, junctionNames]);

  return (
    <div className="relative min-w-0 flex-1" aria-label="Relationship diagram">
      <ReactFlow
        key={key}
        defaultNodes={nodes}
        defaultEdges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={(_event, clicked: Node) => onGo(clicked.id)}
        colorMode={theme}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        minZoom={0.05}
        maxZoom={2}
        nodesConnectable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        selectNodesOnDrag={false}
        edgesFocusable={false}
        onlyRenderVisibleElements={nodes.length > VIRTUALIZE_ABOVE}
      >
        <Background gap={1.25 * rem} size={1} color="var(--border-strong)" />
        <Controls showInteractive={false} position="bottom-left" />
        <Panel position="top-left">
          <p className="rounded-md border border-border bg-surface/90 px-2.5 py-1.5 text-2xs text-fg-muted shadow-raised">
            {empty ? (
              EMPTY_TEXT[mode](table)
            ) : (
              <>
                <span className="text-success">Parents</span> on the left ·{' '}
                <span className="text-warning">children</span> on the right · click a table to go to
                it
              </>
            )}
          </p>
        </Panel>
      </ReactFlow>
    </div>
  );
}

const EMPTY_TEXT: Record<HighlightMode, (table: string) => string> = {
  direct: (t) => `${t} has no relationships with other tables.`,
  parents: (t) => `${t} does not refer to any other table.`,
  children: (t) => `No table refers to ${t}.`,
  connected: (t) => `${t} is not connected to any other table.`,
};

function RelationsPanel({
  schema,
  graph,
  table,
  mode,
  relations,
  shownTables,
  onGo,
}: {
  schema: DatabaseSchema;
  graph: ErdGraph;
  table: TableInfo;
  mode: HighlightMode;
  relations: Relations;
  shownTables: string[];
  onGo: (table: string) => void;
}) {
  const engine = useActiveEngine();
  const navigate = useNavigate();
  const external = graph.external.filter((e) => e.table === table.name);

  const addToQuery = () => {
    addTablesToQuery(schema, graph.relationships, shownTables);
    void navigate(workspacePath('query'));
  };

  return (
    <aside
      aria-label="Relations"
      className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-border bg-surface"
    >
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <h2 className="flex items-center gap-1.5 truncate font-mono text-sm font-semibold">
          {table.type === 'view' ? (
            <Eye className="size-3.5 shrink-0 text-fg-subtle" />
          ) : (
            <Table2 className="size-3.5 shrink-0 text-fg-subtle" />
          )}
          {table.name}
        </h2>
        <p className="text-2xs text-fg-subtle">
          {formatCount(table.columns.length)} columns
          {table.rowEstimate !== null && ` · ≈ ${formatCount(table.rowEstimate)} rows`}
          {table.type === 'view' && ' · view'}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" onClick={() => void navigate(dataPath(table.name))}>
            <Rows3 /> Browse data
          </Button>
          {table.type === 'table' && (
            <Button size="xs" onClick={() => void navigate(structurePath(table.name))}>
              <Table2 /> Structure
            </Button>
          )}
          <Button size="xs" onClick={addToQuery}>
            <Blocks />
            {shownTables.length > 1 ? `Query these ${shownTables.length} tables` : 'Add to query'}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-4 p-3">
        <RelationSections mode={mode} relations={relations} onGo={onGo} table={table.name} />
        {relations.selfReferences.length > 0 && (
          <Section title="Refers to itself" count={relations.selfReferences.length}>
            {relations.selfReferences.map((rel) => (
              <li key={rel.id} className="rounded-md border border-border bg-bg px-2 py-1.5">
                <div className="flex items-center gap-1.5">
                  <Repeat className="size-3.5 text-accent" />
                  <span className="font-mono text-xs">{table.name}</span>
                </div>
                <RelationText rel={rel} />
              </li>
            ))}
          </Section>
        )}
        {external.length > 0 && (
          <Section title={`Other ${getEngine(engine).databaseNounPlural}`} count={external.length}>
            {external.map((e) => (
              <li key={e.constraintName} className="text-2xs text-fg-muted">
                References <span className="font-mono text-fg">{e.target}</span>, which is in
                another database.
              </li>
            ))}
          </Section>
        )}
      </div>
    </aside>
  );
}

function RelationSections({
  table,
  mode,
  relations,
  onGo,
}: {
  table: string;
  mode: HighlightMode;
  relations: Relations;
  onGo: (table: string) => void;
}) {
  const { related } = relations;
  if (mode === 'direct') {
    const parents = related.filter((r) => r.direction === 'parent');
    const children = related.filter((r) => r.direction === 'child');
    const many = related.filter((r) => r.direction === 'many');
    return (
      <>
        <Section
          title="Parents"
          count={parents.length}
          hint={`Tables ${table} refers to.`}
          empty={`${table} does not refer to any other table.`}
        >
          {parents.map((entry) => (
            <Entry key={entry.rel.id} entry={entry} onGo={onGo} />
          ))}
        </Section>
        <Section
          title="Children"
          count={children.length}
          hint={`Tables that refer to ${table}.`}
          empty={`No table refers to ${table}.`}
        >
          {children.map((entry) => (
            <Entry key={entry.rel.id} entry={entry} onGo={onGo} />
          ))}
        </Section>
        {many.length > 0 && (
          <Section title="Many-to-many" count={many.length} hint="Linked through a junction table.">
            {many.map((entry) => (
              <Entry key={entry.rel.id} entry={entry} onGo={onGo} />
            ))}
          </Section>
        )}
      </>
    );
  }

  const title = { parents: 'All parents', children: 'All children', connected: 'Connected' }[mode];
  const hint = {
    parents: `Every table ${table} depends on, level by level.`,
    children: `Every table that depends on ${table}, level by level.`,
    connected: `Every table reachable from ${table}, nearest first.`,
  }[mode];
  const levels = new Map<number, RelatedTable[]>();
  for (const entry of related) {
    const level = levels.get(entry.depth) ?? [];
    level.push(entry);
    levels.set(entry.depth, level);
  }
  return (
    <Section title={title} count={related.length} hint={hint} empty={EMPTY_TEXT[mode](table)}>
      {[...levels].map(([depth, entries]) => (
        <li key={depth} className="flex flex-col gap-1.5">
          <h4 className="text-2xs text-fg-subtle">
            Level {depth}
            {depth === 1 && ' · directly related'}
          </h4>
          <ul className="flex flex-col gap-1.5">
            {entries.map((entry) => (
              <Entry key={entry.table} entry={entry} onGo={onGo} showThrough={depth > 1} />
            ))}
          </ul>
        </li>
      ))}
    </Section>
  );
}

function Section({
  title,
  count,
  hint,
  empty,
  children,
}: {
  title: string;
  count: number;
  hint?: string;
  empty?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h3 className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
        {title} <span className="font-mono">{count}</span>
      </h3>
      {hint && <p className="text-2xs text-fg-subtle">{hint}</p>}
      {count === 0 && empty ? (
        <p className="mt-1 text-2xs text-fg-muted">{empty}</p>
      ) : (
        <ul className="mt-1.5 flex flex-col gap-2">{children}</ul>
      )}
    </section>
  );
}

const DIRECTION_ICON = {
  parent: <ArrowLeft className="size-3.5 shrink-0 text-success" />,
  child: <ArrowRight className="size-3.5 shrink-0 text-warning" />,
  many: <ArrowLeftRight className="size-3.5 shrink-0 text-accent" />,
} as const;

const DIRECTION_TEXT = { parent: 'parent of', child: 'child of', many: 'linked to' } as const;

/** A related table: what links it, and a button to go to it. */
function Entry({
  entry,
  onGo,
  showThrough = false,
}: {
  entry: RelatedTable;
  onGo: (table: string) => void;
  showThrough?: boolean;
}) {
  return (
    <li>
      <button
        type="button"
        aria-label={`Go to ${entry.table}`}
        onClick={() => onGo(entry.table)}
        className="group flex w-full flex-col rounded-md border border-border bg-bg px-2 py-1.5 text-left hover:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="flex w-full items-center gap-1.5">
          {DIRECTION_ICON[entry.direction]}
          <span className="truncate font-mono text-xs text-fg group-hover:text-accent">
            {entry.table}
          </span>
          {entry.rel.source === 'inferred' && <Badge tone="warning">Inferred</Badge>}
          <ChevronRight className="ml-auto size-3.5 shrink-0 text-fg-subtle group-hover:text-accent" />
        </span>
        {showThrough && (
          <span className="text-2xs text-fg-subtle">
            {DIRECTION_TEXT[entry.direction]} <span className="font-mono">{entry.through}</span>
          </span>
        )}
        <RelationText rel={entry.rel} />
      </button>
    </li>
  );
}

function RelationText({ rel }: { rel: ErdRelationship }) {
  return (
    <>
      <span className="mt-0.5 block font-mono text-2xs [overflow-wrap:anywhere] text-fg-muted">
        {rel.source === 'many-to-many'
          ? `through ${rel.via}`
          : `${rel.child}.${rel.childColumns.join(', ')} → ${rel.parent}.${rel.parentColumns.join(', ')}`}
      </span>
      <span className="block text-2xs text-fg-subtle">
        {CARDINALITY_TEXT[rel.cardinality]}
        {rel.constraintName && ` · ${rel.constraintName}`}
        {rel.onDelete &&
          rel.onDelete !== 'NO ACTION' &&
          rel.onDelete !== 'RESTRICT' &&
          ` · on delete ${rel.onDelete.toLowerCase()}`}
      </span>
      {rel.source === 'inferred' && (
        <span className="mt-0.5 block text-2xs text-warning">
          Guessed from matching column names. Not enforced by the database.
        </span>
      )}
    </>
  );
}
