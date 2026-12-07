import type { DatabaseSchema, Relationship, RoutineInfo, TableInfo } from '@jarvis/shared';

/** Database objects the explorer lists, and can open, describe and filter. */
export const OBJECT_KINDS = ['table', 'view', 'procedure', 'function', 'trigger'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface ObjectRef {
  kind: ObjectKind;
  name: string;
}

/** Per-object detail sections; also tabs of the Schematics details panel. */
export type SectionId =
  'columns' | 'indexes' | 'constraints' | 'relationships' | 'triggers' | 'parameters';

export type NodeKind =
  | 'database'
  | 'group'
  | ObjectKind
  | 'section'
  | 'column'
  | 'index'
  | 'constraint'
  | 'relationship'
  | 'parameter';

export type KeyBadge = 'PK' | 'FK' | 'UQ' | 'IDX';

export interface TreeNode {
  /** Stable path-like id, unique within one tree. */
  id: string;
  kind: NodeKind;
  label: string;
  /** Secondary text shown at the right, e.g. a type or a count. */
  detail?: string;
  /** Short markers such as PK / FK on columns. */
  badges?: KeyBadge[];
  /** The object this node is, or belongs to. */
  object?: ObjectRef;
  /** The details tab that shows this node (sections and their items). */
  section?: SectionId;
  /** The table a relationship node points at, for navigation. */
  target?: ObjectRef;
  /** For groups: which object kind they hold. */
  groupKind?: ObjectKind;
  /** Undefined for leaves; an empty array for an expandable node with nothing in it. */
  children?: TreeNode[];
  /** The node's own label matched the search. */
  match?: boolean;
}

export interface TreeFilter {
  query: string;
  /** Object kinds to show. */
  kinds: ReadonlySet<ObjectKind>;
  /** Also match column names (tables and views whose columns match are shown). */
  searchColumns: boolean;
  /** The engine's own names for the groups ("Indices", "Aliases" on Elasticsearch). */
  labels?: KindLabels;
  /** Leave out empty groups of kinds the engine does not have (routines, triggers). */
  hideEmpty?: ReadonlySet<ObjectKind>;
}

export type KindLabels = Record<ObjectKind, { one: string; many: string }>;

export const ALL_KINDS: ReadonlySet<ObjectKind> = new Set(OBJECT_KINDS);

export const KIND_LABELS: KindLabels = {
  table: { one: 'Table', many: 'Tables' },
  view: { one: 'View', many: 'Views' },
  procedure: { one: 'Stored procedure', many: 'Stored procedures' },
  function: { one: 'Function', many: 'Functions' },
  trigger: { one: 'Trigger', many: 'Triggers' },
};

/** The group names for an engine: its own table noun, and aliases on Elasticsearch. */
export function kindLabelsFor(engine: {
  id: string;
  tableNoun: string;
  tableNounPlural: string;
}): KindLabels {
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  return {
    ...KIND_LABELS,
    table: { one: cap(engine.tableNoun), many: cap(engine.tableNounPlural) },
    ...(engine.id === 'elasticsearch' ? { view: { one: 'Alias', many: 'Aliases' } } : {}),
  };
}

/** Kinds an engine without routines or triggers hides when it has none. */
export const ROUTINE_KINDS: ReadonlySet<ObjectKind> = new Set(['procedure', 'function', 'trigger']);

// ── Helpers shared with the details panel ────────────────────────────────────

/** Key markers per column: primary key, foreign key, unique, indexed. */
export function columnKeys(table: TableInfo): Map<string, KeyBadge[]> {
  const result = new Map<string, KeyBadge[]>();
  const add = (column: string, badge: KeyBadge) => {
    const list = result.get(column) ?? [];
    if (!list.includes(badge)) list.push(badge);
    result.set(column, list);
  };
  for (const name of table.primaryKey) add(name, 'PK');
  for (const fk of table.foreignKeys) for (const name of fk.columns) add(name, 'FK');
  for (const index of table.indexes) {
    if (index.primary) continue;
    for (const part of index.columns) {
      if (part.name === null) continue;
      // A single-column unique index makes that column unique; a composite one does not.
      add(part.name, index.unique && index.columns.length === 1 ? 'UQ' : 'IDX');
    }
  }
  const order: KeyBadge[] = ['PK', 'FK', 'UQ', 'IDX'];
  for (const [name, list] of result) {
    // UQ already implies an index.
    const pruned = list.includes('UQ') ? list.filter((b) => b !== 'IDX') : list;
    result.set(
      name,
      pruned.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );
  }
  return result;
}

export interface TableRelationships {
  /** This table's foreign keys: each row points at one parent row. */
  outgoing: Relationship[];
  /** Foreign keys in other tables that point at this one. */
  incoming: Relationship[];
}

/** Declared foreign-key relationships of a table. Self-references appear once, as outgoing. */
export function tableRelationships(schema: DatabaseSchema, table: string): TableRelationships {
  const outgoing = schema.relationships.filter((r) => r.fromTable === table);
  const incoming = schema.relationships.filter(
    (r) => r.toTable === table && r.toSchema === schema.database && r.fromTable !== table,
  );
  return { outgoing, incoming };
}

/** Whether a relationship's parent lives in another database (not navigable here). */
export function isExternal(schema: DatabaseSchema, relationship: Relationship): boolean {
  return relationship.toSchema !== schema.database;
}

export function uniqueConstraints(table: TableInfo) {
  return table.indexes.filter((index) => index.unique && !index.primary);
}

export function constraintCount(table: TableInfo): number {
  return (
    (table.primaryKey.length > 0 ? 1 : 0) +
    uniqueConstraints(table).length +
    table.foreignKeys.length +
    table.checks.length
  );
}

export function routineSignature(routine: RoutineInfo): string {
  const params = routine.parameters
    .map((p) => `${routine.type === 'procedure' ? `${p.mode} ` : ''}${p.name} ${p.dataType}`)
    .join(', ');
  return `${routine.name}(${params})${routine.returns ? ` → ${routine.returns}` : ''}`;
}

export function objectKey(ref: ObjectRef): string {
  return `${ref.kind}:${ref.name}`;
}

/** Parses `kind:name`. Only the first colon separates — names may contain colons. */
export function parseObjectKey(value: string | null): ObjectRef | null {
  if (!value) return null;
  const index = value.indexOf(':');
  if (index <= 0) return null;
  const kind = value.slice(0, index);
  const name = value.slice(index + 1);
  if (!name || !(OBJECT_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as ObjectKind, name };
}

/** Finds an object in the schema; null when it no longer exists (e.g. after a refresh). */
export function findObject(
  schema: DatabaseSchema,
  ref: ObjectRef,
):
  | { type: 'table'; table: TableInfo }
  | { type: 'routine'; routine: RoutineInfo }
  | { type: 'trigger'; trigger: DatabaseSchema['triggers'][number] }
  | null {
  if (ref.kind === 'table' || ref.kind === 'view') {
    const table = schema.tables.find((t) => t.type === ref.kind && t.name === ref.name);
    return table ? { type: 'table', table } : null;
  }
  if (ref.kind === 'trigger') {
    const trigger = schema.triggers.find((t) => t.name === ref.name);
    return trigger ? { type: 'trigger', trigger } : null;
  }
  const routine = schema.routines.find((r) => r.type === ref.kind && r.name === ref.name);
  return routine ? { type: 'routine', routine } : null;
}

// ── Tree construction ───────────────────────────────────────────────────────

const contains = (text: string, query: string) => text.toLowerCase().includes(query);

function section(
  parentId: string,
  id: SectionId,
  label: string,
  object: ObjectRef,
  children: TreeNode[],
): TreeNode {
  return {
    id: `${parentId}/s:${id}`,
    kind: 'section',
    label,
    detail: String(children.length),
    object,
    section: id,
    children,
  };
}

function columnNodes(
  parentId: string,
  table: TableInfo,
  object: ObjectRef,
  onlyMatching: string | null,
): TreeNode[] {
  const keys = columnKeys(table);
  return table.columns
    .filter((c) => onlyMatching === null || contains(c.name, onlyMatching))
    .map((c) => ({
      id: `${parentId}/s:columns/c:${c.name}`,
      kind: 'column' as const,
      label: c.name,
      detail: `${c.columnType}${c.nullable ? '' : ' not null'}`,
      badges: keys.get(c.name),
      object,
      section: 'columns' as const,
      match: onlyMatching !== null || undefined,
    }));
}

function tableNode(
  schema: DatabaseSchema,
  table: TableInfo,
  query: string,
  searchColumns: boolean,
): TreeNode | null {
  const kind = table.type;
  const object: ObjectRef = { kind, name: table.name };
  const id = `${kind}:${table.name}`;
  const nameMatch = query === '' || contains(table.name, query);
  const columnMatch =
    query !== '' && searchColumns && table.columns.some((c) => contains(c.name, query));
  if (!nameMatch && !columnMatch) return null;

  const base: TreeNode = {
    id,
    kind,
    label: table.name,
    detail: String(table.columns.length),
    object,
    match: query !== '' && nameMatch ? true : undefined,
  };

  // Matched only through its columns: show just those columns.
  if (!nameMatch) {
    return {
      ...base,
      children: [section(id, 'columns', 'Columns', object, columnNodes(id, table, object, query))],
    };
  }

  const columns = section(id, 'columns', 'Columns', object, columnNodes(id, table, object, null));
  if (kind === 'view') return { ...base, children: [columns] };

  const indexes = section(
    id,
    'indexes',
    'Indexes',
    object,
    table.indexes.map((index) => ({
      id: `${id}/s:indexes/i:${index.name}`,
      kind: 'index' as const,
      label: index.name,
      detail: `${index.primary ? 'primary' : index.unique ? 'unique' : index.type.toLowerCase()} (${index.columns
        .map((c) => c.name ?? 'expr')
        .join(', ')})`,
      object,
      section: 'indexes' as const,
    })),
  );

  const constraintItems: TreeNode[] = [];
  const constraintId = (name: string) => `${id}/s:constraints/k:${name}`;
  if (table.primaryKey.length > 0) {
    constraintItems.push({
      id: constraintId('PRIMARY'),
      kind: 'constraint',
      label: 'PRIMARY',
      detail: `primary key (${table.primaryKey.join(', ')})`,
      object,
      section: 'constraints',
    });
  }
  for (const index of uniqueConstraints(table)) {
    constraintItems.push({
      id: constraintId(index.name),
      kind: 'constraint',
      label: index.name,
      detail: `unique (${index.columns.map((c) => c.name ?? 'expr').join(', ')})`,
      object,
      section: 'constraints',
    });
  }
  for (const fk of table.foreignKeys) {
    constraintItems.push({
      id: constraintId(fk.name),
      kind: 'constraint',
      label: fk.name,
      detail: `foreign key → ${fk.referencedTable}`,
      object,
      section: 'constraints',
    });
  }
  for (const check of table.checks) {
    constraintItems.push({
      id: constraintId(check.name),
      kind: 'constraint',
      label: check.name,
      detail: `check${check.enforced ? '' : ' (not enforced)'}`,
      object,
      section: 'constraints',
    });
  }
  const constraints = section(id, 'constraints', 'Constraints', object, constraintItems);

  const { outgoing, incoming } = tableRelationships(schema, table.name);
  const relationshipItems: TreeNode[] = [
    ...outgoing.map((r) => ({
      id: `${id}/s:relationships/out:${r.id}`,
      kind: 'relationship' as const,
      label: r.toTable === table.name ? `${r.toTable} (self)` : r.toTable,
      detail: `→ parent · ${r.fromColumns.join(', ')}`,
      object,
      section: 'relationships' as const,
      target: isExternal(schema, r) ? undefined : { kind: 'table' as const, name: r.toTable },
    })),
    ...incoming.map((r) => ({
      id: `${id}/s:relationships/in:${r.id}`,
      kind: 'relationship' as const,
      label: r.fromTable,
      detail: `← child · ${r.fromColumns.join(', ')}`,
      object,
      section: 'relationships' as const,
      target: { kind: 'table' as const, name: r.fromTable },
    })),
  ];
  const relationships = section(id, 'relationships', 'Relationships', object, relationshipItems);

  const children = [columns, indexes, constraints, relationships];
  const triggers = schema.triggers.filter((t) => t.table === table.name);
  if (triggers.length > 0) {
    children.push(
      section(
        id,
        'triggers',
        'Triggers',
        object,
        triggers.map((t) => ({
          id: `${id}/s:triggers/t:${t.name}`,
          kind: 'trigger' as const,
          label: t.name,
          detail: `${t.timing} ${t.event}`.toLowerCase(),
          object: { kind: 'trigger' as const, name: t.name },
        })),
      ),
    );
  }
  return { ...base, children };
}

function routineNode(routine: RoutineInfo, query: string): TreeNode | null {
  const matched = query !== '' && contains(routine.name, query);
  if (query !== '' && !matched) return null;
  const object: ObjectRef = { kind: routine.type, name: routine.name };
  const id = `${routine.type}:${routine.name}`;
  const parameters = routine.parameters.map((p) => ({
    id: `${id}/s:parameters/p:${p.name}`,
    kind: 'parameter' as const,
    label: p.name,
    detail: `${routine.type === 'procedure' ? `${p.mode.toLowerCase()} ` : ''}${p.dataType}`,
    object,
    section: 'parameters' as const,
  }));
  return {
    id,
    kind: routine.type,
    label: routine.name,
    detail: routine.returns ?? undefined,
    object,
    match: matched || undefined,
    children:
      parameters.length > 0
        ? [section(id, 'parameters', 'Parameters', object, parameters)]
        : undefined,
  };
}

export interface ExplorerTree {
  root: TreeNode;
  /** Ids that must be open to reveal search results. Empty when not searching. */
  revealed: ReadonlySet<string>;
  /** Number of objects shown (after filtering). */
  objectCount: number;
}

export const ROOT_ID = 'db';

/** Builds the explorer hierarchy (PROMPT.md §6) for one database, applying search and filters. */
export function buildTree(schema: DatabaseSchema, filter: TreeFilter): ExplorerTree {
  const query = filter.query.trim().toLowerCase();
  const searching = query !== '';
  const revealed = new Set<string>();
  let objectCount = 0;

  const group = (kind: ObjectKind, items: (TreeNode | null)[]): TreeNode | null => {
    if (!filter.kinds.has(kind)) return null;
    const children = items.filter((n): n is TreeNode => n !== null);
    if (searching && children.length === 0) return null;
    if (children.length === 0 && filter.hideEmpty?.has(kind)) return null;
    objectCount += children.length;
    const id = `g:${kind}`;
    if (searching) {
      revealed.add(id);
      // Reveal the matching columns of tables found only through a column.
      for (const child of children) {
        if (!child.match && child.children?.[0]?.section === 'columns') {
          revealed.add(child.id);
          revealed.add(child.children[0].id);
        }
      }
    }
    return {
      id,
      kind: 'group',
      groupKind: kind,
      label: (filter.labels ?? KIND_LABELS)[kind].many,
      detail: String(children.length),
      children,
    };
  };

  const tables = schema.tables.filter((t) => t.type === 'table');
  const views = schema.tables.filter((t) => t.type === 'view');
  const groups = [
    group(
      'table',
      tables.map((t) => tableNode(schema, t, query, filter.searchColumns)),
    ),
    group(
      'view',
      views.map((t) => tableNode(schema, t, query, filter.searchColumns)),
    ),
    group(
      'procedure',
      schema.routines.filter((r) => r.type === 'procedure').map((r) => routineNode(r, query)),
    ),
    group(
      'function',
      schema.routines.filter((r) => r.type === 'function').map((r) => routineNode(r, query)),
    ),
    group(
      'trigger',
      schema.triggers
        .filter((t) => !searching || contains(t.name, query))
        .map((t) => ({
          id: `trigger:${t.name}`,
          kind: 'trigger' as const,
          label: t.name,
          detail: `${t.timing} ${t.event} · ${t.table}`.toLowerCase(),
          object: { kind: 'trigger' as const, name: t.name },
          match: searching || undefined,
        })),
    ),
  ].filter((g): g is TreeNode => g !== null);

  return {
    root: {
      id: ROOT_ID,
      kind: 'database',
      label: schema.database,
      children: groups,
    },
    revealed,
    objectCount,
  };
}

// ── Flattening for rendering and keyboard navigation ─────────────────────────

export interface VisibleNode {
  node: TreeNode;
  level: number;
  parentId: string | null;
  /** 1-based position among siblings, and the sibling count (for aria-posinset/setsize). */
  posInSet: number;
  setSize: number;
}

export function isExpandable(node: TreeNode): boolean {
  return node.children !== undefined && node.children.length > 0;
}

/** The nodes currently visible, in display order, given which ids are open. */
export function flattenVisible(
  roots: readonly TreeNode[],
  isOpen: (id: string) => boolean,
): VisibleNode[] {
  const out: VisibleNode[] = [];
  const walk = (nodes: readonly TreeNode[], level: number, parentId: string | null) => {
    nodes.forEach((node, index) => {
      out.push({ node, level, parentId, posInSet: index + 1, setSize: nodes.length });
      if (isExpandable(node) && isOpen(node.id)) walk(node.children!, level + 1, node.id);
    });
  };
  walk(roots, 1, null);
  return out;
}
