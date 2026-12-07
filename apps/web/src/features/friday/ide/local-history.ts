/**
 * Local history (JetBrains): a copy of a file each time it is saved, kept in this
 * browser's IndexedDB, so an earlier version can be compared and restored even when it
 * was never committed. Falls back to memory where IndexedDB is unavailable.
 */

export interface Snapshot {
  id: number;
  /** Repository key + path. */
  file: string;
  time: number;
  content: string;
}

const DB = 'stark-friday-history';
const STORE = 'snapshots';
const PER_FILE = 40;
const MAX_BYTES = 1_000_000;

const memory: Snapshot[] = [];
let memoryId = 0;
let dbPromise: Promise<IDBDatabase | null> | null = null;

export const historyFile = (key: string, path: string) => `${key}\n${path}`;

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('file', 'file');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Snapshots of one file, newest first. */
export async function listSnapshots(file: string): Promise<Snapshot[]> {
  const db = await open();
  if (!db)
    return memory.filter((s) => s.file === file).sort((a, b) => b.time - a.time || b.id - a.id);
  const tx = db.transaction(STORE, 'readonly');
  const all = await done(
    tx.objectStore(STORE).index('file').getAll(file) as IDBRequest<Snapshot[]>,
  );
  return all.sort((a, b) => b.time - a.time || b.id - a.id);
}

/** Keeps a copy unless it is identical to the newest one; old copies beyond the limit go. */
export async function addSnapshot(file: string, content: string, time = Date.now()): Promise<void> {
  if (content.length > MAX_BYTES) return;
  const existing = await listSnapshots(file);
  if (existing[0]?.content === content) return;
  const stale = existing.slice(PER_FILE - 1);
  const db = await open();
  if (!db) {
    memory.push({ id: ++memoryId, file, time, content });
    for (const s of stale) memory.splice(memory.indexOf(s), 1);
    return;
  }
  const tx = db.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  store.add({ file, time, content });
  for (const s of stale) store.delete(s.id);
  await new Promise<void>((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}
