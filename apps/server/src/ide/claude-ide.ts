import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type {
  GitDiffFile,
  IdeClientMessage,
  IdeCommand,
  IdeEditor,
  IdeSelection,
  IdeServerMessage,
  IdeTarget,
} from '@jarvis/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseDiff } from '../git/parse.js';
import { runGit } from '../git/runner.js';
import type { Logger } from '../lib/logger.js';
import type { GitService } from '../services/git.service.js';
import { languageOf } from '../lib/language-id.js';

/**
 * Claude Code's IDE link, the protocol its VS Code extension speaks: a WebSocket
 * MCP server on 127.0.0.1, announced by a lock file in `~/.claude/ide/`. Claude
 * sessions started in F.R.I.D.A.Y.'s terminal find it through CLAUDE_CODE_SSE_PORT;
 * they see the open file and selection, open files, and propose edits as diffs that
 * the user accepts or rejects in the browser. The browser side is a second socket.
 */

const AUTH_HEADER = 'x-claude-code-ide-authorization';
const IDE_NAME = 'STARK F.R.I.D.A.Y.';
const CALL_TIMEOUT_MS = 15_000;

interface JsonRpcMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

type ToolContent = { content: { type: 'text'; text: string }[] };

class ToolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: string,
  ) {
    super(message);
  }
}

const text = (...values: string[]): ToolContent => ({
  content: values.map((t) => ({ type: 'text' as const, text: t })),
});
const json = (value: unknown) => text(JSON.stringify(value));

const schema = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
  $schema: 'http://json-schema.org/draft-07/schema#',
});
const str = (description: string) => ({ type: 'string', description });

const TOOLS = [
  {
    name: 'openFile',
    description: 'Open a file in the editor and optionally select a range of text',
    inputSchema: schema(
      {
        filePath: str('Path to the file to open'),
        preview: { type: 'boolean', default: false },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
        startText: str('Text pattern to find the start of the selection'),
        endText: str('Text pattern to find the end of the selection'),
        selectToEndOfLine: { type: 'boolean', default: false },
        makeFrontmost: { type: 'boolean', default: true },
      },
      ['filePath'],
    ),
  },
  {
    name: 'openDiff',
    description: 'Open a diff view comparing the old file content with new content',
    inputSchema: schema(
      {
        old_file_path: str('Path to the file being changed'),
        new_file_path: str('Path of the file after the change'),
        new_file_contents: str('The proposed contents'),
        tab_name: str('Name of the diff tab'),
      },
      ['old_file_path', 'new_file_path', 'new_file_contents', 'tab_name'],
    ),
  },
  {
    name: 'getCurrentSelection',
    description: 'Get the current text selection in the editor',
    inputSchema: schema(),
  },
  {
    name: 'getLatestSelection',
    description: 'Get the most recent text selection (even if not in the active editor)',
    inputSchema: schema(),
  },
  {
    name: 'getOpenEditors',
    description: 'Get the list of currently open editors',
    inputSchema: schema(),
  },
  {
    name: 'getWorkspaceFolders',
    description: 'Get the workspace folders open in the IDE',
    inputSchema: schema(),
  },
  {
    name: 'getDiagnostics',
    description: 'Get language diagnostics from the editor',
    inputSchema: schema({ uri: str('File URI; all files when omitted') }),
  },
  {
    name: 'checkDocumentDirty',
    description: 'Check whether a document has unsaved changes',
    inputSchema: schema({ filePath: str('Path to the file') }, ['filePath']),
  },
  {
    name: 'saveDocument',
    description: 'Save a document with unsaved changes',
    inputSchema: schema({ filePath: str('Path to the file') }, ['filePath']),
  },
  {
    name: 'closeAllDiffTabs',
    description: 'Close all diff tabs in the editor',
    inputSchema: schema(),
  },
];

/** What the browser last reported, with absolute paths. */
interface EditorState {
  target: IdeTarget | null;
  root: string | null;
  editors: IdeEditor[];
  selection: (IdeSelection & { filePath: string }) | null;
}

interface PendingDiff {
  id: number;
  client: WebSocket;
  rpcId: number | string;
  tabName: string;
  contents: string;
  decided: boolean;
}

interface Browser {
  send: (message: IdeServerMessage) => void;
  state: EditorState;
}

