import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  HISTORY_MAX_ENTRIES_PER_CONNECTION,
  historyEntrySchema,
  type HistoryEntry,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

const FILE_NAME = 'query-history.jsonl';
/** Rewrite the file once this many dropped entries have accumulated in it. */
const COMPACT_SLACK = 100;

export type NewHistoryEntry = Omit<HistoryEntry, 'id' | 'recordedAt'>;

/**
 * Query history in `<dataDir>/query-history.jsonl`: one JSON entry per line, so
 * recording a run is a single append. Each connection keeps its newest
 * {@link HISTORY_MAX_ENTRIES_PER_CONNECTION} entries; older ones are dropped from
 * memory at once and from the file when it is next compacted (an atomic rewrite,
 * also used for deletes). A line that cannot be read — e.g. cut short by a crash —
 * is skipped rather than failing the whole history.
 */
export class HistoryStore {
  private readonly file: string;
  private entries: HistoryEntry[] | undefined;
  /** Lines in the file that are no longer in `entries`. */
  private stale = 0;

  constructor(
    private readonly dataDir: string,
    private readonly maxPerConnection = HISTORY_MAX_ENTRIES_PER_CONNECTION,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dataDir, FILE_NAME);
  }

  /** All entries, oldest first. */
  list(): readonly HistoryEntry[] {
    return this.load();
  }

  append(input: NewHistoryEntry): HistoryEntry {
    const entries = this.load();
    const entry: HistoryEntry = {
      id: randomUUID(),
      ...input,
      recordedAt: this.now().toISOString(),
    };
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    entries.push(entry);

    const forConnection = entries.filter((e) => e.connectionId === entry.connectionId);
    const excess = forConnection.length - this.maxPerConnection;
    if (excess > 0) {
      const drop = new Set(forConnection.slice(0, excess).map((e) => e.id));
      this.entries = entries.filter((e) => !drop.has(e.id));
      this.stale += drop.size;
      if (this.stale >= COMPACT_SLACK) this.rewrite(this.entries);
    }
    return entry;
  }

  delete(id: string): void {
    const entries = this.load();
    if (!entries.some((e) => e.id === id)) throw AppError.notFound('History entry not found');
    this.rewrite(entries.filter((e) => e.id !== id));
  }

  /** Removes every entry, or those of one connection. Returns how many were removed. */
  clear(connectionId?: string): number {
    const entries = this.load();
    const kept = connectionId ? entries.filter((e) => e.connectionId !== connectionId) : [];
    this.rewrite(kept);
    return entries.length - kept.length;
  }

  private load(): HistoryEntry[] {
    if (this.entries) return this.entries;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return (this.entries = []);
      throw error;
    }
    const entries: HistoryEntry[] = [];
    let lines = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      lines++;
      try {
        const parsed = historyEntrySchema.safeParse(JSON.parse(line));
        if (parsed.success) entries.push(parsed.data);
      } catch {
        // A torn or hand-edited line: skip it.
      }
    }
    // Apply the cap to what was read (it may have been written with a larger one).
    const counts = new Map<string, number>();
    const kept: HistoryEntry[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      const count = (counts.get(entry.connectionId) ?? 0) + 1;
      counts.set(entry.connectionId, count);
      if (count <= this.maxPerConnection) kept.push(entry);
    }
    kept.reverse();
    this.stale = lines - kept.length;
    return (this.entries = kept);
  }

  private rewrite(entries: HistoryEntry[]): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, entries.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.entries = entries;
    this.stale = 0;
  }
}
