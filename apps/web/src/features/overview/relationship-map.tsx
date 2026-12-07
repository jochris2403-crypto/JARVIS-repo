import { getEngine, type DatabaseSchema } from '@jarvis/shared';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { useMemo } from 'react';
import type { TableDegree } from './metrics';

const SIZE = { width: 360, height: 240 };
const MAX_NODES = 12;

/**
 * A small picture of how the most connected tables reference each other: tables on
 * a circle (larger dot = more relationships), one line per declared foreign key
 * between two of them. The full, editable diagram is the Holomap.
 */
export function RelationshipMap({
  schema,
  degrees,
}: {
  schema: DatabaseSchema;
  degrees: TableDegree[];
}) {
  const noun = getEngine(useActiveEngine()).databaseNoun;
  const layout = useMemo(() => {
    const nodes = degrees.slice(0, MAX_NODES);
    const cx = SIZE.width / 2;
    const cy = SIZE.height / 2;
    const radius = Math.min(cx, cy) - 34;
    const max = Math.max(1, ...nodes.map((n) => n.total));
    const positioned = nodes.map((node, i) => {
      const angle = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
      return {
        ...node,
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
        r: 3 + (node.total / max) * 5,
        anchor: (Math.abs(Math.cos(angle)) < 0.2
          ? 'middle'
          : Math.cos(angle) > 0
            ? 'start'
            : 'end') as 'middle' | 'start' | 'end',
        dx: Math.cos(angle) * 11,
        dy: Math.sin(angle) * 11 + 3,
      };
    });
    const at = new Map(positioned.map((n) => [n.name, n]));
    const edges = schema.relationships.flatMap((rel) => {
      const from = at.get(rel.fromTable);
      const to = rel.toSchema === schema.database ? at.get(rel.toTable) : undefined;
      return from && to && from !== to ? [{ id: rel.id, from, to }] : [];
    });
    return { nodes: positioned, edges };
  }, [schema, degrees]);

  if (layout.nodes.length < 2) {
    return (
      <p className="py-6 text-center text-xs text-fg-muted">
        {layout.nodes.length === 0
          ? `No foreign-key relationships are declared in this ${noun}.`
          : 'Only one table takes part in relationships.'}
      </p>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${SIZE.width} ${SIZE.height}`}
      role="img"
      aria-label={`Relationships between the ${layout.nodes.length} most connected tables`}
      className="h-auto w-full"
    >
      <g className="stroke-border-strong" strokeWidth={1}>
        {layout.edges.map((e) => (
          <line key={e.id} x1={e.from.x} y1={e.from.y} x2={e.to.x} y2={e.to.y} />
        ))}
      </g>
      {layout.nodes.map((n) => (
        <g key={n.name}>
          <title>{`${n.name}: ${n.outgoing} outgoing, ${n.incoming} incoming`}</title>
          <circle cx={n.x} cy={n.y} r={n.r} className="fill-accent" />
          <text
            x={n.x + n.dx}
            y={n.y + n.dy}
            textAnchor={n.anchor}
            fontSize={9}
            className="fill-fg-muted font-mono"
          >
            {n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name}
          </text>
        </g>
      ))}
    </svg>
  );
}
