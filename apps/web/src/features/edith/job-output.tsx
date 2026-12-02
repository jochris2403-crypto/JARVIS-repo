import type { GitJob } from '@jarvis/shared';
import { CircleCheck, CircleX, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/** A network command's live output, terminal-style. */
export function JobOutput({ job, className }: { job: GitJob; className?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [job.output]);
  return (
    <div className={cn('overflow-hidden rounded-md border border-border bg-bg', className)}>
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5 text-2xs">
        {job.status === 'running' ? (
          <Spinner className="size-3" />
        ) : job.status === 'succeeded' ? (
          <CircleCheck className="size-3 text-success" />
        ) : job.status === 'cancelled' ? (
          <Square className="size-3 text-fg-subtle" />
        ) : (
          <CircleX className="size-3 text-danger" />
        )}
        <span className="truncate font-mono text-fg-muted">{job.title}</span>
      </div>
      <pre
        ref={ref}
        aria-live="polite"
        className="max-h-40 overflow-auto px-2.5 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-fg-muted"
      >
        {job.output.trim() || (job.status === 'running' ? 'Starting…' : 'No output')}
        {job.error && job.status === 'failed' ? `\n${job.error}` : ''}
      </pre>
    </div>
  );
}