export interface ClaudeIdeOptions {
  git: GitService;
  logger: Logger;
  /** Where `ide/<port>.lock` goes; `$CLAUDE_CONFIG_DIR` or `~/.claude` by default. */
  configDir?: string;
}

export class ClaudeIdeBridge {
  private server: http.Server | null = null;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  private readonly token = randomBytes(16).toString('hex');
  private readonly clients = new Set<WebSocket>();
  private readonly browsers = new Set<Browser>();
  private active: Browser | null = null;
  private latestSelection: EditorState['selection'] = null;
  private readonly diffs = new Map<number, PendingDiff>();
  private readonly calls = new Map<number, (error: string | null) => void>();
  private readonly roots = new Map<string, string>();
  private nextId = 1;
  private lockPath: string | null = null;
  private lockFolders = '';
  private portValue: number | null = null;
  private readonly configDir: string;

  constructor(private readonly options: ClaudeIdeOptions) {
    this.configDir =
      options.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  }

  get port(): number | null {
    return this.portValue;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * How a terminal starts Claude Code: `claude` when it is on the shell's PATH, else
   * the full path of a known install location. Null when none is found.
   */
  claudeCommand(): string | null {
    const home = os.homedir();
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
      if (dir && !/node_modules[\\/]\.bin$/.test(dir) && isExecutable(path.join(dir, exe))) {
        return 'claude';
      }
    }
    for (const candidate of [
      path.join(home, '.local', 'bin', exe),
      path.join(home, '.claude', 'local', exe),
      path.join(home, '.npm-global', 'bin', exe),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ]) {
      if (isExecutable(candidate)) return candidate;
    }
    return null;
  }

  /** Environment that lets `claude` in a terminal find this bridge. */
  terminalEnv(): Record<string, string> {
    if (this.portValue === null) return {};
    return {
      CLAUDE_CODE_SSE_PORT: String(this.portValue),
      ENABLE_IDE_INTEGRATION: 'true',
      FORCE_CODE_TERMINAL: 'true',
    };
  }

