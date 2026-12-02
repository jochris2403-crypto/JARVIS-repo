import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SavedQuery, SavedQueryFolder } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

const FILE_NAME = 'saved-queries.json';
const FILE_VERSION = 1;

interface StoreFile {
  version: number;
  folders: SavedQueryFolder[];
  queries: SavedQuery[];
}

export type SavedQueryFields = Omit<SavedQuery, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Saved queries and their folders in `<dataDir>/saved-queries.json`, written
 * atomically with 0600 permissions. Holds query text and builder state only —
 * never credentials or results.
 */
export class SavedQueryStore {
  private readonly file: string;
  private data: StoreFile | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dataDir, FILE_NAME);
  }

  folders(): SavedQueryFolder[] {
    return this.load().folders;
  }

  queries(): SavedQuery[] {
    return this.load().queries;
  }

  getFolder(id: string): SavedQueryFolder {
    const folder = this.load().folders.find((f) => f.id === id);
    if (!folder) throw AppError.notFound('Folder not found');
    return folder;
  }

  getQuery(id: string): SavedQuery {
    const query = this.load().queries.find((q) => q.id === id);
    if (!query) throw AppError.notFound('Saved query not found');
    return query;
  }

  createFolder(name: string): SavedQueryFolder {
    const timestamp = this.now().toISOString();
    const folder: SavedQueryFolder = {
      id: randomUUID(),
      name,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const data = this.load();
    this.save({ ...data, folders: [...data.folders, folder] });
    return folder;
  }

  updateFolder(id: string, name: string): SavedQueryFolder {
    const folder = { ...this.getFolder(id), name, updatedAt: this.now().toISOString() };
    const data = this.load();
    this.save({ ...data, folders: data.folders.map((f) => (f.id === id ? folder : f)) });
    return folder;
  }

  /** Deletes a folder; its queries move out of it. Returns how many moved. */
  deleteFolder(id: string): number {
    this.getFolder(id);
    const data = this.load();
    let moved = 0;
    const queries = data.queries.map((q) => {
      if (q.folderId !== id) return q;
      moved++;
      return { ...q, folderId: null };
    });
    this.save({ ...data, folders: data.folders.filter((f) => f.id !== id), queries });
    return moved;
  }

  createQuery(fields: SavedQueryFields): SavedQuery {
    const timestamp = this.now().toISOString();
    const query: SavedQuery = {
      id: randomUUID(),
      ...fields,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const data = this.load();
    this.save({ ...data, queries: [...data.queries, query] });
    return query;
  }

  updateQuery(id: string, fields: Partial<SavedQueryFields>): SavedQuery {
    const query: SavedQuery = {
      ...this.getQuery(id),
      ...fields,
      id,
      updatedAt: this.now().toISOString(),
    };
    const data = this.load();
    this.save({ ...data, queries: data.queries.map((q) => (q.id === id ? query : q)) });
    return query;
  }

  deleteQuery(id: string): void {
    this.getQuery(id);
    const data = this.load();
    this.save({ ...data, queries: data.queries.filter((q) => q.id !== id) });
  }

  private load(): StoreFile {
    if (this.data) return this.data;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return (this.data = { version: FILE_VERSION, folders: [], queries: [] });
      }
      throw error;
    }
    const parsed = JSON.parse(raw) as StoreFile;
    if (
      parsed.version !== FILE_VERSION ||
      !Array.isArray(parsed.folders) ||
      !Array.isArray(parsed.queries)
    ) {
      throw new Error(`Unsupported saved queries file format in ${this.file}`);
    }
    return (this.data = parsed);
  }

  private save(data: StoreFile): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.data = data;
  }
}
