import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DebugCapabilities, ZohoBreakpoint, ZohoDebugSession } from '@jarvis/shared';
import { DapClient, type DapEvent } from './dap-client.js';

/**
 * One Java debug (or run) session, set up the way vscode-java-debug sets it up:
 * the launch configuration is resolved with the language server ($Auto class paths,
 * the project's Java), java-debug opens a port for it, and F.R.I.D.A.Y. speaks the
 * Debug Adapter Protocol to it.
 */

export interface DebugHost {
  /** `workspace/executeCommand` on the Java language server. */
  executeCommand(command: string, args: unknown[]): Promise<unknown>;
  breakpoints(): Map<string, ZohoBreakpoint[]>;
  /** The exception filters turned on (null: the debugger's defaults). */
  exceptionFilters(): string[] | undefined;
  breakpointsVerified(
    file: string,
    result: { line: number; verified: boolean; message?: string }[],
  ): void;
  changed(session: DebugSession): void;
  output(session: DebugSession, category: string, text: string): void;
  /** The adapter's `runInTerminal`: runs the program in a F.R.I.D.A.Y. terminal. */
  runInTerminal(request: {
    title: string;
    cwd: string;
    args: string[];
    env: Record<string, string | null>;
  }): Promise<{ processId?: number }>;
  hotCodeReplace(): 'auto' | 'manual' | 'never';
  notify(level: 'info' | 'warning' | 'error' | 'success', message: string): void;
  progress(id: string, message: string | null): void;
}

const PLACEHOLDERS = ['$Auto', '$Runtime', '$Test'];

