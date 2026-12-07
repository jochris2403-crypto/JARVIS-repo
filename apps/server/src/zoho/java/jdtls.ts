import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { ZohoDiagnostic } from '@jarvis/shared';
import { LspClient } from '../../copilot/lsp-client.js';
import { environmentName, listJdks, type JavaTooling } from './java-locator.js';
import { OpenDocuments } from './java-language.js';

/**
 * The Java language server (Eclipse JDT LS, the one inside VS Code's redhat.java),
 * started the way redhat.java starts it: it imports the Zoho projects (their Eclipse
 * `.project` / `.classpath`), builds them into their output folder (`.cide_bin`)
 * whenever a file changes, reports problems, and hosts the Java debugger plug-in.
 */

export type JdtLsState = 'stopped' | 'starting' | 'importing' | 'ready' | 'error';

export interface JdtLsEvents {
  log(line: string): void;
  state(state: JdtLsState, message?: string): void;
  diagnostics(file: string, items: ZohoDiagnostic[]): void;
  progress(id: string, message: string | null): void;
}

const DEFAULT_VMARGS =
  '-XX:+UseParallelGC -XX:GCTimeRatio=4 -XX:AdaptiveSizePolicyWeight=90 -Dsun.zip.disableMemoryMapping=true -Xmx2G -Xms100m -Xlog:disable';

const SEVERITY: Record<number, ZohoDiagnostic['severity']> = {
  1: 'error',
  2: 'warning',
  3: 'info',
  4: 'hint',
};

const toUri = (file: string) => pathToFileURL(file).href;
const fromUri = (uri: string) => {
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
};

/** Splits JVM arguments like a shell would (quotes group words). */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** Adds the JDKs found on this machine to `java.configuration.runtimes`, as vscode-java does. */
export function withDetectedRuntimes(java: Record<string, unknown>): Record<string, unknown> {
  const configuration = { ...((java.configuration as Record<string, unknown> | undefined) ?? {}) };
  const runtimes = Array.isArray(configuration.runtimes)
    ? [...(configuration.runtimes as { name?: string; path?: string }[])]
    : [];
  const names = new Set(runtimes.map((r) => r.name).filter(Boolean));
  for (const jdk of listJdks()) {
    const name = environmentName(jdk.major);
    if (!names.has(name)) {
      runtimes.push({ name, path: jdk.home });
      names.add(name);
    }
  }
  configuration.runtimes = runtimes;
  return { ...java, configuration };
}

export class JdtLs {
  private client: LspClient | null = null;
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private stateNow: JdtLsState = 'stopped';
  private folders: string[] = [];
  private stopping = false;
  private initialized = false;
  /** What the running server offers (from `initialize`). */
  capabilities: Record<string, unknown> = {};

  constructor(
    private readonly tooling: JavaTooling,
    /** Where the server keeps its workspace (indexes, build state) and configuration copy. */
    private readonly storage: string,
    private readonly events: JdtLsEvents,
    /** The `java` settings in effect (nested), and one value by section for `workspace/configuration`. */
    private readonly settings: () => Record<string, unknown>,
    private readonly env: NodeJS.ProcessEnv,
    /** What the editor has open: JDT LS reads these instead of the disk (live errors). */
    readonly documents: OpenDocuments = new OpenDocuments(),
  ) {}

  get state(): JdtLsState {
    return this.stateNow;
  }

  get running(): boolean {
    return this.client !== null && !this.client.exited;
  }

  private setState(state: JdtLsState, message?: string) {
    this.stateNow = state;
    this.events.state(state, message);
    if (state === 'ready') {
      for (const w of this.readyWaiters.splice(0)) w.resolve();
    } else if (state === 'error' || state === 'stopped') {
      for (const w of this.readyWaiters.splice(0))
        w.reject(new Error(message ?? 'The Java language server stopped'));
    }
  }

