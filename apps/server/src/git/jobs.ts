import { randomUUID } from 'node:crypto';
import type { GitJob, GitRepo } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

const KEEP_FINISHED_MS = 15 * 60_000;
const MAX_OUTPUT_CHARS = 200_000;

interface JobRecord extends GitJob {
  controller: AbortController;
}

export interface JobContext {
  signal: AbortSignal;
  /** Progress text from git's stderr; `\r` rewrites the current line, as in a terminal. */
  write: (chunk: string) => void;
}

/**
 * Network commands (clone, fetch, pull, push) can take minutes, so they run as
 * jobs: the browser starts one, polls it for progress and may cancel it.
 */
export class GitJobs {
  private readonly jobs = new Map<string, JobRecord>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  start(
    meta: Pick<GitJob, 'kind' | 'title' | 'repoId'>,
    run: (ctx: JobContext) => Promise<{ repo?: GitRepo } | void>,
  ): GitJob {
    this.sweep();
    const record: JobRecord = {
      ...meta,
      id: randomUUID(),
      status: 'running',
      output: '',
      error: null,
      startedAt: this.now().toISOString(),
      finishedAt: null,
      repo: null,
      controller: new AbortController(),
    };
    this.jobs.set(record.id, record);
    const write = (chunk: string) => {
      record.output = appendProgress(record.output, chunk);
    };
    void run({ signal: record.controller.signal, write }).then(
      (result) => {
        record.status = 'succeeded';
        record.repo = result?.repo ?? null;
        record.finishedAt = this.now().toISOString();
      },
      (error: unknown) => {
        record.status = record.controller.signal.aborted ? 'cancelled' : 'failed';
        record.error =
          record.status === 'cancelled'
            ? 'Cancelled'
            : error instanceof AppError
              ? error.message
              : 'The command failed';
        record.finishedAt = this.now().toISOString();
      },
    );
    return snapshot(record);
  }

  get(id: string): GitJob {
    const record = this.jobs.get(id);
    if (!record) throw AppError.notFound('Job not found');
    return snapshot(record);
  }

  cancel(id: string): GitJob {
    const record = this.jobs.get(id);
    if (!record) throw AppError.notFound('Job not found');
    if (record.status === 'running') record.controller.abort();
    return snapshot(record);
  }

  /** Waits for a job to finish (tests and the clone-then-add flow). */
  async settle(id: string, timeoutMs = 120_000): Promise<GitJob> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = this.get(id);
      if (job.status !== 'running') return job;
      if (Date.now() > deadline) throw new Error('Job did not finish in time');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  private sweep(): void {
    const cutoff = this.now().getTime() - KEEP_FINISHED_MS;
    for (const [id, job] of this.jobs) {
      if (job.finishedAt && Date.parse(job.finishedAt) < cutoff) this.jobs.delete(id);
    }
  }
}

function snapshot(record: JobRecord): GitJob {
  const { controller: _controller, ...job } = record;
  return { ...job };
}

/** Appends terminal output, honouring `\r` (progress meters rewrite their line). */
export function appendProgress(current: string, chunk: string): string {
  let out = current;
  for (const piece of chunk.split(/(\r\n|\r|\n)/)) {
    if (piece === '\n' || piece === '\r\n') out += '\n';
    else if (piece === '\r') {
      const lineStart = out.lastIndexOf('\n') + 1;
      out = out.slice(0, lineStart);
    } else out += piece;
  }
  return out.length > MAX_OUTPUT_CHARS ? out.slice(out.length - MAX_OUTPUT_CHARS) : out;
}
