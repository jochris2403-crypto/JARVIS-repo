import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  GLOBALS_ENVIRONMENT_ID,
  karenRequestDraftSchema,
  karenResponseSchema,
  type HttpMethod,
  type KarenCollection,
  type KarenCollections,
  type KarenEnvironment,
  type KarenEnvironments,
  type KarenHistoryEntry,
  type KarenHistorySummary,
  type KarenRequestDraft,
  type KarenResponse,
  type KarenSavedRequest,
  type KarenVariableInput,
} from '@jarvis/shared';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import type { EncryptedSecret, SecretBox } from '../security/secret-box.js';

const FILE_NAME = 'karen.json';
const HISTORY_FILE_NAME = 'karen-history.json';
const FILE_VERSION = 1;
/** Oldest entries are dropped beyond this. */
export const MAX_HISTORY = 200;
/** Response bodies are kept in History up to this size. */
export const HISTORY_BODY_LIMIT = 64 * 1024;

interface VariableRecord {
  id: string;
  key: string;
  enabled: boolean;
  secret: boolean;
  /** Plain value of a non-secret variable. */
  value?: string;
  /** Encrypted value of a secret variable. */
  enc?: EncryptedSecret;
}

interface EnvironmentRecord {
  id: string;
  name: string;
  variables: VariableRecord[];
  updatedAt: string;
}

interface RequestRecord {
  id: string;
  collectionId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** The whole draft (URL, headers, auth, body…), encrypted: it may hold tokens and passwords. */
  data: EncryptedSecret;
}

interface StoreFile {
  version: number;
  globals: EnvironmentRecord;
  environments: EnvironmentRecord[];
  collections: KarenCollection[];
  requests: RequestRecord[];
}

interface HistoryRecord {
  id: string;
  sentAt: string;
  name: string;
  method: HttpMethod;
  status: number | null;
  error: string | null;
  durationMs: number | null;
  size: number | null;
  /** URL, environment, request draft and response, encrypted. */
  data: EncryptedSecret;
}

interface HistoryFile {
  version: number;
  entries: HistoryRecord[];
}

const historyPayloadSchema = z.object({
  url: z.string(),
  environmentId: z.string().nullable(),
  request: karenRequestDraftSchema,
  response: karenResponseSchema.nullable(),
});

const MASK = '••••••';

/**
 * K.A.R.E.N.'s saved state under the data directory: environments, collections
 * and saved requests in `karen.json`, sent requests in `karen-history.json`.
 * Secret variables, saved requests and history are encrypted with the SecretBox
 * (each bound to its own record); files are written atomically with 0600.
 */
