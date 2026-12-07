import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The value types the Zoho Services extension uses (Uri, Disposable, Position, …), shaped
 * like VS Code's so the extension's code works with them unchanged.
 */

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query: string,
    readonly fragment: string,
  ) {}

  static file(fsPath: string): Uri {
    const resolved = path.resolve(fsPath);
    return new Uri('file', '', resolved.split(path.sep).join('/'), '', '');
  }

  static parse(value: string): Uri {
    if (/^file:/i.test(value)) {
      try {
        return Uri.file(fileURLToPath(value));
      } catch {
        // Fall through to the generic parse.
      }
    }
    const match = /^([a-zA-Z][\w+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(
      value,
    );
    if (!match) return Uri.file(value);
    return new Uri(
      (match[1] ?? 'file').toLowerCase(),
      match[2] ?? '',
      decodeURIComponent(match[3] ?? ''),
      match[4] ?? '',
      match[5] ?? '',
    );
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    return Uri.file(path.join(base.fsPath, ...segments));
  }

  get fsPath(): string {
    if (this.scheme !== 'file') return this.path;
    return this.path.split('/').join(path.sep);
  }

  with(change: Partial<Pick<Uri, 'scheme' | 'authority' | 'path' | 'query' | 'fragment'>>): Uri {
    return new Uri(
      change.scheme ?? this.scheme,
      change.authority ?? this.authority,
      change.path ?? this.path,
      change.query ?? this.query,
      change.fragment ?? this.fragment,
    );
  }

  toString(): string {
    if (this.scheme === 'file') return pathToFileURL(this.fsPath).href;
    const authority = this.authority ? `//${this.authority}` : '';
    const query = this.query ? `?${this.query}` : '';
    const fragment = this.fragment ? `#${this.fragment}` : '';
    return `${this.scheme}:${authority}${encodeURI(this.path)}${query}${fragment}`;
  }

  toJSON() {
    return { scheme: this.scheme, path: this.path, fsPath: this.fsPath, external: this.toString() };
  }
}

export class Disposable {
  private done = false;
  constructor(private readonly onDispose: () => unknown) {}

  static from(...items: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => {
      for (const item of items) item.dispose();
    });
  }

  dispose(): void {
    if (this.done) return;
    this.done = true;
    this.onDispose();
  }
}

export type Event<T> = (listener: (value: T) => unknown) => Disposable;

export class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => unknown>();

  readonly event: Event<T> = (listener) => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      try {
        const result = listener(value);
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
          (result as Promise<unknown>).catch((error: unknown) =>
            console.error('Zoho Services listener failed:', error),
          );
        }
      } catch (error) {
        console.error('Zoho Services listener failed:', error);
      }
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(
    start: Position | number,
    end: Position | number,
    endLine?: number,
    endCharacter?: number,
  ) {
    if (typeof start === 'number' && typeof end === 'number') {
      this.start = new Position(start, end);
      this.end = new Position(endLine ?? start, endCharacter ?? end);
    } else {
      this.start = start as Position;
      this.end = end as Position;
    }
  }
}

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export class Diagnostic {
  source?: string;
  code?: string | number;

  constructor(
    readonly range: Range,
    readonly message: string,
    readonly severity: DiagnosticSeverity = DiagnosticSeverity.Error,
  ) {}
}

export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

export class RelativePattern {
  constructor(
    readonly base: Uri | string,
    readonly pattern: string,
  ) {}
}

/** A text file the extension opened: a snapshot of its contents, read from disk. */
export class TextDocument {
  private lines: string[];
  private text: string;
  readonly languageId: string;

  constructor(
    readonly uri: Uri,
    text: string,
    languageId?: string,
  ) {
    this.text = text;
    this.lines = text.split(/\r?\n/);
    this.languageId = languageId ?? languageOf(uri.fsPath);
  }

  /** Replaces the contents (the file was saved again). */
  update(text: string) {
    this.text = text;
    this.lines = text.split(/\r?\n/);
  }

  get fileName(): string {
    return this.uri.fsPath;
  }

  get lineCount(): number {
    return this.lines.length;
  }

  get isDirty(): boolean {
    return false;
  }

  get isUntitled(): boolean {
    return false;
  }

  getText(range?: Range): string {
    if (!range) return this.text;
    const lines = this.lines.slice(range.start.line, range.end.line + 1);
    if (lines.length === 0) return '';
    if (lines.length === 1)
      return (lines[0] ?? '').slice(range.start.character, range.end.character);
    lines[lines.length - 1] = (lines[lines.length - 1] ?? '').slice(0, range.end.character);
    lines[0] = (lines[0] ?? '').slice(range.start.character);
    return lines.join('\n');
  }

  lineAt(lineOrPosition: number | Position) {
    const line = typeof lineOrPosition === 'number' ? lineOrPosition : lineOrPosition.line;
    const text = this.lines[Math.max(0, Math.min(line, this.lines.length - 1))] ?? '';
    const firstNonWhitespace = text.search(/\S/);
    return {
      lineNumber: line,
      text,
      range: new Range(line, 0, line, text.length),
      rangeIncludingLineBreak: new Range(line, 0, line + 1, 0),
      firstNonWhitespaceCharacterIndex: firstNonWhitespace < 0 ? text.length : firstNonWhitespace,
      isEmptyOrWhitespace: firstNonWhitespace < 0,
    };
  }
}

const LANGUAGES: Record<string, string> = {
  '.java': 'java',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.jsx': 'javascriptreact',
  '.json': 'json',
  '.xml': 'xml',
  '.jsp': 'jsp',
  '.jspf': 'jsp',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.properties': 'properties',
  '.sql': 'sql',
  '.md': 'markdown',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.sh': 'shellscript',
  '.py': 'python',
};

export function languageOf(file: string): string {
  return LANGUAGES[path.extname(file).toLowerCase()] ?? 'plaintext';
}
