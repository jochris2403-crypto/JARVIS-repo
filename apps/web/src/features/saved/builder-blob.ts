import type { BuilderStateBlob } from '@jarvis/shared';
import { z } from 'zod';
import { newId, type BuilderState } from '@/features/query/model';
import { normalizeBuilderState } from '@/features/query/normalize';

/**
 * Version of the builder state written to history and saved queries. Bump it when
 * the builder's shape changes incompatibly; older blobs then open as SQL text.
 */
export const BUILDER_BLOB_VERSION = 1;

export function toBuilderBlob(state: BuilderState): BuilderStateBlob {
  return { version: BUILDER_BLOB_VERSION, state };
}

/*
 * Lenient check of a stored builder state. Only the parts every version of the
 * builder relies on are checked; unknown fields are kept (the builder is being
 * extended) and missing ones take their defaults from `normalizeBuilderState`.
 */
const groupShape: z.ZodType = z.lazy(() =>
  z.looseObject({
    kind: z.literal('group'),
    id: z.string(),
    op: z.enum(['and', 'or']),
    items: z.array(z.union([groupShape, z.looseObject({ kind: z.literal('condition') })])),
  }),
);
const listOf = (shape: Record<string, z.ZodType>) => z.array(z.looseObject(shape)).optional();
const storedStateShape = z.looseObject({
  tables: z
    .array(
      z.looseObject({
        id: z.string(),
        table: z.string().min(1),
        alias: z.string(),
        join: z.looseObject({ type: z.string(), on: z.array(z.looseObject({})) }).nullable(),
      }),
    )
    .min(1),
  distinct: z.boolean().optional(),
  columns: listOf({ id: z.string(), tableId: z.string(), column: z.string() }),
  aggregates: listOf({ id: z.string(), fn: z.string() }),
  where: groupShape.optional(),
  groupBy: listOf({ tableId: z.string(), column: z.string() }),
  having: groupShape.optional(),
  orderBy: listOf({ id: z.string() }),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/**
 * Gives every node a fresh id. Ids come from a counter that restarts with each page
 * load, so a reopened `t1` would clash with the next table the user adds. Every `id`
 * is renamed and every `…Id` reference to it follows, whatever object it is in.
 */
function renumber<T>(state: T): T {
  const ids = new Map<string, string>();
  const collect = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (key === 'id' && typeof child === 'string' && !ids.has(child)) {
          ids.set(child, newId(/^[a-z]/i.test(child) ? child.charAt(0) : 'n'));
        } else collect(child);
      }
    }
  };
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        (key === 'id' || key.endsWith('Id')) && typeof child === 'string'
          ? (ids.get(child) ?? child)
          : rewrite(child),
      ]),
    );
  };
  collect(state);
  return rewrite(state) as T;
}

/**
 * Turns a stored blob back into builder state, or null when it cannot be used (newer
 * or older format, or a shape the builder no longer understands) — the caller then
 * opens the query's SQL text instead.
 */
export function restoreBuilderState(
  blob: { version: number; state: unknown } | null | undefined,
): BuilderState | null {
  if (!blob || blob.version !== BUILDER_BLOB_VERSION) return null;
  const parsed = storedStateShape.safeParse(blob.state);
  if (!parsed.success) return null;
  // Fresh ids first, then the builder's own normaliser fills defaults at every level
  // (older blobs lack fields added since, e.g. subqueries and JSON paths in conditions).
  return normalizeBuilderState(renumber(parsed.data));
}
