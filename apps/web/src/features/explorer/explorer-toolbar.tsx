import { getEngine } from '@jarvis/shared';
import { ListFilter, RefreshCw, Search, X } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { cn } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useExplorerStore, type TreeId } from './explorer-store';
import { kindLabelsFor, OBJECT_KINDS, ROUTINE_KINDS } from './tree-model';

/** Search box, object-type filter and schema refresh for one schema tree. */
export function ExplorerToolbar({ tree, className }: { tree: TreeId; className?: string }) {
  const inputId = useId();
  const filter = useExplorerStore((s) => s.filters[tree]);
  const engine = getEngine(useActiveEngine());
  const setFilter = useExplorerStore((s) => s.setFilter);
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const refreshing = useConnectionStore((s) => s.schemaStatus === 'loading');
  const filtered = filter.kinds.length < OBJECT_KINDS.length;

  return (
    <div className={cn('flex items-center gap-1', className)}>
      <div className="relative min-w-0 flex-1">
        <label htmlFor={inputId} className="sr-only">
          {filter.searchColumns ? 'Search tables and columns' : 'Search objects'}
        </label>
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <input
          id={inputId}
          type="search"
          value={filter.query}
          placeholder="Search schema"
          onChange={(e) => setFilter(tree, { query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && filter.query) {
              e.stopPropagation();
              setFilter(tree, { query: '' });
            }
          }}
          className="h-7 w-full min-w-0 rounded-md border border-border-strong bg-surface-raised pr-7 pl-7 text-xs text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {filter.query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setFilter(tree, { query: '' })}
            className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-fg-subtle hover:text-fg"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <DropdownMenu>
        <Tooltip content="Filter object types">
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={filtered ? 'Filter object types (filtered)' : 'Filter object types'}
              className={cn(filtered && 'text-accent')}
            >
              <ListFilter />
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>Show</DropdownMenuLabel>
          {OBJECT_KINDS.filter(
            (kind) => engine.routines || !ROUTINE_KINDS.has(kind) || engine.id === 'cassandra',
          ).map((kind) => (
            <DropdownMenuCheckboxItem
              key={kind}
              checked={filter.kinds.includes(kind)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(checked) =>
                setFilter(tree, {
                  kinds: checked
                    ? OBJECT_KINDS.filter((k) => k === kind || filter.kinds.includes(k))
                    : filter.kinds.filter((k) => k !== kind),
                })
              }
            >
              {kindLabelsFor(engine)[kind].many}
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Search</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={filter.searchColumns}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(checked) => setFilter(tree, { searchColumns: checked === true })}
          >
            Match column names
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Tooltip content="Refresh schema">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh schema"
          disabled={refreshing}
          onClick={() => void refreshSchema()}
        >
          <RefreshCw className={cn(refreshing && 'animate-spin')} />
        </Button>
      </Tooltip>
    </div>
  );
}
