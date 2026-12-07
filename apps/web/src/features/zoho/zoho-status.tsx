import { Loader2 } from 'lucide-react';
import { useZohoStore } from './zoho-store';

/** Zoho Services' status-bar entries (window progress, like VS Code's status bar). */
export function ZohoStatusItems() {
  const progress = useZohoStore((s) => s.progress);
  const status = progress.filter((p) => p.kind === 'status');
  if (!status.length) return null;
  return (
    <>
      {status.map((p) => (
        <span
          key={p.id}
          className="flex min-w-0 items-center gap-1 truncate"
          title={p.message}
          role="status"
        >
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="truncate">{p.message}</span>
        </span>
      ))}
    </>
  );
}
