import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GitJob } from '@jarvis/shared';
import { Button } from '@/components/ui/button';
import { useEdithStore } from './edith-store';
import { JobOutput } from './job-output';

/** How long a finished job stays in the tray (its result is also in the notifications). */
const JOB_LINGER_MS = { succeeded: 5_000, cancelled: 5_000, failed: 12_000 } as const;

/** Fetch, pull and push of the active repository, with live progress. */
export function JobTray() {
  const all = useEdithStore((s) => s.jobs);
  const repoId = useEdithStore((s) => s.activeRepoId);
  const jobs = all.filter((j) => j.repoId === repoId && j.kind !== 'clone');
  if (!jobs.length) return null;
  return (
    <div className="pointer-events-none absolute right-3 bottom-3 z-20 flex w-[26rem] max-w-[calc(100%-1.5rem)] flex-col gap-2">
      {jobs.slice(0, 3).map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
    </div>
  );
}

function JobCard({ job }: { job: GitJob }) {
  const cancel = useEdithStore((s) => s.cancelJob);
  const dismiss = useEdithStore((s) => s.dismissJob);
  const [hovered, setHovered] = useState(false);
  const finished = job.status !== 'running';

  // A finished job goes away on its own, unless the pointer is on it.
  useEffect(() => {
    if (!finished || hovered) return;
    const timer = setTimeout(
      () => dismiss(job.id),
      JOB_LINGER_MS[job.status as keyof typeof JOB_LINGER_MS] ?? JOB_LINGER_MS.succeeded,
    );
    return () => clearTimeout(timer);
  }, [finished, hovered, job.id, job.status, dismiss]);

  return (
    <div
      className="pointer-events-auto relative rounded-md shadow-overlay"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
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
  );
}