  /** Listens on a random loopback port and writes the lock file. */
  async start(): Promise<void> {
    const server = http.createServer((_req, res) => {
      res.writeHead(404).end();
    });
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = 10_000 + Math.floor(Math.random() * 55_000);
      const ok = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (ok) {
        this.server = server;
        this.portValue = port;
        this.removeStaleLocks();
        this.writeLock();
        return;
      }
    }
    throw new Error('No free port for the Claude Code bridge');
  }

  stop(): void {
    for (const diff of this.diffs.values())
      this.answerError(diff.client, diff.rpcId, -32000, 'IDE closed');
    this.diffs.clear();
    for (const client of this.clients) client.close(1001, 'IDE closed');
    this.server?.close();
    this.server = null;
    this.removeLock();
  }

  // ── Lock file ─────────────────────────────────────────────────────────────

  private folders(): string[] {
    const set = new Set<string>();
    for (const repo of this.options.git.listRepos()) if (repo.available) set.add(repo.path);
    for (const root of this.roots.values()) set.add(root);
    return [...set];
  }

  private writeLock() {
    if (this.portValue === null) return;
    const folders = this.folders();
    const serialized = JSON.stringify(folders);
    if (this.lockPath && serialized === this.lockFolders) return;
    try {
      const dir = path.join(this.configDir, 'ide');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${this.portValue}.lock`);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          pid: process.pid,
          workspaceFolders: folders,
          ideName: IDE_NAME,
          transport: 'ws',
          runningInWindows: process.platform === 'win32',
          authToken: this.token,
        }),
        { mode: 0o600 },
      );
      fs.renameSync(tmp, file);
      this.lockPath = file;
      this.lockFolders = serialized;
    } catch (error) {
      this.options.logger.warn('Could not write the Claude Code lock file', { error });
    }
  }

  /** Lock files of earlier STARK servers that were killed before they could clean up. */
  private removeStaleLocks() {
    const dir = path.join(this.configDir, 'ide');
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.lock'));
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const lock = JSON.parse(fs.readFileSync(file, 'utf8')) as {
          pid?: number;
          ideName?: string;
        };
        if (lock.ideName !== IDE_NAME || typeof lock.pid !== 'number' || alive(lock.pid)) continue;
        fs.unlinkSync(file);
      } catch {
        // Unreadable or another IDE's: leave it.
      }
    }
  }

  private removeLock() {
    if (!this.lockPath) return;
    try {
      fs.unlinkSync(this.lockPath);
    } catch {
      // Already gone.
    }
    this.lockPath = null;
  }

  // ── Claude side ───────────────────────────────────────────────────────────

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const given = req.headers[AUTH_HEADER];
    const value = Array.isArray(given) ? given[0] : given;
    const expected = Buffer.from(this.token);
    const ok =
      typeof value === 'string' &&
      value.length >= 10 &&
      value.length <= 500 &&
      Buffer.byteLength(value) === expected.length &&
      timingSafeEqual(Buffer.from(value), expected);
    if (!ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.serveClaude(ws));
  }

  private serveClaude(ws: WebSocket) {
    this.clients.add(ws);
    this.broadcastClients();
    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);
    ws.on('message', (raw) => {
      let message: JsonRpcMessage;
      try {
        message = JSON.parse(String(raw)) as JsonRpcMessage;
      } catch {
        return;
      }
      void this.handleRpc(ws, message);
    });
    ws.on('close', () => {
      clearInterval(ping);
      this.clients.delete(ws);
      // Pending reviews of this session go away with it; accepted ones stay.
      for (const diff of [...this.diffs.values()]) {
        if (diff.client === ws && !diff.decided) this.closeDiff(diff.id);
      }
      this.broadcastClients();
    });
    ws.on('error', (error) => this.options.logger.debug('Claude socket error', { error }));
  }

  private send(ws: WebSocket, message: object) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  }

  private answerError(
    ws: WebSocket,
    id: number | string,
    code: number,
    message: string,
    data?: string,
  ) {
    this.send(ws, { id, error: { code, message, ...(data ? { data } : {}) } });
  }

  private async handleRpc(ws: WebSocket, message: JsonRpcMessage) {
    const { id, method } = message;
    if (id === undefined || id === null) return; // notifications: initialized, ide_connected
    try {
      let result: unknown;
      switch (method) {
        case 'initialize':
          result = {
            protocolVersion: '2024-11-05',
            capabilities: {
              logging: {},
              prompts: { listChanged: true },
              tools: { listChanged: true },
            },
            serverInfo: { name: 'stark-friday', version: '1.0.0' },
          };
          break;
        case 'prompts/list':
          result = { prompts: [] };
          break;
        case 'tools/list':
          result = { tools: TOOLS };
          break;
        case 'tools/call': {
          const name = String(message.params?.name ?? '');
          const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
          if (name === 'openDiff') {
            await this.openDiff(ws, id, args);
            return; // answered when the user decides
          }
          result = await this.callTool(name, args);
          break;
        }
        default:
          throw new ToolError(-32601, 'Method not found');
      }
      this.send(ws, { id, result });
    } catch (error) {
      if (error instanceof ToolError)
        this.answerError(ws, id, error.code, error.message, error.data);
      else this.answerError(ws, id, -32000, error instanceof Error ? error.message : String(error));
    }
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<ToolContent> {
    const state = this.active?.state;
    switch (name) {
      case 'openFile': {
        const filePath = requireString(args, 'filePath');
        const located = await this.locate(filePath);
        if (!fs.existsSync(located.absolute)) {
          throw new ToolError(-32000, 'File operation error', `File not found: ${filePath}`);
        }
        const startLine = optionalNumber(args.startLine);
        const endLine = optionalNumber(args.endLine);
        const command: IdeCommand = {
          kind: 'open',
          target: located.target,
          path: located.path,
          ...(startLine ? { line: startLine } : {}),
          ...(endLine ? { endLine } : {}),
          ...(typeof args.startText === 'string' && args.startText
            ? { startText: args.startText }
            : {}),
          ...(typeof args.endText === 'string' && args.endText ? { endText: args.endText } : {}),
          preview: args.preview === true,
          focus: args.makeFrontmost !== false,
        };
        await this.call(command);
        if (args.makeFrontmost === false) {
          const content = fs.readFileSync(located.absolute, 'utf8');
          return json({
            success: true,
            filePath: located.absolute,
            languageId: languageOf(located.path),
            lineCount: content.split('\n').length,
          });
        }
        if (startLine && endLine)
          return text(`Opened file and selected lines ${startLine} to ${endLine}`);
        if (startLine) return text(`Opened file and positioned at line ${startLine}`);
        return text(`Opened file: ${located.absolute}`);
      }
      case 'getCurrentSelection': {
        const selection = state?.selection;
        if (!selection) return json({ success: false, message: 'No active editor found' });
        return json({ success: true, ...selectionPayload(selection) });
      }
      case 'getLatestSelection': {
        const selection = this.latestSelection;
        if (!selection) return json({ success: false, message: 'No selection available' });
        return json(selectionPayload(selection));
      }
      case 'getOpenEditors': {
        if (!state?.root) return json({ tabs: [] });
        const root = state.root;
        return json({
          tabs: state.editors.map((e) => {
            const fileName = path.join(root, e.path);
            return {
              uri: fileUrl(fileName),
              isActive: e.active,
              isPinned: false,
              isPreview: e.preview,
              isDirty: e.dirty,
              label: path.basename(e.path),
              groupIndex: 0,
              viewColumn: 1,
              isGroupActive: true,
              fileName,
              languageId: e.languageId || languageOf(e.path),
              lineCount: e.lineCount,
              isUntitled: false,
            };
          }),
        });
      }
      case 'getWorkspaceFolders': {
        const folders = this.folders();
        const rootPath = state?.root ?? folders[0] ?? null;
        return json({
          success: true,
          folders: folders.map((p) => ({ name: path.basename(p), uri: fileUrl(p), path: p })),
          rootPath,
        });
      }
      case 'getDiagnostics':
        // F.R.I.D.A.Y. has no language servers, so there is nothing to report.
        return json([]);
      case 'checkDocumentDirty': {
        const filePath = requireString(args, 'filePath');
        const editor = this.editorFor(filePath);
        if (!editor) return json({ success: false, message: `Document not open: ${filePath}` });
        return json({ success: true, filePath, isDirty: editor.dirty, isUntitled: false });
      }
      case 'saveDocument': {
        const filePath = requireString(args, 'filePath');
        const editor = this.editorFor(filePath);
        if (!editor || !state?.target) {
          return json({ success: false, message: `Document not open: ${filePath}` });
        }
        try {
          await this.call({ kind: 'save', target: state.target, path: editor.path });
        } catch (error) {
          return json({
            success: false,
            message: `Failed to save file: ${error instanceof Error ? error.message : String(error)}`,
            filePath,
          });
        }
        return json({
          success: true,
          filePath,
          saved: true,
          message: 'Document saved successfully',
        });
      }
      case 'close_tab': {
        const tabName = String(args.tab_name ?? '');
        for (const diff of [...this.diffs.values()])
          if (diff.tabName === tabName) this.closeDiff(diff.id);
        return text('TAB_CLOSED');
      }
      case 'closeAllDiffTabs': {
        const count = this.diffs.size;
        for (const id of [...this.diffs.keys()]) this.closeDiff(id);
        return text(`CLOSED_${count}_DIFF_TABS`);
      }
      default:
        throw new ToolError(-32601, `Tool not found: ${name}`);
    }
  }

  private async openDiff(ws: WebSocket, rpcId: number | string, args: Record<string, unknown>) {
    const oldPath = requireString(args, 'old_file_path');
    const newPath = requireString(args, 'new_file_path');
    const contents = typeof args.new_file_contents === 'string' ? args.new_file_contents : '';
    const tabName = requireString(args, 'tab_name');
    for (const p of [oldPath, newPath, tabName]) {
      if (/[\r\n\0]/.test(p)) throw new ToolError(-32602, 'Invalid params');
    }
    const browser = this.active;
    if (!browser) {
      throw new ToolError(-32000, 'Open F.R.I.D.A.Y. in a browser to review changes');
    }
    // A diff with the same tab name is replaced.
    for (const diff of [...this.diffs.values()]) {
      if (diff.tabName === tabName) {
        if (diff.decided) throw new ToolError(-32000, 'That change was already accepted');
        this.answerError(diff.client, diff.rpcId, -32000, 'Replaced by a newer diff');
        this.closeDiff(diff.id);
      }
    }
    const located = await this.locate(newPath);
    const isNew = !fs.existsSync(located.absolute);
    const file = await diffOf(
      isNew ? '' : fs.readFileSync(located.absolute, 'utf8'),
      contents,
      located.path,
    );
    const id = this.nextId++;
    this.diffs.set(id, { id, client: ws, rpcId, tabName, contents, decided: false });
    browser.send({
      t: 'diff',
      id,
      title: tabName,
      target: located.target,
      path: located.path,
      isNew,
      file,
      contents,
    });
  }

  private decide(id: number, accept: boolean) {
    const diff = this.diffs.get(id);
    if (!diff || diff.decided) return;
    if (accept) {
      // Claude writes the file itself after FILE_SAVED, then closes the tab.
      diff.decided = true;
      this.send(diff.client, { id: diff.rpcId, result: text('FILE_SAVED', diff.contents) });
    } else {
      this.send(diff.client, { id: diff.rpcId, result: text('DIFF_REJECTED', diff.tabName) });
      this.closeDiff(id);
    }
  }

  private closeDiff(id: number) {
    if (!this.diffs.delete(id)) return;
    for (const browser of this.browsers) browser.send({ t: 'diffClosed', id });
  }

  // ── Browser side ──────────────────────────────────────────────────────────

  /** Connects one F.R.I.D.A.Y. tab; returns the handlers for its socket. */
  attachBrowser(send: (message: IdeServerMessage) => void) {
    const browser: Browser = {
      send,
      state: { target: null, root: null, editors: [], selection: null },
    };
    this.browsers.add(browser);
    this.active ??= browser;
    send({ t: 'clients', count: this.clients.size, port: this.portValue });
    return {
      receive: (message: IdeClientMessage) => void this.receive(browser, message),
      detach: () => {
        this.browsers.delete(browser);
        if (this.active === browser) this.active = [...this.browsers].at(-1) ?? null;
      },
    };
  }

  private async receive(browser: Browser, message: IdeClientMessage) {
    switch (message.t) {
      case 'state': {
        this.active = browser;
        const root = message.target ? await this.rootOf(message.target) : null;
        const selection =
          message.selection && root
            ? { ...message.selection, filePath: path.join(root, message.selection.path) }
            : null;
        const previous = browser.state.selection;
        browser.state = { target: message.target, root, editors: message.editors, selection };
        if (selection) {
          this.latestSelection = selection;
          if (!sameSelection(previous, selection)) {
            for (const client of this.clients) {
              this.send(client, {
                method: 'selection_changed',
                params: selectionPayload(selection),
              });
            }
          }
        }
        this.writeLock();
        return;
      }
      case 'reply': {
        const resolve = this.calls.get(message.id);
        this.calls.delete(message.id);
        resolve?.(message.ok ? null : (message.message ?? 'Failed'));
        return;
      }
      case 'decide':
        this.decide(message.id, message.accept);
        return;
      case 'mention': {
        const root = browser.state.root;
        if (!root) return;
        const params = {
          filePath: path.join(root, message.path),
          ...(message.lineStart !== undefined ? { lineStart: message.lineStart } : {}),
          ...(message.lineEnd !== undefined ? { lineEnd: message.lineEnd } : {}),
        };
        for (const client of this.clients) this.send(client, { method: 'at_mentioned', params });
        return;
      }
    }
  }

  private broadcastClients() {
    for (const browser of this.browsers) {
      browser.send({ t: 'clients', count: this.clients.size, port: this.portValue });
    }
  }

  /** Asks the active browser to do something and waits for it. */
  private call(command: IdeCommand): Promise<void> {
    const browser = this.active;
    if (!browser) {
      return Promise.reject(new ToolError(-32000, 'F.R.I.D.A.Y. is not open in a browser'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new ToolError(-32000, 'The editor did not answer'));
      }, CALL_TIMEOUT_MS);
      this.calls.set(id, (error) => {
        clearTimeout(timer);
        if (error) reject(new ToolError(-32000, error));
        else resolve();
      });
      browser.send({ t: 'call', id, command });
    });
  }

  // ── Paths ─────────────────────────────────────────────────────────────────

  private async rootOf(target: IdeTarget): Promise<string | null> {
    const key = `${target.repoId}\0${target.worktree ?? ''}`;
    const known = this.roots.get(key);
    if (known) return known;
    try {
      const ctx = await this.options.git.context(target.repoId, target.worktree ?? undefined);
      const root = realpath(ctx.cwd);
      this.roots.set(key, root);
      return root;
    } catch {
      return null;
    }
  }

  /** Maps an absolute path from Claude to a repository (or worktree) and a relative path. */
  private async locate(
    filePath: string,
  ): Promise<{ target: IdeTarget; path: string; absolute: string }> {
    if (!path.isAbsolute(filePath)) {
      const root = this.active?.state.root;
      if (!root)
        throw new ToolError(-32000, 'File operation error', `Not an absolute path: ${filePath}`);
      filePath = path.join(root, filePath);
    }
    const absolute = realpathOfNew(filePath);
    const candidates: { target: IdeTarget; root: string }[] = [];
    for (const [key, root] of this.roots) {
      const [repoId, worktree] = key.split('\0') as [string, string];
      candidates.push({ target: { repoId, worktree: worktree || null }, root });
    }
    for (const repo of this.options.git.listRepos()) {
      if (repo.available)
        candidates.push({ target: { repoId: repo.id, worktree: null }, root: realpath(repo.path) });
    }
    // The longest root wins, so a worktree inside a repository is matched first.
    candidates.sort((a, b) => b.root.length - a.root.length);
    for (const c of candidates) {
      const rel = path.relative(c.root, absolute);
      if (
        rel &&
        !rel.startsWith('..') &&
        !path.isAbsolute(rel) &&
        !rel.split(path.sep).includes('.git')
      ) {
        return { target: c.target, path: rel.split(path.sep).join('/'), absolute };
      }
    }
    throw new ToolError(
      -32000,
      'File operation error',
      `${filePath} is outside the repositories F.R.I.D.A.Y. knows`,
    );
  }

  private editorFor(filePath: string): IdeEditor | null {
    const state = this.active?.state;
    if (!state?.root) return null;
    const absolute = realpathOfNew(
      path.isAbsolute(filePath) ? filePath : path.join(state.root, filePath),
    );
    return state.editors.find((e) => path.join(state.root!, e.path) === absolute) ?? null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value)
    throw new ToolError(-32602, 'Invalid params', `${key} is required`);
  return value;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function realpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** Resolves symbolic links in the part of the path that exists (new files have none). */
function realpathOfNew(p: string): string {
  const resolved = path.resolve(p);
  let dir = resolved;
  const rest: string[] = [];
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir);
    if (parent === dir) return resolved;
    rest.unshift(path.basename(dir));
    dir = parent;
  }
  return path.join(realpath(dir), ...rest);
}

function fileUrl(p: string): string {
  return 'file://' + p.split(path.sep).map(encodeURIComponent).join('/');
}

function selectionPayload(s: IdeSelection & { filePath: string }) {
  return {
    text: s.text,
    filePath: s.filePath,
    fileUrl: fileUrl(s.filePath),
    selection: {
      start: s.start,
      end: s.end,
      isEmpty: s.start.line === s.end.line && s.start.character === s.end.character,
    },
  };
}

function sameSelection(a: EditorState['selection'], b: EditorState['selection']): boolean {
  return (
    !!a &&
    !!b &&
    a.filePath === b.filePath &&
    a.text === b.text &&
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

/** The proposed change as a diff, computed by git from two temporary files. */
export async function diffOf(before: string, after: string, rel: string): Promise<GitDiffFile> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-claude-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), before);
    fs.writeFileSync(path.join(dir, 'b'), after);
    const r = await runGit(['diff', '--no-index', '--no-color', '--', 'a', 'b'], {
      cwd: dir,
      okCodes: [0, 1],
      maxOutputBytes: 8 * 1024 * 1024,
    });
    const file = parseDiff(r.stdout)[0];
    const empty: GitDiffFile = {
      oldPath: before ? rel : null,
      newPath: rel,
      status: before ? 'modified' : 'added',
      binary: false,
      headerLines: [],
      hunks: [],
      additions: 0,
      deletions: 0,
    };
    if (!file) return empty;
    return {
      ...file,
      oldPath: before ? rel : null,
      newPath: rel,
      status: before ? 'modified' : 'added',
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
