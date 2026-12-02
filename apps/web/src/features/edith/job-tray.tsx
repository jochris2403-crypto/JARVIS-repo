import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useEdithStore } from './edith-store';
import { JobOutput } from './job-output';

/** Fetch, pull and push of the active repository, with live progress. */
export function JobTray() {
  const all = useEdithStore((s) => s.jobs);
  const repoId = useEdithStore((s) => s.activeRepoId);
  const jobs = all.filter((j) => j.repoId === repoId && j.kind !== 'clone');
  const cancel = useEdithStore((s) => s.cancelJob);
  const dismiss = useEdithStore((s) => s.dismissJob);
  if (!jobs.length) return null;
  return (
    <div className="pointer-events-none absolute right-3 bottom-3 z-20 flex w-[26rem] max-w-[calc(100%-1.5rem)] flex-col gap-2">
      {jobs.slice(0, 3).map((job) => (
        <div key={job.id} className="pointer-events-auto relative rounded-md shadow-overlay">
          <JobOutput job={job} className="bg-surface" />
          <div className="absolute top-1 right-1 flex gap-1">
            {job.status === 'running' ? (
              <Button size="xs" variant="ghost" onClick={() => void cancel(job.id)}>
                Cancel
              </Button>
            ) : (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Dismiss"
                onClick={() => dismiss(job.id)}
              >
                <X />
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
