import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  redisConnectionInputSchema,
  type RedisConnection,
  type RedisConnectionInput,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { EncryptedSecret, SecretBox } from '../security/secret-box.js';

const FILE_NAME = 'redis-connections.json';
const FILE_VERSION = 1;

interface RedisRecord extends Omit<RedisConnection, 'hasPassword'> {
  secret?: EncryptedSecret;
}

interface StoreFile {
  version: number;
  connections: RedisRecord[];
}

/**
 * Saved Redis connections in `<dataDir>/redis-connections.json` (0600, written atomically).
 * Passwords are encrypted with the SecretBox, bound to the connection id.
 */
export class RedisStore {
  private readonly file: string;
  private records: RedisRecord[] | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly secretBox: SecretBox,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dataDir, FILE_NAME);
  }

  list(): RedisConnection[] {
    return this.load().map(toPublic);
  }

  get(id: string): RedisConnection {
    return toPublic(this.find(id));
  }

  create(raw: RedisConnectionInput): RedisConnection {
    const input = redisConnectionInputSchema.parse(raw);
    this.assertNameAvailable(input.name);
    const id = randomUUID();
    const at = this.now().toISOString();
    const { password, ...settings } = input;
    const record: RedisRecord = {
      id,
      ...settings,
      createdAt: at,
      updatedAt: at,
      ...(password ? { secret: this.secretBox.encrypt(password, id) } : {}),
    };
    this.save([...this.load(), record]);
    return toPublic(record);
  }

  update(id: string, raw: RedisConnectionInput): RedisConnection {
    const existing = this.find(id);
    const input = redisConnectionInputSchema.parse(raw);
    this.assertNameAvailable(input.name, id);
    const { password, ...settings } = input;
    const record: RedisRecord = {
      id,
      ...settings,
      createdAt: existing.createdAt,
      updatedAt: this.now().toISOString(),
    };
    // undefined keeps the saved password; '' removes it.
    if (password === undefined) {
      if (existing.secret) record.secret = existing.secret;
    } else if (password !== '') {
      record.secret = this.secretBox.encrypt(password, id);
    }
    this.save(this.load().map((r) => (r.id === id ? record : r)));
    return toPublic(record);
  }

  delete(id: string): void {
    this.find(id);
    this.save(this.load().filter((r) => r.id !== id));
  }

  /** The decrypted password. Never leaves the server. */
  password(id: string): string {
    const record = this.find(id);
    if (!record.secret) return '';
    try {
      return this.secretBox.decrypt(record.secret, id);
    } catch (cause) {
      throw new AppError(
        'INTERNAL_ERROR',
        'The saved Redis password could not be decrypted. Edit the connection and enter it again.',
        { cause },
      );
    }
  }

  private find(id: string): RedisRecord {
    const record = this.load().find((r) => r.id === id);
    if (!record) throw AppError.notFound('Redis connection not found');
    return record;
  }

  private assertNameAvailable(name: string, exceptId?: string): void {
    const wanted = name.trim().toLowerCase();
    if (this.load().some((r) => r.id !== exceptId && r.name.toLowerCase() === wanted)) {
      throw new AppError('CONFLICT', `A Redis connection named "${name}" already exists`);
    }
  }

  private load(): RedisRecord[] {
    if (this.records) return this.records;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return (this.records = []);
      throw error;
    }
    const parsed = JSON.parse(raw) as StoreFile;
    if (parsed.version !== FILE_VERSION || !Array.isArray(parsed.connections)) {
      throw new Error(`Unsupported Redis connections file format in ${this.file}`);
    }
    return (this.records = parsed.connections);
  }

  private save(records: RedisRecord[]): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    const body: StoreFile = { version: FILE_VERSION, connections: records };
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.records = records;
  }
}

function toPublic({ secret, ...rest }: RedisRecord): RedisConnection {
  return { ...rest, hasPassword: secret !== undefined };
}
