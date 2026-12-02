import type { DatabaseOverview, HistoryEntry, SavedQuery, SavedQueryFolder } from '@jarvis/shared';

/** In-memory query history and saved queries for the fake API (see fake-api.ts). */
export interface FakeLibrary {
  history: HistoryEntry[];
  folders: SavedQueryFolder[];
  queries: SavedQuery[];
  overview: DatabaseOverview;
}

export const FAKE_OVERVIEW: DatabaseOverview = {
  database: 'shop',
  server: {
    version: '8.0.45',
    versionComment: 'MySQL Community Server - GPL',
    uptimeSeconds: 7200,
  },
  charset: 'utf8mb4',
  collation: 'utf8mb4_0900_ai_ci',
  sizes: { dataBytes: 49152, indexBytes: 32768, freeBytes: 0 },
  columnCollations: [{ collation: 'utf8mb4_0900_ai_ci', columns: 5 }],
  eventCount: 0,
  status: [
    { name: 'Uptime', value: '7200' },
    { name: 'Threads_connected', value: '3' },
    { name: 'Questions', value: '14400' },
  ],
  variables: [{ name: 'max_connections', value: '151' }],
  unavailable: [],
  loadedAt: '2026-01-01T00:00:00.000Z',
};

export function createFakeLibrary(initial: Partial<FakeLibrary> = {}): FakeLibrary {
  return { history: [], folders: [], queries: [], overview: FAKE_OVERVIEW, ...initial };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);

let sequence = 0;
const id = () => `10000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
const now = () => '2026-01-02T00:00:00.000Z';

/**
 * Handles `/history`, `/saved-queries` and `/saved-query-folders`. Returns null for
 * any other path.
 */
export function handleLibrary(
  library: FakeLibrary,
  method: string,
  url: string,
  body: Record<string, unknown> | undefined,
): Response | null {
  const [path = '', search = ''] = url.split('?');
  const params = new URLSearchParams(search);

  if (path === '/history') {
    if (method === 'GET') {
      const needle = params.get('search')?.toLowerCase();
      const matches = [...library.history]
        .reverse()
        .filter(
          (e) =>
            (!params.get('connectionId') || e.connectionId === params.get('connectionId')) &&
            (!params.get('database') || e.database === params.get('database')) &&
            (!params.get('status') || e.status === params.get('status')) &&
            (!params.get('mode') || e.mode === params.get('mode')) &&
            (!needle || e.sql.toLowerCase().includes(needle)),
        );
      const limit = Number(params.get('limit') ?? 200);
      return json({ entries: matches.slice(0, limit), total: matches.length });
    }
    if (method === 'POST') {
      const entry = {
        builder: null,
        statement: null,
        rowCount: null,
        affectedRows: null,
        errorMessage: null,
        errorCode: null,
        ...body,
        id: id(),
        recordedAt: now(),
      } as HistoryEntry;
      if (entry.mode === 'sql') entry.builder = null;
      library.history.push(entry);
      return json(entry, 201);
    }
    if (method === 'DELETE') {
      const connectionId = params.get('connectionId');
      const before = library.history.length;
      library.history = connectionId
        ? library.history.filter((e) => e.connectionId !== connectionId)
        : [];
      return json({ deleted: before - library.history.length });
    }
  }
  const entry = /^\/history\/([^/]+)$/.exec(path);
  if (entry && method === 'DELETE') {
    if (!library.history.some((e) => e.id === entry[1])) return fail(404, 'NOT_FOUND', 'Not found');
    library.history = library.history.filter((e) => e.id !== entry[1]);
    return json({ deleted: true });
  }

  if (path === '/saved-queries' && method === 'GET') {
    return json({ folders: library.folders, queries: library.queries });
  }
  if (path === '/saved-queries' && method === 'POST') {
    const query = {
      description: '',
      folderId: null,
      builder: null,
      ...body,
      id: id(),
      createdAt: now(),
      updatedAt: now(),
    } as SavedQuery;
    query.name = query.name.trim();
    const clash = library.queries.some(
      (q) => q.folderId === query.folderId && q.name.toLowerCase() === query.name.toLowerCase(),
    );
    if (clash) return fail(409, 'CONFLICT', `A saved query named "${query.name}" already exists`);
    library.queries.push(query);
    return json(query, 201);
  }
  const duplicate = /^\/saved-queries\/([^/]+)\/duplicate$/.exec(path);
  if (duplicate && method === 'POST') {
    const source = library.queries.find((q) => q.id === duplicate[1]);
    if (!source) return fail(404, 'NOT_FOUND', 'Saved query not found');
    const copy = { ...source, id: id(), name: `${source.name} (copy)` };
    library.queries.push(copy);
    return json(copy, 201);
  }
  const query = /^\/saved-queries\/([^/]+)$/.exec(path);
  if (query) {
    const existing = library.queries.find((q) => q.id === query[1]);
    if (!existing) return fail(404, 'NOT_FOUND', 'Saved query not found');
    if (method === 'PATCH') {
      const next = { ...existing, ...body, updatedAt: now() } as SavedQuery;
      library.queries = library.queries.map((q) => (q.id === existing.id ? next : q));
      return json(next);
    }
    if (method === 'DELETE') {
      library.queries = library.queries.filter((q) => q.id !== existing.id);
      return json({ deleted: true });
    }
  }
  if (path === '/saved-query-folders' && method === 'POST') {
    const name = String(body?.name ?? '').trim();
    if (library.folders.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
      return fail(409, 'CONFLICT', `A folder named "${name}" already exists`);
    }
    const folder = { id: id(), name, createdAt: now(), updatedAt: now() };
    library.folders.push(folder);
    return json(folder, 201);
  }
  const folder = /^\/saved-query-folders\/([^/]+)$/.exec(path);
  if (folder) {
    const existing = library.folders.find((f) => f.id === folder[1]);
    if (!existing) return fail(404, 'NOT_FOUND', 'Folder not found');
    if (method === 'PATCH') {
      const next = { ...existing, name: String(body?.name ?? '').trim(), updatedAt: now() };
      library.folders = library.folders.map((f) => (f.id === existing.id ? next : f));
      return json(next);
    }
    if (method === 'DELETE') {
      let movedQueries = 0;
      library.folders = library.folders.filter((f) => f.id !== existing.id);
      library.queries = library.queries.map((q) => {
        if (q.folderId !== existing.id) return q;
        movedQueries++;
        return { ...q, folderId: null };
      });
      return json({ movedQueries });
    }
  }
  return null;
}