  /** Resolves once the projects are imported (the server is ready for commands). */
  whenReady(timeoutMs = 10 * 60_000): Promise<void> {
    if (this.stateNow === 'ready') return Promise.resolve();
    if (!this.running) return Promise.reject(new Error('The Java language server is not running'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('The Java language server is still importing the projects')),
        timeoutMs,
      );
      timer.unref?.();
      this.readyWaiters.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  /** A private copy of the shipped configuration folder: Equinox writes into it. */
  private configurationCopy(): string {
    const target = path.join(
      this.storage,
      `config-${this.tooling.version}-${path.basename(this.tooling.config)}`,
    );
    if (!fs.existsSync(path.join(target, 'config.ini'))) {
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(this.tooling.config, target, { recursive: true });
    }
    return target;
  }

  private javaSettings(): Record<string, unknown> {
    return withDetectedRuntimes(
      (this.settings().java as Record<string, unknown> | undefined) ?? {},
    );
  }

  start(folders: string[]) {
    if (this.running) return;
    this.folders = [...folders];
    this.stopping = false;
    this.initialized = false;
    fs.mkdirSync(this.storage, { recursive: true });
    const java = this.javaSettings();
    const jdtls = ((java.jdt as Record<string, unknown> | undefined)?.ls ?? {}) as Record<
      string,
      unknown
    >;
    const vmargs = typeof jdtls.vmargs === 'string' ? jdtls.vmargs : DEFAULT_VMARGS;
    const args = [
      '-Djdk.xml.maxGeneralEntitySizeLimit=0',
      '-Djdk.xml.totalEntitySizeLimit=0',
      '--add-modules=ALL-SYSTEM',
      '--add-opens',
      'java.base/java.util=ALL-UNNAMED',
      '--add-opens',
      'java.base/java.lang=ALL-UNNAMED',
      '--add-opens',
      'java.base/sun.nio.fs=ALL-UNNAMED',
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
      '-DDetectVMInstallationsJob.disabled=true',
      '-Dfile.encoding=UTF-8',
      ...splitArgs(vmargs),
      '-XX:+HeapDumpOnOutOfMemoryError',
      '-jar',
      this.tooling.launcher,
      '-configuration',
      this.configurationCopy(),
      '-data',
      path.join(this.storage, 'workspace'),
    ];
    this.setState('starting');
    this.events.log(
      `Starting the Java language server (${this.tooling.version}) for ${folders.length} project(s)`,
    );
    const client = new LspClient(this.tooling.java, args, this.env, this.storage, {
      name: 'The Java language server',
      onStderr: (text) => {
        for (const line of text.split(/\r?\n/)) if (line.trim()) this.events.log(line);
      },
    });
    this.client = client;
    client.onExit((code) => {
      if (this.client !== client) return;
      this.client = null;
      this.initialized = false;
      this.events.log(`The Java language server exited${code === null ? '' : ` (code ${code})`}`);
      this.setState(
        this.stopping ? 'stopped' : 'error',
        this.stopping ? undefined : 'The Java language server stopped unexpectedly',
      );
    });
    this.registerHandlers(client);
    void this.initialize(client, java).catch((error: unknown) => {
      this.events.log(`The Java language server failed to start: ${String(error)}`);
      this.setState('error', String(error));
    });
  }

  private registerHandlers(client: LspClient) {
    client.onNotification('language/status', (params) => {
      const { type, message } = (params ?? {}) as { type?: string; message?: string };
      if (type === 'ServiceReady') this.setState('ready');
      else if (type === 'Starting' || type === 'Started') {
        if (this.stateNow !== 'ready') this.setState('importing', message);
      } else if (type === 'Error') this.events.log(`[error] ${message ?? ''}`);
      if (message && type !== 'ProjectStatus') this.events.log(`${type ?? 'Status'}: ${message}`);
    });
    client.onNotification('language/progressReport', (params) => {
      const p = (params ?? {}) as {
        id?: string;
        task?: string;
        subTask?: string;
        status?: string;
        complete?: boolean;
      };
      const id = `jdtls:${p.id ?? 'work'}`;
      if (p.complete) this.events.progress(id, null);
      else
        this.events.progress(
          id,
          `Java: ${[p.task, p.status ?? p.subTask].filter(Boolean).join(' · ')}`,
        );
    });
    client.onNotification('$/progress', (params) => {
      const { token, value } = (params ?? {}) as {
        token?: string | number;
        value?: { kind?: string; title?: string; message?: string };
      };
      const id = `jdtls:${String(token)}`;
      if (value?.kind === 'end') this.events.progress(id, null);
      else
        this.events.progress(
          id,
          `Java: ${[value?.title, value?.message].filter(Boolean).join(' · ')}`,
        );
    });
    client.onNotification('window/logMessage', (params) => {
      const { type, message } = (params ?? {}) as { type?: number; message?: string };
      // Errors and warnings; the server's info chatter stays out of the output.
      if (message && (type ?? 4) <= 2)
        this.events.log(`${type === 1 ? '[error] ' : '[warning] '}${message}`);
    });
    client.onNotification('window/showMessage', (params) => {
      const { message } = (params ?? {}) as { message?: string };
      if (message) this.events.log(message);
    });
    client.onNotification('textDocument/publishDiagnostics', (params) => {
      const { uri, diagnostics } = (params ?? {}) as {
        uri: string;
        diagnostics?: {
          range: {
            start: { line: number; character: number };
            end: { line: number; character: number };
          };
          severity?: number;
          message: string;
          source?: string;
          code?: string | number;
        }[];
      };
      const file = fromUri(uri);
      if (!file) return;
      this.events.diagnostics(
        file,
        (diagnostics ?? []).map((d) => ({
          line: d.range.start.line,
          column: d.range.start.character,
          endLine: d.range.end.line,
          endColumn: d.range.end.character,
          message: d.message,
          severity: SEVERITY[d.severity ?? 1] ?? 'error',
          source: d.source ?? 'Java',
          ...(d.code !== undefined ? { code: String(d.code) } : {}),
        })),
      );
    });
    // Server-to-client requests JDT LS waits for.
    client.onRequest('workspace/configuration', (params) => {
      const { items } = (params ?? {}) as { items?: { section?: string }[] };
      const java = { java: this.javaSettings() };
      return (items ?? []).map((item) => {
        if (!item.section) return java;
        let node: unknown = java;
        for (const part of item.section.split('.')) {
          node =
            node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
        }
        return node ?? null;
      });
    });
    client.onRequest('client/registerCapability', () => null);
    client.onRequest('client/unregisterCapability', () => null);
    client.onRequest('window/workDoneProgress/create', () => null);
    client.onRequest('window/showMessageRequest', () => null);
    client.onRequest('workspace/applyEdit', () => ({ applied: false }));
    client.onRequest('workspace/workspaceFolders', () =>
      this.folders.map((f) => ({ uri: toUri(f), name: path.basename(f) })),
    );
  }

  private async initialize(client: LspClient, java: Record<string, unknown>) {
    const folders = this.folders.map((f) => ({ uri: toUri(f), name: path.basename(f) }));
    const result = await client.request<{ capabilities?: Record<string, unknown> }>('initialize', {
      processId: process.pid,
      clientInfo: { name: 'F.R.I.D.A.Y.' },
      rootUri: folders[0]?.uri ?? null,
      workspaceFolders: folders,
      capabilities: {
        workspace: {
          applyEdit: true,
          workspaceFolders: true,
          configuration: true,
          didChangeConfiguration: { dynamicRegistration: true },
          didChangeWatchedFiles: { dynamicRegistration: true },
          executeCommand: { dynamicRegistration: true },
          workspaceEdit: {
            documentChanges: true,
            // A class renamed renames its file too (JDT LS wants all three kinds declared).
            resourceOperations: ['create', 'rename', 'delete'],
            failureHandling: 'abort',
          },
        },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: true },
          publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
          definition: { linkSupport: true },
          declaration: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          references: {},
          documentHighlight: {},
          hover: { contentFormat: ['markdown', 'plaintext'] },
          signatureHelp: {
            signatureInformation: { documentationFormat: ['markdown', 'plaintext'] },
          },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          callHierarchy: {},
          typeHierarchy: {},
          codeAction: {
            codeActionLiteralSupport: {
              codeActionKind: {
                valueSet: ['', 'quickfix', 'refactor', 'source', 'source.organizeImports'],
              },
            },
            resolveSupport: { properties: ['edit'] },
            dataSupport: true,
          },
          rename: { prepareSupport: true },
          formatting: {},
        },
        window: { workDoneProgress: true },
      },
      initializationOptions: {
        bundles: this.tooling.debugPlugin ? [this.tooling.debugPlugin] : [],
        workspaceFolders: folders.map((f) => f.uri),
        settings: { java },
        extendedClientCapabilities: {
          progressReportProvider: true,
          classFileContentsSupport: true,
          clientHoverProvider: false,
          clientDocumentSymbolProvider: false,
          actionableRuntimeNotificationSupport: false,
          executeClientCommandSupport: false,
        },
      },
    });
    this.capabilities = result?.capabilities ?? {};
    const offered = [
      'definitionProvider',
      'implementationProvider',
      'referencesProvider',
      'hoverProvider',
      'callHierarchyProvider',
      'typeHierarchyProvider',
      'codeActionProvider',
      'renameProvider',
    ].filter((k) => this.capabilities[k]);
    this.events.log(`Java language features: ${offered.join(', ') || 'none'}`);
    client.notify('initialized', {});
    client.notify('workspace/didChangeConfiguration', { settings: { java } });
    this.initialized = true;
    // Files the editor opened before (or while) the server started.
    for (const doc of this.documents.all()) {
      client.notify('textDocument/didOpen', {
        textDocument: { uri: doc.uri, languageId: 'java', version: doc.version, text: doc.text },
      });
    }
  }

  // ── Documents open in the editor ─────────────────────────────────────────

  private get live(): LspClient | null {
    return this.initialized && this.client && !this.client.exited ? this.client : null;
  }

  didOpen(file: string, text: string) {
    const { uri, version, reopened } = this.documents.open(file, text);
    const client = this.live;
    if (!client) return;
    if (reopened) {
      client.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    } else {
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'java', version, text },
      });
    }
  }

  didChange(file: string, text: string) {
    const changed = this.documents.change(file, text);
    if (!changed) return;
    this.live?.notify('textDocument/didChange', {
      textDocument: changed,
      contentChanges: [{ text }],
    });
  }

  didSave(file: string) {
    if (!this.documents.has(file)) return;
    this.live?.notify('textDocument/didSave', { textDocument: { uri: toUri(file) } });
  }

  didClose(file: string) {
    const uri = this.documents.close(file);
    if (uri) this.live?.notify('textDocument/didClose', { textDocument: { uri } });
  }

  /**
   * A language request from the editor (definition, references, hierarchy…). Answers
   * only once the projects are imported: a click must not wait minutes.
   */
  async languageRequest(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    const client = this.live;
    if (!client) throw new Error('The Java language server is not running');
    if (this.stateNow !== 'ready') {
      throw new Error('Java is still importing the projects; try again in a moment');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await client.request(method, params, controller.signal);
    } catch (error) {
      if (controller.signal.aborted)
        throw new Error('The Java language server did not answer in time', { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `workspace/executeCommand` (after the import), e.g. `vscode.java.resolveClasspath`. */
  async executeCommand(command: string, args: unknown[] = []): Promise<unknown> {
    await this.whenReady();
    if (!this.client) throw new Error('The Java language server is not running');
    return this.client.request('workspace/executeCommand', { command, arguments: args });
  }

  async request(method: string, params: unknown): Promise<unknown> {
    await this.whenReady();
    if (!this.client) throw new Error('The Java language server is not running');
    return this.client.request(method, params);
  }

  notify(method: string, params: unknown) {
    this.client?.notify(method, params);
  }

  setFolders(folders: string[]) {
    const added = folders.filter((f) => !this.folders.includes(f));
    const removed = this.folders.filter((f) => !folders.includes(f));
    this.folders = [...folders];
    if (!this.client || (!added.length && !removed.length)) return;
    this.client.notify('workspace/didChangeWorkspaceFolders', {
      event: {
        added: added.map((f) => ({ uri: toUri(f), name: path.basename(f) })),
        removed: removed.map((f) => ({ uri: toUri(f), name: path.basename(f) })),
      },
    });
  }

  settingsChanged() {
    this.client?.notify('workspace/didChangeConfiguration', {
      settings: { java: this.javaSettings() },
    });
  }

  /** Files changed on disk: 1 created, 2 changed, 3 deleted. */
  filesChanged(changes: { file: string; type: 1 | 2 | 3 }[]) {
    if (!changes.length) return;
    this.client?.notify('workspace/didChangeWatchedFiles', {
      changes: changes.map((c) => ({ uri: toUri(c.file), type: c.type })),
    });
  }

  /** Asks the server to shut down, then stops exactly its process. */
  async stop(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.stopping = true;
    try {
      await Promise.race([
        client.request('shutdown', null),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    } catch {
      // Already gone.
    }
    client.stop();
    this.client = null;
    this.setState('stopped');
  }
}
