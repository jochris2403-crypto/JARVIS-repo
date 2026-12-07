import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Sources a debugger shows that are not files (Node's own modules, a page's inline
 * scripts, classes without a jar on disk): saved read-only here so the editor can open
 * them like any other file.
 */
export const DEBUG_SOURCES_DIR = path.join(os.tmpdir(), 'stark-debug-sources');

export function saveDebugSource(key: string, name: string, content: string): string {
  const safe = (name.split(/[\\/]/).pop() || 'source').replace(/[^\w.@+-]/g, '_') || 'source';
  const dir = path.join(
    DEBUG_SOURCES_DIR,
    createHash('sha1').update(key).digest('hex').slice(0, 16),
  );
  const file = path.join(dir, safe);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.chmodSync(file, 0o644);
  } catch {
    // Not there yet.
  }
  fs.writeFileSync(file, content, { mode: 0o444 });
  fs.chmodSync(file, 0o444);
  return file;
}
