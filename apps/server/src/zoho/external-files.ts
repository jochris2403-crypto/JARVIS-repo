import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitFileContent } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/**
 * Files Zoho Services opens outside E.D.I.T.H.'s repositories: a deployment's
 * `server.xml` or logs, a Mercurial project. Read and saved by absolute path, with the
 * same change detection as repository files. Only while Zoho Services is on (it runs
 * commands like the terminal), and never inside STARK's own data folder.
 */

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RAW_BYTES = 50 * 1024 * 1024;

const sha1 = (bytes: Buffer) => createHash('sha1').update(bytes).digest('hex');
const isBinary = (buffer: Buffer) => buffer.subarray(0, 8000).includes(0);

export class ExternalFiles {
  constructor(
    /** STARK's data folder (connections, credentials): never served. */
    private readonly dataDir: string,
    /** Folders besides the home folder that may be read (project roots). */
    private readonly extraRoots: () => string[],
  ) {}

  resolve(file: string): string {
    if (!file || !path.isAbsolute(file))
      throw new AppError('BAD_REQUEST', 'An absolute path is required');
    const full = path.resolve(file);
    let real = full;
    try {
      real = fs.realpathSync(full);
    } catch {
      // A file that does not exist yet: check its folder.
      try {
        real = path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
      } catch {
        real = full;
      }
    }
    const within = (root: string) => {
      let r = path.resolve(root);
      try {
        r = fs.realpathSync(r);
      } catch {
        // Keep the resolved path.
      }
      return real === r || real.startsWith(r + path.sep);
    };
    if (within(this.dataDir)) throw new AppError('FORBIDDEN', 'That file belongs to STARK itself');
    if (!within(os.homedir()) && !this.extraRoots().some(within)) {
      throw new AppError('FORBIDDEN', 'Only files in your home folder or a project can be opened');
    }
    return real;
  }

  read(file: string): GitFileContent {
    const full = this.resolve(file);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return { path: file, content: null, binary: false, size: 0, hash: null, utf8: true };
    }
    if (!stat.isFile()) throw new AppError('BAD_REQUEST', 'Not a file');
    if (stat.size > MAX_FILE_BYTES) {
      const head = Buffer.alloc(8000);
      const fd = fs.openSync(full, 'r');
      try {
        fs.readSync(fd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (isBinary(head))
        return { path: file, content: null, binary: true, size: stat.size, hash: null, utf8: true };
      throw new AppError('BAD_REQUEST', 'The file is too large to open here (over 5 MB)');
    }
    const buffer = fs.readFileSync(full);
    const binary = isBinary(buffer);
    const text = binary ? null : buffer.toString('utf8');
    return {
      path: file,
      content: text,
      binary,
      size: stat.size,
      hash: sha1(buffer),
      utf8: text === null || Buffer.from(text, 'utf8').equals(buffer),
    };
  }

  raw(file: string): { full: string; size: number } {
    const full = this.resolve(file);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      throw new AppError('NOT_FOUND', `${file} does not exist`);
    }
    if (!stat.isFile()) throw new AppError('BAD_REQUEST', 'Not a file');
    if (stat.size > MAX_RAW_BYTES)
      throw new AppError('BAD_REQUEST', 'The file is too large to preview here (over 50 MB)');
    return { full, size: stat.size };
  }

  write(input: { path: string; content: string; expectedHash?: string | null | undefined }): {
    hash: string;
    size: number;
  } {
    const full = this.resolve(input.path);
    if (input.expectedHash !== undefined) {
      let current: string | null;
      try {
        current = sha1(fs.readFileSync(full));
      } catch {
        current = null;
      }
      if (current !== input.expectedHash) {
        throw new AppError(
          'CONFLICT',
          current === null
            ? `${input.path} was deleted on disk since you opened it`
            : input.expectedHash === null
              ? `${input.path} already exists`
              : `${input.path} changed on disk since you opened it`,
        );
      }
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const bytes = Buffer.from(input.content, 'utf8');
    fs.writeFileSync(full, bytes);
    return { hash: sha1(bytes), size: bytes.length };
  }
}
