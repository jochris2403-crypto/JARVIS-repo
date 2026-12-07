import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  DebugBreakpoint,
  DebugCapabilities,
  DebugKind,
  DebugLaunch,
  DebugSessionInfo,
} from '@jarvis/shared';
import { CdpClient } from './cdp-client.js';
import { saveDebugSource } from './sources.js';

/*
 * A JavaScript debug session over the DevTools protocol: a Node.js program started with
 * `--inspect-brk` (or one already listening, for attach), or a page in Chrome. It
 * answers the Debug Adapter Protocol requests F.R.I.D.A.Y.'s debug views make (threads,
 * stackTrace, scopes, variables, evaluate, setVariable, restartFrame, source), so Java
 * and JavaScript share one Call Stack, Variables, Watch and Debug Console.
 */

export interface JsDebugHost {
  breakpoints(): Record<string, DebugBreakpoint[]>;
  breakpointsVerified(
    file: string,
    result: { line: number; verified: boolean; message?: string }[],
  ): void;
  exceptionFilters(): string[] | undefined;
  changed(session: JsDebugSession): void;
  output(session: JsDebugSession, category: string, text: string): void;
}

export const NODE_EXCEPTION_FILTERS = [
  { filter: 'all', label: 'Caught Exceptions' },
  { filter: 'uncaught', label: 'Uncaught Exceptions' },
];

const CAPABILITIES: DebugCapabilities = {
  restartFrame: true,
  setVariable: true,
  conditionalBreakpoints: true,
  hitConditionalBreakpoints: true,
  logPoints: true,
  evaluateForHovers: true,
  exceptionFilters: NODE_EXCEPTION_FILTERS,
};

interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
  preview?: { description?: string };
}

interface CallFrame {
  callFrameId: string;
  functionName: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  url?: string;
  scopeChain: { type: string; name?: string; object: RemoteObject }[];
  this: RemoteObject;
}

type Handle =
  | { kind: 'object'; objectId: string }
  | { kind: 'scope'; frame: number; scope: number; objectId: string; withThis?: RemoteObject };

const INSPECTOR_NOISE =
  /^(Debugger listening on .*|For help, see: .*|Debugger attached\.|Waiting for the debugger to disconnect\.\.\.)\s*$/;

/** A one-line value as VS Code shows it in Variables and hovers. */
export function describe(o: RemoteObject): string {
  if (o.unserializableValue) return o.unserializableValue;
  switch (o.type) {
    case 'undefined':
      return 'undefined';
    case 'string':
      return JSON.stringify(o.value);
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(o.value ?? o.description);
    case 'symbol':
      return o.description ?? 'Symbol()';
    case 'function':
      return `ƒ ${(o.description ?? '')
        .split('\n')[0]
        ?.replace(/^function\s*/, '')
        .slice(0, 80)}`;
    case 'object':
      if (o.subtype === 'null') return 'null';
      return o.preview?.description ?? o.description ?? o.className ?? 'Object';
    default:
      return o.description ?? String(o.value);
  }
}

/** Escapes a string for a RegExp. */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The CDP `urlRegex` that matches a file however the runtime names it (path or URL). */
export function urlRegexFor(file: string): string {
  const forms = new Set<string>([file]);
  try {
    forms.add(fs.realpathSync(file));
  } catch {
    // Not on disk (yet): the path as given.
  }
  const alternatives: string[] = [];
  for (const f of forms) {
    alternatives.push(escapeRe(f));
    alternatives.push(escapeRe(pathToFileURL(f).href));
  }
  return `^(?:${alternatives.join('|')})$`;
}

/** A VS Code logpoint message (`x is {x}`) as a breakpoint condition that logs and goes on. */
export function logpointCondition(message: string, condition?: string): string {
  const template = message
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
    .replace(/\{([^{}]+)\}/g, '${$1}');
  const log = `(console.log(\`${template}\`), false)`;
  return condition ? `(${condition}) && ${log}` : log;
}

/** `> 5`, `>= 5`, `== 5`, `% 5` or `5` (stop on that hit), as a condition with a counter. */
export function hitCondition(expr: string, counter: string): string | null {
  const m = /^\s*(>=|<=|==|>|<|%)?\s*(\d+)\s*$/.exec(expr);
  if (!m) return null;
  const n = Number(m[2]);
  const op = m[1] ?? '==';
  const count = `(globalThis[${JSON.stringify(counter)}] = (globalThis[${JSON.stringify(counter)}] || 0) + 1)`;
  return op === '%' ? `${count} % ${n} === 0` : `${count} ${op === '==' ? '===' : op} ${n}`;
}

