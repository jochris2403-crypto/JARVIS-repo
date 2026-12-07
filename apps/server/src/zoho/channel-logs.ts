import fs from 'node:fs';
import path from 'node:path';

/**
 * Hides credentials in a line of output. The Zoho Services extension clones with the
 * user name and password in the repository URL, and git or hg errors repeat that URL.
 */
export function redactSecrets(line: string): string {
  return (
    line
      // scheme://user:password@host → scheme://***@host
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1***@')
      .replace(
        /\b(authorization\s*[:=]\s*)(bearer|basic)?\s*[^\s,'"}]+/gi,
        (_m, head: string, kind) => (kind ? `${head}${kind} ***` : `${head}***`),
      )
      .replace(/\b(password|passwd|pwd)(["']?\s*[:=]\s*["']?)[^\s,'"}&]+/gi, '$1$2***')
  );
}

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Keeps every output channel in a log file as well (`<dir>/<channel>.log`, one older
 * file kept as `.1`), so a failed clone or setup can be read after the fact.
 */
export class ChannelLogs {
  constructor(private readonly dir: string) {}

  file(channel: string): string {
    const name = channel.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'output';
    return path.join(this.dir, `${name}.log`);
  }

  append(channel: string, lines: string[]) {
    if (lines.length === 0) return;
    const file = this.file(channel);
    const stamp = new Date().toISOString();
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      try {
        if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`);
      } catch {
        // No log yet.
      }
      fs.appendFileSync(file, lines.map((l) => `${stamp} ${l}\n`).join(''), { mode: 0o600 });
    } catch {
      // Logging must never break Zoho Services.
    }
  }
}