/** Joins arguments as one string, quoting the ones with spaces (as vscode-java-debug does). */
export function concatArgs(args: unknown[]): string {
  return args
    .map((a) => {
      const s = String(a);
      return /["\s]/.test(s) ? `"${s.replace(/(["\\])/g, '\\$1')}"` : s;
    })
    .join(' ');
}

function majorOfJava(javaExec: string): number {
  try {
    const home = path.dirname(path.dirname(javaExec));
    const text = fs.readFileSync(path.join(home, 'release'), 'utf8');
    const v = /^JAVA_VERSION="?([^"\n]+)"?/m.exec(text)?.[1] ?? '';
    const parts = v.split(/[._-]/).map((p) => Number.parseInt(p, 10) || 0);
    return parts[0] === 1 ? (parts[1] ?? 0) : (parts[0] ?? 0);
  } catch {
    return 0;
  }
}

/** Resolves a launch configuration like vscode-java-debug's `resolveAndValidateDebugConfiguration`. */
export async function resolveLaunchConfig(
  input: Record<string, unknown>,
  folder: string | null,
  host: Pick<DebugHost, 'executeCommand'>,
  defaults: { vmArgs?: string; console?: string },
): Promise<Record<string, unknown>> {
  const config: Record<string, unknown> = { ...input, type: 'java' };
  delete config.preLaunchTask;
  if (config.request === 'attach') {
    if (config.port !== undefined) config.port = Number(config.port);
    return config;
  }
  config.request = 'launch';
  const mainClass = typeof config.mainClass === 'string' ? config.mainClass : '';
  const projectName = typeof config.projectName === 'string' ? config.projectName : undefined;
  if (!mainClass) throw new Error('The launch configuration has no mainClass.');
  if (config.vmArgs === undefined && defaults.vmArgs) config.vmArgs = defaults.vmArgs;
  if (!config.console) config.console = defaults.console ?? 'integratedTerminal';

  const asList = (v: unknown) =>
    Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [];
  let classPaths = asList(config.classPaths);
  let modulePaths = asList(config.modulePaths);
  const resolve = async (): Promise<[string[], string[]] | null> => {
    try {
      const r = (await host.executeCommand('vscode.java.resolveClasspath', [
        mainClass,
        projectName ?? null,
      ])) as [string[], string[]] | null;
      return r ?? null;
    } catch {
      return null;
    }
  };
  const expand = (list: string[], resolved: string[] | undefined) => {
    const out: string[] = [];
    let done = false;
    for (const entry of list) {
      for (const part of entry.split(path.delimiter)) {
        if (PLACEHOLDERS.includes(part)) {
          if (!done) out.push(...(resolved ?? []));
          done = true;
        } else if (part) out.push(part);
      }
    }
    const excluded = out
      .filter((e) => e.startsWith('!'))
      .map((e) => path.resolve(folder ?? '', e.slice(1)));
    return out.filter(
      (e) => !e.startsWith('!') && !excluded.some((x) => e === x || e.startsWith(x + path.sep)),
    );
  };
  if (!classPaths.length && !modulePaths.length) {
    const r = await resolve();
    modulePaths = r?.[0] ?? [];
    classPaths = r?.[1] ?? [];
  } else if (
    [...classPaths, ...modulePaths].some((e) =>
      e.split(path.delimiter).some((p) => PLACEHOLDERS.includes(p)),
    )
  ) {
    const r = await resolve();
    modulePaths = expand(modulePaths, r?.[0]);
    classPaths = expand(classPaths, r?.[1]);
  } else {
    modulePaths = expand(modulePaths, []);
    classPaths = expand(classPaths, []);
  }
  if (!classPaths.length && !modulePaths.length) {
    throw new Error(
      'Cannot resolve the class path automatically; list it in launch.json (classPaths).',
    );
  }
  config.classPaths = classPaths;
  config.modulePaths = modulePaths;

  if (!config.javaExec) {
    try {
      const exec = await host.executeCommand('vscode.java.resolveJavaExecutable', [
        mainClass,
        projectName ?? null,
      ]);
      if (typeof exec === 'string' && exec) config.javaExec = exec;
    } catch {
      // The adapter falls back to the language server's Java.
    }
  } else if (!fs.existsSync(String(config.javaExec))) {
    throw new Error(`The Java executable ${String(config.javaExec)} cannot be found.`);
  }
  config.cwd = config.cwd || folder || undefined;
  if (Array.isArray(config.args)) config.args = concatArgs(config.args);
  if (Array.isArray(config.vmArgs)) config.vmArgs = concatArgs(config.vmArgs);
  const major = typeof config.javaExec === 'string' ? majorOfJava(config.javaExec) : 0;
  const helpful = '-XX:+ShowCodeDetailsInExceptionMessages';
  if (major >= 14 && !String(config.vmArgs ?? '').includes(helpful)) {
    config.vmArgs = `${String(config.vmArgs ?? '')} ${helpful}`.trim();
  }
  if (!config.shortenCommandLine || config.shortenCommandLine === 'auto') {
    const many = classPaths.length > 1 || modulePaths.length > 1;
    config.shortenCommandLine =
      config.console !== 'internalConsole' && many
        ? major && major <= 8
          ? 'jarmanifest'
          : 'argfile'
        : 'none';
  }
  if (config.console === 'internalConsole' && !config.encoding) config.encoding = 'UTF-8';
  return config;
}

export class DebugSession {
  readonly id = randomUUID();
  state: ZohoDebugSession['state'] = 'starting';
  threadId: number | undefined;
  reason: string | undefined;
  description: string | undefined;
  private client: DapClient | null = null;
  private terminated = false;
  capabilities: DebugCapabilities = {};
  /** Run to Line: a breakpoint of its own until the program next stops. */
  private runTo: { file: string; line: number; restore: () => ZohoBreakpoint[] } | null = null;

  constructor(
    readonly name: string,
    readonly config: Record<string, unknown>,
    readonly folder: string | null,
    private readonly host: DebugHost,
  ) {}

  get noDebug(): boolean {
    return this.config.noDebug === true;
  }

  info(): ZohoDebugSession {
    return {
      id: this.id,
      name: this.name,
      kind: 'java',
      capabilities: this.capabilities,
      state: this.state,
      noDebug: this.noDebug,
      ...(this.threadId !== undefined ? { threadId: this.threadId } : {}),
      ...(this.reason ? { reason: this.reason } : {}),
      ...(this.description ? { description: this.description } : {}),
    };
  }

  async start(): Promise<void> {
    const port = Number(await this.host.executeCommand('vscode.java.startDebugSession', []));
    if (!Number.isFinite(port) || port <= 0) throw new Error('The Java debugger did not start');
    const client = new DapClient();
    this.client = client;
    await client.connect(port);
    client.onClosed(() => this.ended());
    client.onEvent((e) => this.onEvent(e));
    client.onReverseRequest('runInTerminal', async (args) => {
      const result = await this.host.runInTerminal({
        title: String(args.title ?? this.name),
        cwd: String(args.cwd ?? this.folder ?? process.cwd()),
        args: Array.isArray(args.args) ? args.args.map(String) : [],
        env: (args.env as Record<string, string | null> | undefined) ?? {},
      });
      return result;
    });
    const caps = await client.request<Record<string, unknown>>('initialize', {
      clientID: 'friday',
      clientName: 'F.R.I.D.A.Y.',
      adapterID: 'java',
      pathFormat: 'path',
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: true,
      supportsRunInTerminalRequest: true,
      supportsProgressReporting: true,
      supportsInvalidatedEvent: true,
      locale: 'en',
    });
    this.capabilities = capabilitiesOf(caps);
    const initialized = new Promise<void>((resolve) => {
      const stop = client.onEvent((e) => {
        if (e.event !== 'initialized') return;
        stop();
        resolve();
      });
    });
    const launched = client.request(
      String(this.config.request ?? 'launch'),
      this.config,
      5 * 60_000,
    );
    await Promise.race([initialized, launched.then(() => initialized)]);
    await this.sendAllBreakpoints();
    await this.sendExceptionFilters();
    await client.request('configurationDone', {}).catch(() => undefined);
    await launched;
    if (this.state === 'starting') this.state = 'running';
    this.host.changed(this);
  }

  private async sendAllBreakpoints() {
    if (this.noDebug) return;
    for (const [file, list] of this.host.breakpoints()) await this.sendBreakpoints(file, list);
  }

  /** Eclipse's Run to Line (Ctrl+R): continues and stops at `line` of `file`. */
  async runToLine(file: string, line: number, store: { get(file: string): ZohoBreakpoint[] }) {
    if (!file || !Number.isFinite(line)) throw new Error('Choose a line to run to');
    if (this.state !== 'stopped') throw new Error('The program is not paused');
    this.runTo = { file, line, restore: () => store.get(file) };
    await this.sendBreakpoints(file, store.get(file));
    await this.action('continue');
  }

  async sendBreakpoints(file: string, given: ZohoBreakpoint[]) {
    if (!this.client || this.client.closed || this.noDebug) return;
    let list = given;
    const temp = this.runTo?.file === file ? this.runTo.line : null;
    if (temp !== null && !list.some((b) => b.line === temp && b.enabled)) {
      list = [...list.filter((b) => b.line !== temp), { line: temp, enabled: true }];
    }
    const enabled = list.filter((b) => b.enabled);
    try {
      const body = await this.client.request<{
        breakpoints?: { verified: boolean; line?: number; message?: string }[];
      }>('setBreakpoints', {
        source: { path: file, name: path.basename(file) },
        breakpoints: enabled.map((b) => ({
          line: b.line,
          ...(b.condition ? { condition: b.condition } : {}),
          ...(b.hitCondition ? { hitCondition: b.hitCondition } : {}),
          ...(b.logMessage ? { logMessage: b.logMessage } : {}),
        })),
        lines: enabled.map((b) => b.line),
        sourceModified: false,
      });
      this.host.breakpointsVerified(
        file,
        enabled.map((b, i) => {
          if (b.line === temp && !given.some((g) => g.line === temp))
            return { line: -1, verified: true };
          const r = body.breakpoints?.[i];
          return {
            line: b.line,
            verified: Boolean(r?.verified),
            ...(r?.message ? { message: r.message } : {}),
          };
        }),
      );
    } catch {
      // The session is ending.
    }
  }

  /** The exception filters chosen in the Breakpoints view (none until chosen, as VS Code). */
  async sendExceptionFilters() {
    if (!this.client || this.client.closed || this.noDebug) return;
    const offered = new Set((this.capabilities.exceptionFilters ?? []).map((f) => f.filter));
    const chosen =
      this.host.exceptionFilters() ??
      (this.capabilities.exceptionFilters ?? []).filter((f) => f.default).map((f) => f.filter);
    await this.client
      .request('setExceptionBreakpoints', { filters: chosen.filter((f) => offered.has(f)) })
      .catch(() => undefined);
  }

  private onEvent(e: DapEvent) {
    const body = e.body ?? {};
    switch (e.event) {
      case 'stopped':
        if (this.runTo) {
          const { file, restore } = this.runTo;
          this.runTo = null;
          void this.sendBreakpoints(file, restore());
        }
        this.state = 'stopped';
        this.threadId = typeof body.threadId === 'number' ? body.threadId : this.threadId;
        this.reason = typeof body.reason === 'string' ? body.reason : 'pause';
        this.description = typeof body.description === 'string' ? body.description : undefined;
        this.host.changed(this);
        break;
      case 'continued':
        this.state = 'running';
        this.reason = undefined;
        this.description = undefined;
        this.host.changed(this);
        break;
      case 'output': {
        const text = typeof body.output === 'string' ? body.output : '';
        if (text && body.category !== 'telemetry')
          this.host.output(this, String(body.category ?? 'console'), text);
        break;
      }
      case 'hotcodereplace': {
        const changeType = String(body.changeType ?? '');
        if (changeType === 'BUILD_COMPLETE' && this.host.hotCodeReplace() === 'auto')
          void this.hotCodeReplace(true);
        else if (changeType === 'ERROR' || changeType === 'WARNING') {
          this.host.notify(
            'warning',
            `Hot code replace failed: ${String(body.message ?? '')}. Restart the debug session to apply the changes.`,
          );
        }
        break;
      }
      case 'terminated':
        void this.stop();
        break;
      case 'exited':
        this.host.output(
          this,
          'console',
          `\nThe program exited with code ${String(body.exitCode ?? '?')}.\n`,
        );
        break;
      default:
        break;
    }
  }

  /** Applies changed classes to the running program (`redefineClasses`). */
  async hotCodeReplace(quiet = false): Promise<void> {
    if (!this.client || this.client.closed) return;
    const progress = `hcr:${this.id}`;
    this.host.progress(progress, 'Applying code changes…');
    try {
      const r = await this.client.request<{ changedClasses?: string[]; errorMessage?: string }>(
        'redefineClasses',
        {},
      );
      if (r.errorMessage) this.host.notify('warning', `Hot code replace: ${r.errorMessage}`);
      else if (!r.changedClasses?.length) {
        if (!quiet) this.host.notify('warning', 'Cannot find any changed classes for hot replace.');
      } else
        this.host.notify('success', `Applied the changes to ${r.changedClasses.length} class(es).`);
    } catch (error) {
      this.host.notify(
        'warning',
        `Hot code replace failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.host.progress(progress, null);
    }
  }

  request(command: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.client || this.client.closed)
      return Promise.reject(new Error('The debug session has ended'));
    return this.client.request(command, args);
  }

  async action(action: string, threadId?: number) {
    const thread = threadId ?? this.threadId;
    switch (action) {
      case 'continue':
        await this.request('continue', { threadId: thread ?? 0 });
        this.state = 'running';
        this.reason = undefined;
        break;
      case 'next':
      case 'stepIn':
      case 'stepOut':
        if (thread === undefined) return;
        await this.request(action, { threadId: thread });
        this.state = 'running';
        this.reason = undefined;
        break;
      case 'pause':
        await this.request('pause', { threadId: thread ?? 0 });
        break;
      case 'hotCodeReplace':
        await this.hotCodeReplace();
        return;
      case 'stop':
        await this.stop();
        return;
      default:
        return;
    }
    this.host.changed(this);
  }

  async stop() {
    if (this.terminated) return;
    this.terminated = true;
    try {
      await this.client?.request('disconnect', { restart: false, terminateDebuggee: true }, 10_000);
    } catch {
      // Already gone.
    }
    this.client?.close();
    this.ended();
  }

  private ended() {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.threadId = undefined;
    this.reason = undefined;
    this.host.changed(this);
  }
}

/** The parts of a DAP `initialize` answer F.R.I.D.A.Y.'s views use. */
export function capabilitiesOf(caps: Record<string, unknown> | undefined): DebugCapabilities {
  const c = caps ?? {};
  const filters = Array.isArray(c.exceptionBreakpointFilters)
    ? (c.exceptionBreakpointFilters as { filter?: unknown; label?: unknown; default?: unknown }[])
        .filter((f) => typeof f.filter === 'string')
        .map((f) => ({
          filter: String(f.filter),
          label: typeof f.label === 'string' ? f.label : String(f.filter),
          ...(f.default === true ? { default: true } : {}),
        }))
    : [];
  return {
    restartFrame: c.supportsRestartFrame === true,
    setVariable: c.supportsSetVariable === true,
    conditionalBreakpoints: c.supportsConditionalBreakpoints === true,
    hitConditionalBreakpoints: c.supportsHitConditionalBreakpoints === true,
    logPoints: c.supportsLogPoints === true,
    evaluateForHovers: c.supportsEvaluateForHovers === true,
    exceptionFilters: filters,
  };
}