function pathOfUrl(url: string | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('file://')) {
    try {
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  return path.isAbsolute(url) ? url : null;
}

export class JsDebugSession {
  readonly id = randomUUID();
  state: DebugSessionInfo['state'] = 'starting';
  reason: string | undefined;
  description: string | undefined;
  private client: CdpClient | null = null;
  private child: ChildProcess | null = null;
  private frames: CallFrame[] = [];
  private handles = new Map<number, Handle>();
  private nextHandle = 1;
  private scripts = new Map<string, { url: string }>();
  /** CDP breakpoint ids by file, with the line each stands for. */
  private cdpBreakpoints = new Map<string, { id: string; line: number }[]>();
  private pendingAction: 'step' | 'pause' | null = null;
  private entryPaused = false;
  private ended = false;
  /** Paths the page's URLs map to (Chrome): `<origin>/<p>` is `<webRoot>/<p>`. */
  private webRoot: string | null = null;
  private pageOrigin: string | null = null;
  private chromeDir: string | null = null;

  constructor(
    readonly name: string,
    readonly config: DebugLaunch,
    private readonly host: JsDebugHost,
  ) {}

  get kind(): DebugKind {
    return this.config.type;
  }

  info(): DebugSessionInfo {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      capabilities: CAPABILITIES,
      state: this.state,
      noDebug: false,
      ...(this.state === 'stopped' ? { threadId: 1 } : {}),
      ...(this.reason ? { reason: this.reason } : {}),
      ...(this.description ? { description: this.description } : {}),
    };
  }

  // ── Starting ───────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    const url = await this.inspectorUrl();
    const client = new CdpClient();
    this.client = client;
    await client.connect(url);
    client.onClosed(() => this.finish());
    client.onEvent((method, params) => this.onEvent(method, params));
    await client.send('Runtime.enable');
    await client.send('Debugger.enable', { maxScriptsCacheSize: 100_000_000 });
    // Like VS Code's skipFiles <node_internals>/**: stepping never enters Node's own code.
    await client.send('Debugger.setBlackboxPatterns', { patterns: ['^node:'] }).catch(() => {});
    await this.sendExceptionFilters();
    for (const file of Object.keys(this.host.breakpoints())) await this.sendBreakpoints(file);
    await client.send('Runtime.runIfWaitingForDebugger').catch(() => {});
    if (this.state === 'starting') this.state = 'running';
    this.host.changed(this);
  }

  private async inspectorUrl(): Promise<string> {
    const config = this.config;
    if (config.type === 'node' && config.request === 'attach') {
      return this.targetUrl(config.host ?? '127.0.0.1', config.port, () => true);
    }
    if (config.type === 'chrome') return this.launchChrome(config);
    return this.launchNode(config);
  }

  private launchNode(config: Extract<DebugLaunch, { request: 'launch'; type: 'node' }>) {
    const program = path.resolve(config.program);
    if (!fs.existsSync(program)) throw new Error(`${program} does not exist`);
    const cwd = config.cwd && fs.existsSync(config.cwd) ? config.cwd : path.dirname(program);
    const child = spawn(
      process.execPath,
      [...(config.runtimeArgs ?? []), '--inspect-brk=127.0.0.1:0', program, ...(config.args ?? [])],
      {
        cwd,
        env: { ...process.env, ...config.env, FORCE_COLOR: '0', NODE_OPTIONS: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.entryPaused = !config.stopOnEntry;
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (text: string) => this.host.output(this, 'stdout', text));
    child.on('exit', (code, signal) => {
      this.host.output(
        this,
        'console',
        `\nThe program exited with ${signal ? `signal ${signal}` : `code ${code ?? '?'}`}.\n`,
      );
      this.client?.close();
      this.finish();
    });
    return new Promise<string>((resolve, reject) => {
      let buffer = '';
      let found = false;
      const timer = setTimeout(() => {
        if (!found) reject(new Error('Node did not open its inspector'));
      }, 20_000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        if (!found) reject(new Error(`Node exited before debugging could start:\n${buffer}`));
      });
      child.stderr!.setEncoding('utf8');
      child.stderr!.on('data', (text: string) => {
        if (!found) {
          buffer += text;
          const m = /Debugger listening on (ws:\/\/\S+)/.exec(buffer);
          if (m) {
            found = true;
            clearTimeout(timer);
            resolve(m[1]!);
          }
        }
        const shown = text
          .split(/(?<=\n)/)
          .filter((line) => !INSPECTOR_NOISE.test(line))
          .join('');
        if (shown) this.host.output(this, 'stderr', shown);
      });
    });
  }

  private async launchChrome(config: Extract<DebugLaunch, { type: 'chrome' }>): Promise<string> {
    const exe = findChrome();
    if (!exe) throw new Error('Google Chrome (or Chromium) was not found on this machine.');
    const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-chrome-'));
    this.chromeDir = dir;
    this.webRoot = config.webRoot ? path.resolve(config.webRoot) : null;
    this.pageOrigin = new URL(config.url).origin;
    const child = spawn(
      exe,
      [
        '--remote-debugging-port=0',
        `--user-data-dir=${dir}`,
        '--no-first-run',
        '--no-default-browser-check',
        config.url,
      ],
      { stdio: 'ignore' },
    );
    this.child = child;
    child.on('exit', () => {
      this.client?.close();
      this.finish();
    });
    const portFile = path.join(dir, 'DevToolsActivePort');
    for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await sleep(100);
    const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
    if (!port) throw new Error('Chrome did not open its debugging port');
    return this.targetUrl('127.0.0.1', port, (t) => t.type === 'page');
  }

  private async targetUrl(
    host: string,
    port: number,
    accept: (t: { type?: string }) => boolean,
  ): Promise<string> {
    let lastError: unknown;
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`http://${host}:${port}/json/list`);
        const list = (await res.json()) as { type?: string; webSocketDebuggerUrl?: string }[];
        const target = list.find((t) => accept(t) && t.webSocketDebuggerUrl);
        if (target?.webSocketDebuggerUrl) return target.webSocketDebuggerUrl;
      } catch (error) {
        lastError = error;
      }
      await sleep(200);
    }
    throw new Error(
      `No debugger is listening on ${host}:${port}${lastError ? ` (${String(lastError)})` : ''}`,
    );
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private onEvent(method: string, params: Record<string, unknown>) {
    switch (method) {
      case 'Debugger.scriptParsed':
        this.scripts.set(String(params.scriptId), { url: String(params.url ?? '') });
        break;
      case 'Debugger.breakpointResolved':
        this.resolved(String(params.breakpointId));
        break;
      case 'Debugger.paused':
        void this.paused(params);
        break;
      case 'Debugger.resumed':
        this.frames = [];
        this.handles.clear();
        if (this.state !== 'ended') {
          this.state = 'running';
          this.reason = undefined;
          this.description = undefined;
          this.host.changed(this);
        }
        break;
      case 'Runtime.executionContextDestroyed':
        // The program ran to its end; Node waits for the debugger to let go.
        if (this.config.type === 'node' && this.config.request === 'launch') this.client?.close();
        break;
      case 'Runtime.consoleAPICalled':
        // Node prints console output itself; a page's goes only here.
        if (this.config.type === 'chrome') {
          const args = (params.args as RemoteObject[] | undefined) ?? [];
          const text = args.map((a) => (a.type === 'string' ? String(a.value) : describe(a)));
          const category =
            params.type === 'error' || params.type === 'warning' ? 'stderr' : 'stdout';
          this.host.output(this, category, `${text.join(' ')}\n`);
        }
        break;
      case 'Runtime.exceptionThrown': {
        if (this.config.type !== 'chrome') break;
        const details = params.exceptionDetails as
          { exception?: RemoteObject; text?: string } | undefined;
        this.host.output(
          this,
          'stderr',
          `${details?.exception?.description ?? details?.text ?? 'Uncaught exception'}\n`,
        );
        break;
      }
      default:
        break;
    }
  }

  private async paused(params: Record<string, unknown>) {
    this.frames = (params.callFrames as CallFrame[] | undefined) ?? [];
    this.handles.clear();
    const reason = String(params.reason ?? 'other');
    // --inspect-brk stops before the first line; go on unless asked to stop on entry.
    if (this.entryPaused && (reason === 'Break on start' || this.state === 'starting')) {
      this.entryPaused = false;
      await this.client?.send('Debugger.resume').catch(() => {});
      return;
    }
    this.entryPaused = false;
    const data = params.data as { description?: string } | undefined;
    const hit = (params.hitBreakpoints as string[] | undefined) ?? [];
    this.state = 'stopped';
    this.reason =
      reason === 'exception' || reason === 'promiseRejection'
        ? 'exception'
        : hit.length
          ? 'breakpoint'
          : this.pendingAction === 'step'
            ? 'step'
            : reason === 'Break on start'
              ? 'entry'
              : 'pause';
    this.description = this.reason === 'exception' ? data?.description?.split('\n')[0] : undefined;
    this.pendingAction = null;
    this.host.changed(this);
  }

  // ── Breakpoints ────────────────────────────────────────────────────────────

  /** Where a file's scripts come from: its path, or (Chrome) the page URL under webRoot. */
  private urlRegexOf(file: string): string {
    if (this.config.type === 'chrome' && this.webRoot && this.pageOrigin) {
      const rel = path.relative(this.webRoot, file);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        const urlPath = rel.split(path.sep).map(encodeURIComponent).join('/');
        return `^${escapeRe(this.pageOrigin)}/${escapeRe(urlPath)}(?:[?#].*)?$`;
      }
    }
    return urlRegexFor(file);
  }

  private fileOfUrl(url: string): string | null {
    const direct = pathOfUrl(url);
    if (direct) return direct;
    if (this.config.type === 'chrome' && this.webRoot && this.pageOrigin) {
      try {
        const u = new URL(url);
        if (u.origin === this.pageOrigin) {
          const file = path.join(this.webRoot, ...u.pathname.split('/').map(decodeURIComponent));
          if (fs.existsSync(file)) return file;
        }
      } catch {
        // Not a URL.
      }
    }
    return null;
  }

  async sendBreakpoints(file: string) {
    const client = this.client;
    if (!client || client.closed) return;
    for (const old of this.cdpBreakpoints.get(file) ?? []) {
      await client.send('Debugger.removeBreakpoint', { breakpointId: old.id }).catch(() => {});
    }
    const list = (this.host.breakpoints()[file] ?? []).filter((b) => b.enabled);
    const placed: { id: string; line: number }[] = [];
    const result: { line: number; verified: boolean; message?: string }[] = [];
    for (const b of list) {
      let condition = b.condition ?? '';
      if (b.hitCondition) {
        const hit = hitCondition(b.hitCondition, `__starkHits_${this.id}_${file}:${b.line}`);
        if (!hit) {
          result.push({
            line: b.line,
            verified: false,
            message: 'Hit count must look like 5, >5 or %5',
          });
          continue;
        }
        condition = condition ? `(${condition}) && ${hit}` : hit;
      }
      if (b.logMessage) condition = logpointCondition(b.logMessage, condition || undefined);
      try {
        const r = await client.send<{ breakpointId: string; locations: unknown[] }>(
          'Debugger.setBreakpointByUrl',
          {
            urlRegex: this.urlRegexOf(file),
            lineNumber: b.line - 1,
            ...(condition ? { condition } : {}),
          },
        );
        placed.push({ id: r.breakpointId, line: b.line });
        result.push({
          line: b.line,
          verified: r.locations.length > 0,
          ...(r.locations.length ? {} : { message: 'Not loaded yet' }),
        });
      } catch (error) {
        result.push({
          line: b.line,
          verified: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.cdpBreakpoints.set(file, placed);
    if (result.length) this.host.breakpointsVerified(file, result);
  }

  private resolved(breakpointId: string) {
    for (const [file, list] of this.cdpBreakpoints) {
      const b = list.find((x) => x.id === breakpointId);
      if (b) {
        this.host.breakpointsVerified(file, [{ line: b.line, verified: true }]);
        return;
      }
    }
  }

  async sendExceptionFilters() {
    const filters = this.host.exceptionFilters() ?? [];
    const state = filters.includes('all')
      ? 'all'
      : filters.includes('uncaught')
        ? 'uncaught'
        : 'none';
    await this.client?.send('Debugger.setPauseOnExceptions', { state }).catch(() => {});
  }

  // ── Requests (the DAP subset the views make) ───────────────────────────────

  private handle(h: Handle): number {
    const id = this.nextHandle++;
    this.handles.set(id, h);
    return id;
  }

  private variable(name: string, o: RemoteObject) {
    const expandable = !!o.objectId && o.type === 'object' && o.subtype !== 'null';
    return {
      name,
      value: describe(o),
      type: o.className ?? o.subtype ?? o.type,
      variablesReference: expandable ? this.handle({ kind: 'object', objectId: o.objectId! }) : 0,
      ...(expandable ? { evaluateName: name } : {}),
    };
  }

  private frame(frameId: number): CallFrame {
    const f = this.frames[frameId - 1];
    if (!f || this.state !== 'stopped') throw new Error('The program is not paused there any more');
    return f;
  }

  async request(command: string, args: Record<string, unknown>): Promise<unknown> {
    const client = this.client;
    if (!client || client.closed) throw new Error('The debug session has ended');
    switch (command) {
      case 'threads':
        return { threads: [{ id: 1, name: this.kind === 'chrome' ? 'Page' : 'Main Thread' }] };
      case 'stackTrace':
        return {
          stackFrames: this.frames.map((f, i) => {
            const url = f.url || this.scripts.get(f.location.scriptId)?.url || '';
            const file = this.fileOfUrl(url);
            const name = file ? path.basename(file) : url.split('/').pop() || url || '(unknown)';
            return {
              id: i + 1,
              name: f.functionName || '(anonymous)',
              line: f.location.lineNumber + 1,
              column: (f.location.columnNumber ?? 0) + 1,
              source: file
                ? { path: file, name }
                : { name, sourceReference: Number(f.location.scriptId) || 0 },
              ...(url.startsWith('node:') ? { presentationHint: 'subtle' } : {}),
            };
          }),
          totalFrames: this.frames.length,
        };
      case 'scopes': {
        const frameId = Number(args.frameId);
        const f = this.frame(frameId);
        return {
          scopes: f.scopeChain
            .map((s, i) => ({ s, i }))
            .filter(({ s }) => !!s.object.objectId)
            .map(({ s, i }) => ({
              name: s.type === 'local' ? 'Local' : s.type[0]!.toUpperCase() + s.type.slice(1),
              variablesReference: this.handle({
                kind: 'scope',
                frame: frameId,
                scope: i,
                objectId: s.object.objectId!,
                ...(s.type === 'local' && f.this.type !== 'undefined' ? { withThis: f.this } : {}),
              }),
              expensive: s.type === 'global',
            })),
        };
      }
      case 'variables': {
        const h = this.handles.get(Number(args.variablesReference));
        if (!h) return { variables: [] };
        const r = await client.send<{
          result?: { name: string; value?: RemoteObject; isOwn?: boolean }[];
          internalProperties?: { name: string; value?: RemoteObject }[];
        }>('Runtime.getProperties', {
          objectId: h.objectId,
          ownProperties: true,
          generatePreview: true,
        });
        const out = [];
        if (h.kind === 'scope' && h.withThis) out.push(this.variable('this', h.withThis));
        for (const p of r.result ?? []) {
          if (!p.value) continue;
          if (h.kind === 'scope' && p.name === 'this') continue;
          out.push(this.variable(p.name, p.value));
        }
        for (const p of r.internalProperties ?? []) {
          if (!p.value || p.name === '[[Scopes]]' || p.name === '[[FunctionLocation]]') continue;
          out.push(this.variable(p.name, p.value));
        }
        return { variables: out };
      }
      case 'evaluate': {
        const expression = String(args.expression ?? '');
        const frameId = typeof args.frameId === 'number' ? args.frameId : undefined;
        const hover = args.context === 'hover';
        const r = await (frameId !== undefined && this.state === 'stopped'
          ? client.send<{
              result: RemoteObject;
              exceptionDetails?: { exception?: RemoteObject; text?: string };
            }>('Debugger.evaluateOnCallFrame', {
              callFrameId: this.frame(frameId).callFrameId,
              expression,
              generatePreview: true,
              silent: hover,
              ...(hover ? { throwOnSideEffect: true } : {}),
            })
          : client.send<{
              result: RemoteObject;
              exceptionDetails?: { exception?: RemoteObject; text?: string };
            }>('Runtime.evaluate', {
              expression,
              generatePreview: true,
              replMode: true,
              silent: hover,
              ...(hover ? { throwOnSideEffect: true } : {}),
            }));
        if (r.exceptionDetails) {
          throw new Error(
            r.exceptionDetails.exception?.description?.split('\n')[0] ??
              r.exceptionDetails.text ??
              'Evaluation failed',
          );
        }
        const v = this.variable(expression, r.result);
        return { result: v.value, type: v.type, variablesReference: v.variablesReference };
      }
      case 'setVariable': {
        const h = this.handles.get(Number(args.variablesReference));
        const name = String(args.name ?? '');
        if (!h) throw new Error('That variable is gone');
        const frameIndex = h.kind === 'scope' ? h.frame : 1;
        const valueExpr = String(args.value ?? '');
        const evaluated = await client.send<{
          result: RemoteObject;
          exceptionDetails?: { text?: string };
        }>('Debugger.evaluateOnCallFrame', {
          callFrameId: this.frame(frameIndex).callFrameId,
          expression: valueExpr,
        });
        if (evaluated.exceptionDetails)
          throw new Error(evaluated.exceptionDetails.text ?? 'Invalid value');
        const v = evaluated.result;
        const arg = v.objectId
          ? { objectId: v.objectId }
          : v.unserializableValue
            ? { unserializableValue: v.unserializableValue }
            : { value: v.value };
        if (h.kind === 'scope') {
          await client.send('Debugger.setVariableValue', {
            scopeNumber: h.scope,
            variableName: name,
            newValue: arg,
            callFrameId: this.frame(h.frame).callFrameId,
          });
        } else {
          await client.send('Runtime.callFunctionOn', {
            objectId: h.objectId,
            functionDeclaration: 'function (k, v) { this[k] = v; }',
            arguments: [{ value: name }, arg],
          });
        }
        return { value: describe(v), type: v.className ?? v.type, variablesReference: 0 };
      }
      case 'restartFrame': {
        const f = this.frame(Number(args.frameId));
        this.pendingAction = 'step';
        await client.send('Debugger.restartFrame', {
          callFrameId: f.callFrameId,
          mode: 'StepInto',
        });
        return {};
      }
      case 'source': {
        const scriptId = String(args.sourceReference ?? '');
        const r = await client.send<{ scriptSource: string }>('Debugger.getScriptSource', {
          scriptId,
        });
        return { content: r.scriptSource, mimeType: 'text/javascript' };
      }
      case 'stark/saveSource': {
        const scriptId = String(args.sourceReference ?? '');
        const url = this.scripts.get(scriptId)?.url ?? '';
        const r = await client.send<{ scriptSource: string }>('Debugger.getScriptSource', {
          scriptId,
        });
        const name = String(args.name ?? '') || url.split('/').pop() || `script-${scriptId}.js`;
        return { path: saveDebugSource(`${url || this.id}#${scriptId}`, name, r.scriptSource) };
      }
      case 'stark/runToLine': {
        const file = String(args.path ?? '');
        const line = Number(args.line) - 1;
        const regex = new RegExp(this.urlRegexOf(file));
        const script = [...this.scripts].find(([, s]) => regex.test(s.url));
        if (!script) throw new Error('That file is not loaded in the program');
        this.pendingAction = 'step';
        await client.send('Debugger.continueToLocation', {
          location: { scriptId: script[0], lineNumber: line, columnNumber: 0 },
          targetCallFrames: 'any',
        });
        return {};
      }
      default:
        throw new Error(`${command} is not supported by the JavaScript debugger`);
    }
  }

  async action(action: string) {
    const client = this.client;
    if (!client || client.closed) return;
    switch (action) {
      case 'continue':
        await client.send('Debugger.resume');
        break;
      case 'next':
        this.pendingAction = 'step';
        await client.send('Debugger.stepOver');
        break;
      case 'stepIn':
        this.pendingAction = 'step';
        await client.send('Debugger.stepInto', { breakOnAsyncCall: true });
        break;
      case 'stepOut':
        this.pendingAction = 'step';
        await client.send('Debugger.stepOut');
        break;
      case 'pause':
        this.pendingAction = 'pause';
        await client.send('Debugger.pause');
        break;
      case 'stop':
        await this.stop();
        break;
      default:
        break;
    }
  }

  async stop() {
    if (this.ended) return;
    if (this.config.request === 'attach' || this.config.type === 'chrome') {
      await this.client?.send('Debugger.disable').catch(() => {});
    }
    this.client?.close();
    if (this.child && this.child.exitCode === null) {
      this.child.kill('SIGTERM');
      const child = this.child;
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 3000).unref();
    }
    this.finish();
  }

  private finish() {
    if (this.ended) return;
    this.ended = true;
    this.state = 'ended';
    this.reason = undefined;
    this.frames = [];
    this.handles.clear();
    if (this.chromeDir) {
      const dir = this.chromeDir;
      // Chrome's throwaway profile, once Chrome has let go of it.
      setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => {}), 2000).unref();
    }
    this.host.changed(this);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function findChrome(): string | null {
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [
            `${process.env['PROGRAMFILES'] ?? 'C:\\Program Files'}\\Google\\Chrome\\Application\\chrome.exe`,
            `${process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)'}\\Google\\Chrome\\Application\\chrome.exe`,
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}
