import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors/app-error.js';

const FILE_NAME = 'repos.json';
const FILE_VERSION = 1;

export interface StoredRepo {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  lastOpenedAt: string | null;
}

interface StoreFile {
  version: number;
  repos: StoredRepo[];
}

/**
 * The repositories E.D.I.T.H. knows, in `<dataDir>/repos.json` (atomic writes,
 * 0600). Only names and paths: removing an entry never touches the folder.
 */
export class RepoStore {
  private readonly file: string;
  private data: StoreFile | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dataDir, FILE_NAME);
  }

  list(): StoredRepo[] {
    return this.load().repos;
  }

  get(id: string): StoredRepo {
    const repo = this.load().repos.find((r) => r.id === id);
    if (!repo) throw AppError.notFound('Repository not found');
    return repo;
  }

  findByPath(repoPath: string): StoredRepo | undefined {
    return this.load().repos.find((r) => r.path === repoPath);
  }

  add(name: string, repoPath: string): StoredRepo {
    const repo: StoredRepo = {
      id: randomUUID(),
      name,
      path: repoPath,
      addedAt: this.now().toISOString(),
      lastOpenedAt: null,
    };
    const data = this.load();
    this.save({ ...data, repos: [...data.repos, repo] });
    return repo;
  }

  update(id: string, fields: Partial<Pick<StoredRepo, 'name' | 'lastOpenedAt'>>): StoredRepo {
    const repo = { ...this.get(id), ...fields };
    const data = this.load();
    this.save({ ...data, repos: data.repos.map((r) => (r.id === id ? repo : r)) });
    return repo;
  }

  remove(id: string): void {
    this.get(id);
    const data = this.load();
    this.save({ ...data, repos: data.repos.filter((r) => r.id !== id) });
  }

  private load(): StoreFile {
    if (this.data) return this.data;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return (this.data = { version: FILE_VERSION, repos: [] });
      }
      throw error;
    }
    const parsed = JSON.parse(raw) as StoreFile;
    if (parsed.version !== FILE_VERSION || !Array.isArray(parsed.repos)) {
      throw new Error(`Unsupported repositories file format in ${this.file}`);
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
