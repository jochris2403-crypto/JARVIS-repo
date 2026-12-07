import {
  Coffee,
  Edit3,
  File,
  FileCode2,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  type LucideIcon,
  type LucideProps,
  RefreshCw,
  Server,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { createElement, useMemo } from 'react';
import { useZohoStore } from './zoho-store';

/** VS Code codicon names the extension uses, drawn with F.R.I.D.A.Y.'s icons. */
const CODICONS: Record<string, LucideIcon> = {
  file: File,
  'file-code': FileCode2,
  'file-text': FileText,
  js: FileCode2,
  typescript: FileCode2,
  python: FileCode2,
  java: Coffee,
  folder: Folder,
  'new-file': FilePlus,
  'new-folder': FolderPlus,
  edit: Edit3,
  refresh: RefreshCw,
  trash: Trash2,
  terminal: SquareTerminal,
  server: Server,
};

function codicon(name: string | undefined): LucideIcon | null {
  if (!name) return null;
  const bare = name.replace(/^\$\((.*)\)$/, '$1').replace(/~spin$/, '');
  return CODICONS[bare] ?? null;
}

/** An extension icon name (`$(refresh)` or `refresh`), drawn if it is known (else `fallback`, else nothing). */
export function Codicon({
  name,
  fallback,
  className,
}: {
  name: string | undefined;
  fallback?: string;
  className?: string;
}) {
  const Icon = codicon(name) ?? codicon(fallback);
  return Icon ? createElement(Icon, { className }) : null;
}

/**
 * Zoho Services' icon: the outline from the installed extension's own activity-bar icon
 * (its path data only, drawn in the current colour), or a generic one before it is known.
 */
export function ZohoServicesIcon(props: LucideProps) {
  const svg = useZohoStore((s) => s.contributes?.iconSvg ?? null);
  const shape = useMemo(() => {
    if (!svg || typeof DOMParser === 'undefined') return null;
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const root = doc.querySelector('svg');
    if (!root) return null;
    const paths = [...doc.querySelectorAll('path')]
      .map((p) => p.getAttribute('d'))
      .filter((d): d is string => Boolean(d));
    if (!paths.length) return null;
    return { viewBox: root.getAttribute('viewBox') ?? '0 0 24 24', paths };
  }, [svg]);
  if (!shape) return <Server {...props} />;
  const { className, ...rest } = props;
  return (
    <svg
      viewBox={shape.viewBox}
      fill="currentColor"
      aria-hidden="true"
      className={className}
      width={rest.size ?? 24}
      height={rest.size ?? 24}
    >
      {shape.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}
