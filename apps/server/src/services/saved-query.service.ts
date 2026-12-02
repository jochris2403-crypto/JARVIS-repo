import type {
  SavedQuery,
  SavedQueryCreate,
  SavedQueryFolder,
  SavedQueryLibrary,
  SavedQueryUpdate,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { SavedQueryStore } from '../storage/saved-query-store.js';
import type { ConnectionService } from './connection.service.js';

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Saved-query use-cases. Folder names are unique; query names are unique within
 * their folder, so a list never shows two indistinguishable entries.
 */
export class SavedQueryService {
  constructor(
    private readonly store: SavedQueryStore,
    private readonly connections: ConnectionService,
  ) {}

  library(): SavedQueryLibrary {
    return {
      folders: [...this.store.folders()].sort(byName),
      queries: [...this.store.queries()].sort(byName),
    };
  }

  createFolder(name: string): SavedQueryFolder {
    this.assertFolderNameFree(name);
    return this.store.createFolder(name);
  }

  renameFolder(id: string, name: string): SavedQueryFolder {
    this.store.getFolder(id);
    this.assertFolderNameFree(name, id);
    return this.store.updateFolder(id, name);
  }

  deleteFolder(id: string): number {
    return this.store.deleteFolder(id);
  }

  create(input: SavedQueryCreate): SavedQuery {
    this.assertConnection(input.connectionId);
    if (input.folderId) this.store.getFolder(input.folderId);
    this.assertQueryNameFree(input.name, input.folderId);
    return this.store.createQuery(normalise(input));
  }

  update(id: string, input: SavedQueryUpdate): SavedQuery {
    const existing = this.store.getQuery(id);
    if (input.connectionId !== undefined) this.assertConnection(input.connectionId);
    if (input.folderId) this.store.getFolder(input.folderId);
    const next = { ...existing, ...input };
    if (input.name !== undefined || input.folderId !== undefined) {
      this.assertQueryNameFree(next.name, next.folderId, id);
    }
    return this.store.updateQuery(id, normalise(next));
  }

  /** Copies a query into the same folder as "<name> (copy)", "<name> (copy 2)", … */
  duplicate(id: string): SavedQuery {
    const source = this.store.getQuery(id);
    const taken = (name: string) =>
      this.store.queries().some((q) => q.folderId === source.folderId && sameName(q.name, name));
    let name = `${source.name} (copy)`;
    for (let n = 2; taken(name); n++) name = `${source.name} (copy ${n})`;
    const { id: _id, createdAt: _created, updatedAt: _updated, ...fields } = source;
    return this.store.createQuery({ ...fields, name });
  }

  delete(id: string): void {
    this.store.deleteQuery(id);
  }

  private assertConnection(connectionId: string): void {
    if (!this.connections.list().some((c) => c.id === connectionId)) {
      throw AppError.notFound('Connection not found');
    }
  }

  private assertFolderNameFree(name: string, exceptId?: string): void {
    if (this.store.folders().some((f) => f.id !== exceptId && sameName(f.name, name))) {
      throw new AppError('CONFLICT', `A folder named "${name}" already exists`);
    }
  }

  private assertQueryNameFree(name: string, folderId: string | null, exceptId?: string): void {
    const clash = this.store
      .queries()
      .some((q) => q.id !== exceptId && q.folderId === folderId && sameName(q.name, name));
    if (clash) {
      const where = folderId ? `in "${this.store.getFolder(folderId).name}"` : 'outside folders';
      throw new AppError('CONFLICT', `A saved query named "${name}" already exists ${where}`);
    }
  }
}

/** Only visual queries keep builder state. */
function normalise<T extends { mode: SavedQuery['mode']; builder: SavedQuery['builder'] }>(
  fields: T,
): T {
  return fields.mode === 'visual' ? fields : { ...fields, builder: null };
}