export class KarenStore {
  private readonly file: string;
  private readonly historyFile: string;
  private data: StoreFile | undefined;
  private history: HistoryFile | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly secretBox: SecretBox,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dataDir, FILE_NAME);
    this.historyFile = path.join(dataDir, HISTORY_FILE_NAME);
  }

  // ── Environments ──

  environments(): KarenEnvironments {
    const data = this.load();
    return {
      globals: this.publicEnvironment(data.globals),
      environments: data.environments.map((e) => this.publicEnvironment(e)),
    };
  }

  createEnvironment(name: string, variables: KarenVariableInput[]): KarenEnvironment {
    const data = this.load();
    this.assertUniqueName(
      data.environments.map((e) => ({ id: e.id, name: e.name })),
      name,
      'An environment',
    );
    const id = randomUUID();
    const record: EnvironmentRecord = {
      id,
      name,
      variables: this.variableRecords(id, variables, []),
      updatedAt: this.now().toISOString(),
    };
    this.save({ ...data, environments: [...data.environments, record] });
    return this.publicEnvironment(record);
  }

  updateEnvironment(id: string, name: string, variables: KarenVariableInput[]): KarenEnvironment {
    const data = this.load();
    if (id === GLOBALS_ENVIRONMENT_ID) {
      const globals: EnvironmentRecord = {
        ...data.globals,
        variables: this.variableRecords(id, variables, data.globals.variables),
        updatedAt: this.now().toISOString(),
      };
      this.save({ ...data, globals });
      return this.publicEnvironment(globals);
    }
    const existing = this.findEnvironment(id);
    this.assertUniqueName(
      data.environments.map((e) => ({ id: e.id, name: e.name })),
      name,
      'An environment',
      id,
    );
    const record: EnvironmentRecord = {
      id,
      name,
      variables: this.variableRecords(id, variables, existing.variables),
      updatedAt: this.now().toISOString(),
    };
    this.save({ ...data, environments: data.environments.map((e) => (e.id === id ? record : e)) });
    return this.publicEnvironment(record);
  }

  deleteEnvironment(id: string): void {
    if (id === GLOBALS_ENVIRONMENT_ID)
      throw new AppError('BAD_REQUEST', 'Globals cannot be deleted');
    this.findEnvironment(id);
    const data = this.load();
    this.save({ ...data, environments: data.environments.filter((e) => e.id !== id) });
  }

  /**
   * Variable lookup for sending: the environment's enabled variables, then the
   * globals. `mask` replaces secret values, for what is shown and recorded.
   */
  lookup(environmentId: string | null, mask = false): (name: string) => string | undefined {
    const data = this.load();
    const env = environmentId ? data.environments.find((e) => e.id === environmentId) : undefined;
    if (environmentId && environmentId !== GLOBALS_ENVIRONMENT_ID && !env) {
      throw new AppError('NOT_FOUND', 'That environment no longer exists');
    }
    const layers = [env, data.globals].filter((e): e is EnvironmentRecord => !!e);
    return (name) => {
      for (const layer of layers) {
        const v = layer.variables.find((x) => x.enabled && x.key === name);
        if (!v) continue;
        if (v.secret) return mask ? MASK : this.decryptVariable(layer.id, v);
        return v.value ?? '';
      }
      return undefined;
    };
  }

  // ── Collections and saved requests ──

  collections(): KarenCollections {
    const data = this.load();
    return {
      collections: data.collections,
      requests: data.requests.map((r) => this.publicRequest(r)),
    };
  }

  createCollection(name: string, parentId: string | null): KarenCollection {
    const data = this.load();
    if (parentId) this.findCollection(parentId);
    const timestamp = this.now().toISOString();
    const record: KarenCollection = {
      id: randomUUID(),
      name,
      parentId,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.save({ ...data, collections: [...data.collections, record] });
    return record;
  }

  updateCollection(
    id: string,
    input: { name?: string; parentId?: string | null },
  ): KarenCollection {
    const data = this.load();
    const existing = this.findCollection(id);
    if (input.parentId) {
      this.findCollection(input.parentId);
      // A folder cannot move into itself or one of its own folders.
      if (this.descendants(id).has(input.parentId) || input.parentId === id) {
        throw new AppError('BAD_REQUEST', 'A folder cannot be moved into itself');
      }
    }
    const record: KarenCollection = {
      ...existing,
      name: input.name ?? existing.name,
      parentId: input.parentId === undefined ? existing.parentId : input.parentId,
      updatedAt: this.now().toISOString(),
    };
    this.save({ ...data, collections: data.collections.map((c) => (c.id === id ? record : c)) });
    return record;
  }

  /** Deletes a collection with its folders and requests. */
  deleteCollection(id: string): void {
    this.findCollection(id);
    const data = this.load();
    const gone = this.descendants(id);
    gone.add(id);
    this.save({
      ...data,
      collections: data.collections.filter((c) => !gone.has(c.id)),
      requests: data.requests.filter((r) => !gone.has(r.collectionId)),
    });
  }

  saveRequest(collectionId: string, name: string, request: KarenRequestDraft): KarenSavedRequest {
    this.findCollection(collectionId);
    const data = this.load();
    const id = randomUUID();
    const timestamp = this.now().toISOString();
    const record: RequestRecord = {
      id,
      collectionId,
      name,
      createdAt: timestamp,
      updatedAt: timestamp,
      data: this.encryptRequest(id, { ...request, name }),
    };
    this.save({ ...data, requests: [...data.requests, record] });
    return this.publicRequest(record);
  }

  updateRequest(
    id: string,
    input: { collectionId?: string; name?: string; request?: KarenRequestDraft },
  ): KarenSavedRequest {
    const data = this.load();
    const existing = this.findRequest(id);
    if (input.collectionId) this.findCollection(input.collectionId);
    const name = input.name ?? existing.name;
    const draft = input.request ?? this.decryptRequest(existing);
    const record: RequestRecord = {
      ...existing,
      collectionId: input.collectionId ?? existing.collectionId,
      name,
      updatedAt: this.now().toISOString(),
      data: this.encryptRequest(id, { ...draft, name }),
    };
    this.save({ ...data, requests: data.requests.map((r) => (r.id === id ? record : r)) });
    return this.publicRequest(record);
  }

  duplicateRequest(id: string): KarenSavedRequest {
    const existing = this.findRequest(id);
    return this.saveRequest(
      existing.collectionId,
      `${existing.name} copy`.slice(0, 120),
      this.decryptRequest(existing),
    );
  }

  deleteRequest(id: string): void {
    this.findRequest(id);
    const data = this.load();
    this.save({ ...data, requests: data.requests.filter((r) => r.id !== id) });
  }

  // ── History ──

  addHistory(entry: Omit<KarenHistoryEntry, 'id'>): KarenHistorySummary {
    const id = randomUUID();
    const response: KarenResponse | null = entry.response
      ? {
          ...entry.response,
          ...(entry.response.body.length > HISTORY_BODY_LIMIT
            ? { body: entry.response.body.slice(0, HISTORY_BODY_LIMIT), truncated: true }
            : {}),
        }
      : null;
    const record: HistoryRecord = {
      id,
      sentAt: entry.sentAt,
      name: entry.name,
      method: entry.method,
      status: entry.status,
      error: entry.error,
      durationMs: entry.durationMs,
      size: entry.size,
      data: this.secretBox.encrypt(
        JSON.stringify({
          url: entry.url,
          environmentId: entry.environmentId,
          request: entry.request,
          response,
        }),
        `karen:history:${id}`,
      ),
    };
    const entries = [record, ...this.loadHistory().entries].slice(0, MAX_HISTORY);
    this.saveHistory({ version: FILE_VERSION, entries });
    return this.historySummary(record);
  }

  listHistory(): KarenHistorySummary[] {
    return this.loadHistory().entries.flatMap((r) => {
      try {
        return [this.historySummary(r)];
      } catch {
        return []; // Unreadable with this key: skip rather than fail the list.
      }
    });
  }

  getHistory(id: string): KarenHistoryEntry {
    const record = this.loadHistory().entries.find((e) => e.id === id);
    if (!record) throw new AppError('NOT_FOUND', 'That history entry no longer exists');
    const payload = this.historyPayload(record);
    return { ...this.historySummary(record), ...payload };
  }

  deleteHistory(id: string): void {
    const history = this.loadHistory();
    this.saveHistory({ ...history, entries: history.entries.filter((e) => e.id !== id) });
  }

  clearHistory(): void {
    this.saveHistory({ version: FILE_VERSION, entries: [] });
  }

  // ── Internals ──

  private historyPayload(record: HistoryRecord) {
    return historyPayloadSchema.parse(
      JSON.parse(this.secretBox.decrypt(record.data, `karen:history:${record.id}`)),
    );
  }

  private historySummary(record: HistoryRecord): KarenHistorySummary {
    const { data: _data, ...summary } = record;
    return { ...summary, url: this.historyPayload(record).url };
  }

  private publicEnvironment(record: EnvironmentRecord): KarenEnvironment {
    return {
      id: record.id,
      name: record.name,
      updatedAt: record.updatedAt,
      variables: record.variables.map((v) => ({
        id: v.id,
        key: v.key,
        value: v.secret ? '' : (v.value ?? ''),
        secret: v.secret,
        enabled: v.enabled,
        hasValue: v.secret ? !!v.enc : (v.value ?? '') !== '',
      })),
    };
  }

  private variableRecords(
    envId: string,
    inputs: KarenVariableInput[],
    existing: VariableRecord[],
  ): VariableRecord[] {
    return inputs
      .filter((v) => v.key.trim() !== '')
      .map((input) => {
        const before = existing.find((e) => e.id === input.id);
        const secret = input.secret ?? false;
        // Null: keep what is stored (secrets are never sent to the browser to be sent back).
        let value = input.value;
        if (value === null) {
          value = before
            ? before.secret
              ? this.decryptVariable(envId, before)
              : (before.value ?? '')
            : '';
        }
        const record: VariableRecord = {
          id: input.id,
          key: input.key.trim(),
          enabled: input.enabled ?? true,
          secret,
        };
        if (secret) {
          if (value !== '')
            record.enc = this.secretBox.encrypt(value, `karen:var:${envId}:${input.id}`);
        } else record.value = value;
        return record;
      });
  }

  private decryptVariable(envId: string, v: VariableRecord): string {
    if (!v.enc) return '';
    try {
      return this.secretBox.decrypt(v.enc, `karen:var:${envId}:${v.id}`);
    } catch {
      throw new AppError(
        'INTERNAL_ERROR',
        `The secret variable "${v.key}" could not be decrypted. The encryption key may have changed — enter its value again.`,
      );
    }
  }

  private encryptRequest(id: string, draft: KarenRequestDraft): EncryptedSecret {
    return this.secretBox.encrypt(JSON.stringify(draft), `karen:request:${id}`);
  }

  private decryptRequest(record: RequestRecord): KarenRequestDraft {
    return karenRequestDraftSchema.parse(
      JSON.parse(this.secretBox.decrypt(record.data, `karen:request:${record.id}`)),
    );
  }

  private publicRequest(record: RequestRecord): KarenSavedRequest {
    let request: KarenRequestDraft;
    try {
      request = this.decryptRequest(record);
    } catch {
      request = karenRequestDraftSchema.parse({ name: record.name });
    }
    const { data: _data, ...meta } = record;
    return { ...meta, request };
  }

  private descendants(id: string): Set<string> {
    const all = this.load().collections;
    const out = new Set<string>();
    const queue = [id];
    while (queue.length) {
      const current = queue.pop()!;
      for (const c of all) {
        if (c.parentId === current && !out.has(c.id)) {
          out.add(c.id);
          queue.push(c.id);
        }
      }
    }
    return out;
  }

  private assertUniqueName(
    items: { id: string; name: string }[],
    name: string,
    what: string,
    except?: string,
  ): void {
    if (items.some((i) => i.id !== except && i.name.toLowerCase() === name.toLowerCase())) {
      throw new AppError('CONFLICT', `${what} named "${name}" already exists`);
    }
  }

  private findEnvironment(id: string): EnvironmentRecord {
    const found = this.load().environments.find((e) => e.id === id);
    if (!found) throw new AppError('NOT_FOUND', 'That environment no longer exists');
    return found;
  }

  private findCollection(id: string): KarenCollection {
    const found = this.load().collections.find((c) => c.id === id);
    if (!found) throw new AppError('NOT_FOUND', 'That collection no longer exists');
    return found;
  }

  private findRequest(id: string): RequestRecord {
    const found = this.load().requests.find((r) => r.id === id);
    if (!found) throw new AppError('NOT_FOUND', 'That saved request no longer exists');
    return found;
  }

  private load(): StoreFile {
    if (this.data) return this.data;
    const empty: StoreFile = {
      version: FILE_VERSION,
      globals: { id: GLOBALS_ENVIRONMENT_ID, name: 'Globals', variables: [], updatedAt: '' },
      environments: [],
      collections: [],
      requests: [],
    };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoreFile>;
      this.data = { ...empty, ...parsed, version: FILE_VERSION };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AppError('INTERNAL_ERROR', `Could not read ${FILE_NAME}`);
      }
      this.data = empty;
    }
    return this.data;
  }

  private save(data: StoreFile): void {
    this.write(this.file, data);
    this.data = data;
  }

  private loadHistory(): HistoryFile {
    if (this.history) return this.history;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf8')) as HistoryFile;
      this.history = {
        version: FILE_VERSION,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      };
    } catch {
      this.history = { version: FILE_VERSION, entries: [] };
    }
    return this.history;
  }

  private saveHistory(history: HistoryFile): void {
    this.write(this.historyFile, history);
    this.history = history;
  }

  private write(file: string, body: unknown): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
