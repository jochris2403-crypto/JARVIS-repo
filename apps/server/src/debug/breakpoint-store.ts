import fs from 'node:fs';
import path from 'node:path';
import type { DebugBreakpoint, DebugKind } from '@jarvis/shared';

/*
 * F.R.I.D.A.Y.'s breakpoints, for every debugger (Java through Zoho Services, Node.js,
 * Chrome), like VS Code's: kept in `<data>/debug/breakpoints.json` with the exception
 * filters chosen per kind of debugger. What a debugger says about each breakpoint
 * (verified, its message) is kept in memory only.
 */

type Plain = Omit<DebugBreakpoint, 'verified' | 'message'>;
type Listener = (file: string | null) => void;

interface StoreFile {
  version: 1;
  breakpoints: Record<string, Plain[]>;
  exceptionFilters: Partial<Record<DebugKind, string[]>>;
}

export class BreakpointStore {
  private readonly file: string;
  private readonly bps = new Map<string, DebugBreakpoint[]>();
  private filters: Partial<Record<DebugKind, string[]>> = {};
  private readonly listeners = new Set<Listener>();
  private readonly filterListeners = new Set<(kind: DebugKind) => void>();

  /** `legacy`: Zoho Services' breakpoints.json from before, read once if this store has none. */
  constructor(dataDir: string, legacy?: string) {
    this.file = path.join(dataDir, 'debug', 'breakpoints.json');
    if (!this.load(this.file) && legacy) this.loadLegacy(legacy);
  }

  private load(file: string): boolean {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoreFile>;
      for (const [f, list] of Object.entries(raw.breakpoints ?? {})) {
        if (Array.isArray(list) && list.length) this.bps.set(f, list.map(clean));
      }
      if (raw.exceptionFilters && typeof raw.exceptionFilters === 'object')
        this.filters = raw.exceptionFilters;
      return true;
    } catch {
      return false;
    }
  }

  private loadLegacy(file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, DebugBreakpoint[]>;
      for (const [f, list] of Object.entries(raw)) {
        if (Array.isArray(list) && list.length) this.bps.set(f, list.map(clean));
      }
      if (this.bps.size) this.save();
    } catch {
      // Nothing to bring over.
    }
  }

  private save() {
    const data: StoreFile = {
      version: 1,
      breakpoints: Object.fromEntries([...this.bps].map(([f, list]) => [f, list.map(clean)])),
      exceptionFilters: this.filters,
    };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
      fs.renameSync(tmp, this.file);
    } catch {
      // Kept in memory; the next change tries again.
    }
  }

  all(): Record<string, DebugBreakpoint[]> {
    return Object.fromEntries(this.bps);
  }

  get(file: string): DebugBreakpoint[] {
    return this.bps.get(file) ?? [];
  }

  files(): string[] {
    return [...this.bps.keys()];
  }

  /** Replaces a file's breakpoints (one per line). */
  set(file: string, list: Plain[]) {
    const known = this.bps.get(file) ?? [];
    const unique = new Map<number, DebugBreakpoint>();
    for (const b of list) {
      const before = known.find((k) => k.line === b.line);
      // Keep what the debugger said while the breakpoint itself is unchanged.
      const same =
        before &&
        before.enabled === b.enabled &&
        before.condition === b.condition &&
        before.hitCondition === b.hitCondition &&
        before.logMessage === b.logMessage;
      unique.set(b.line, same ? before : clean(b));
    }
    const sorted = [...unique.values()].sort((a, b) => a.line - b.line);
    if (sorted.length) this.bps.set(file, sorted);
    else this.bps.delete(file);
    this.save();
    this.emit(file);
  }

  /** What a debugger said about the file's breakpoints (by line). */
  verified(file: string, result: { line: number; verified: boolean; message?: string }[]) {
    const list = this.bps.get(file);
    if (!list) return;
    this.bps.set(
      file,
      list.map((b) => {
        const r = result.find((x) => x.line === b.line);
        if (!r) return b;
        const { message: _old, ...rest } = b;
        return { ...rest, verified: r.verified, ...(r.message ? { message: r.message } : {}) };
      }),
    );
    this.emit(null);
  }

  exceptionFilters(): Partial<Record<DebugKind, string[]>> {
    return { ...this.filters };
  }

  setExceptionFilters(kind: DebugKind, filters: string[]) {
    this.filters = { ...this.filters, [kind]: [...new Set(filters)] };
    this.save();
    for (const l of this.filterListeners) l(kind);
  }

  /** `file` changed (null: only what debuggers said about breakpoints changed). */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onFiltersChange(listener: (kind: DebugKind) => void): () => void {
    this.filterListeners.add(listener);
    return () => this.filterListeners.delete(listener);
  }

  private emit(file: string | null) {
    for (const l of this.listeners) {
      try {
        l(file);
      } catch {
        // One listener's failure must not stop the others.
      }
    }
  }
}

function clean(b: DebugBreakpoint | Plain): DebugBreakpoint {
  return {
    line: b.line,
    enabled: b.enabled !== false,
    ...(b.condition ? { condition: b.condition } : {}),
    ...(b.hitCondition ? { hitCondition: b.hitCondition } : {}),
    ...(b.logMessage ? { logMessage: b.logMessage } : {}),
  };
}
