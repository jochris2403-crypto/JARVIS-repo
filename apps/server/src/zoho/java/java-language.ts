import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * F.R.I.D.A.Y.'s Java language features (Open Declaration, Open Implementation,
 * References, Call and Type Hierarchy, Javadoc hover, Quick Fix…), asked of JDT LS.
 * The browser names files by absolute path; the server speaks URIs. These helpers
 * translate both ways and keep the methods to a known, read-only-or-edit-returning set.
 */

export const JAVA_LANGUAGE_METHODS = [
  'textDocument/definition',
  'textDocument/declaration',
  'textDocument/typeDefinition',
  'textDocument/implementation',
  'textDocument/references',
  'textDocument/hover',
  'textDocument/documentSymbol',
  'textDocument/documentHighlight',
  'textDocument/signatureHelp',
  'textDocument/prepareCallHierarchy',
  'callHierarchy/incomingCalls',
  'callHierarchy/outgoingCalls',
  'textDocument/prepareTypeHierarchy',
  'typeHierarchy/supertypes',
  'typeHierarchy/subtypes',
  'textDocument/codeAction',
  'textDocument/prepareRename',
  'textDocument/rename',
  'textDocument/formatting',
  'codeAction/resolve',
  'workspace/symbol',
  'java/classFileContents',
  /** STARK's own: a library class (jdt:// URI) saved as a read-only file to open. */
  'stark/openClassFile',
] as const;
export type JavaLanguageMethod = (typeof JAVA_LANGUAGE_METHODS)[number];

export const toUri = (file: string) => pathToFileURL(file).href;
export const fromUri = (uri: string): string | null => {
  if (!uri.startsWith('file:')) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
};

type Json = unknown;

/**
 * The browser's params into LSP: every `{ path }` that stands for a document
 * (`textDocument`, an item's location) gains its `uri`. Items JDT LS returned earlier
 * (call hierarchy items) already carry their `uri` and pass through unchanged.
 */
export function toLspParams(value: Json): Json {
  if (Array.isArray(value)) return value.map(toLspParams);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, Json> = {};
  for (const [key, v] of Object.entries(value as Record<string, Json>)) out[key] = toLspParams(v);
  if (typeof out.path === 'string' && out.uri === undefined && 'path' in (value as object)) {
    const { path, ...rest } = out;
    return { ...rest, uri: toUri(path as string) };
  }
  return out;
}

/** LSP results for the browser: each `file:` URI also as `path` (jdt:// stays a URI). */
export function fromLspResult(value: Json): Json {
  if (Array.isArray(value)) return value.map(fromLspResult);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, Json> = {};
  for (const [key, v] of Object.entries(value as Record<string, Json>)) out[key] = fromLspResult(v);
  // `uri` → `path`, `targetUri` → `targetPath`, a RenameFile's `oldUri` / `newUri` too.
  for (const key of ['uri', 'targetUri', 'oldUri', 'newUri'] as const) {
    const uri = out[key];
    if (typeof uri === 'string') {
      const file = fromUri(uri);
      if (file) out[`${key.slice(0, -3)}${key === 'uri' ? 'path' : 'Path'}`] = file;
    }
  }
  // A WorkspaceEdit's `changes` is keyed by URI: give the browser paths.
  if (out.changes && typeof out.changes === 'object' && !Array.isArray(out.changes)) {
    const byPath: Record<string, Json> = {};
    for (const [uri, edits] of Object.entries(out.changes as Record<string, Json>)) {
      byPath[fromUri(uri) ?? uri] = edits;
    }
    out.changes = byPath;
  }
  return out;
}

/** The documents the editor has open, replayed to a (re)started server. */
export class OpenDocuments {
  private readonly docs = new Map<string, { text: string; version: number }>();

  open(file: string, text: string): { uri: string; version: number; reopened: boolean } {
    const uri = toUri(file);
    const known = this.docs.get(uri);
    const version = (known?.version ?? 0) + 1;
    this.docs.set(uri, { text, version });
    return { uri, version, reopened: !!known };
  }

  change(file: string, text: string): { uri: string; version: number } | null {
    const uri = toUri(file);
    const known = this.docs.get(uri);
    if (!known) return null;
    if (known.text === text) return null;
    known.text = text;
    known.version += 1;
    return { uri, version: known.version };
  }

  close(file: string): string | null {
    const uri = toUri(file);
    return this.docs.delete(uri) ? uri : null;
  }

  has(file: string): boolean {
    return this.docs.has(toUri(file));
  }

  all(): { uri: string; text: string; version: number }[] {
    return [...this.docs].map(([uri, d]) => ({ uri, ...d }));
  }
}

/** Where library classes' sources are saved for the editor (outside STARK's data folder). */
export const CLASS_SOURCES_DIR = path.join(os.tmpdir(), 'stark-java-sources');

/**
 * `jdt://contents/rt.jar/java.lang/String.class?=…` → `<dir>/<hash>/java/lang/String.java`.
 * The hash keeps two jars' classes of the same name apart.
 */
export function classSourcePath(uri: string, dir = CLASS_SOURCES_DIR): string {
  const hash = createHash('sha1').update(uri).digest('hex').slice(0, 12);
  const bare = decodeURIComponent(uri.split('?')[0] ?? uri);
  const parts = bare.replace(/^jdt:\/\/contents\//, '').split('/');
  const cls = (parts.pop() ?? 'Class.class').replace(/\.class$/, '');
  const pkg = (parts.pop() ?? '').split('.').filter((p) => /^[\w$]+$/.test(p));
  const name = /^[\w$]+$/.test(cls) ? cls : 'Class';
  return path.join(dir, hash, ...pkg, `${name}.java`);
}

/** Saves a class's source (read-only) and returns its path. */
export function saveClassSource(uri: string, source: string, dir = CLASS_SOURCES_DIR): string {
  const file = classSourcePath(uri, dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.chmodSync(file, 0o644);
  } catch {
    // Not there yet.
  }
  fs.writeFileSync(file, source || '// No source is available for this class.\n');
  fs.chmodSync(file, 0o444);
  return file;
}
