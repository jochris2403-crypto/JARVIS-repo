import type { DebugLaunch } from '@jarvis/shared';

/*
 * VS Code's `.vscode/launch.json` configurations F.R.I.D.A.Y.'s JavaScript debugger can
 * run (node / pwa-node launch and attach, chrome / pwa-chrome launch), with the usual
 * variables filled in. Java configurations are run by Zoho Services' Debug.
 */

export interface LaunchContext {
  workspaceFolder: string;
  /** The file open in the editor, for `${file}`. */
  file: string | null;
}

/** JSON with comments and trailing commas (VS Code's JSONC) as plain JSON. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function substitute(value: string, ctx: LaunchContext): string {
  const file = ctx.file ?? '';
  const dir = file ? file.replace(/[\\/][^\\/]*$/, '') : ctx.workspaceFolder;
  const base = ctx.workspaceFolder.split(/[\\/]/).pop() ?? '';
  return value
    .replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}/g, ctx.workspaceFolder)
    .replace(/\$\{workspaceFolderBasename\}/g, base)
    .replace(/\$\{file\}/g, file)
    .replace(/\$\{fileDirname\}/g, dir)
    .replace(/\$\{fileBasename\}/g, file.split(/[\\/]/).pop() ?? '')
    .replace(/\$\{pathSeparator\}|\$\{\/\}/g, '/');
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const strings = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined);

export interface FoundConfig {
  name: string;
  config: DebugLaunch | null;
  /** Why it cannot run here (Java: use Zoho Services). */
  unsupported?: string;
}

/** The configurations in a launch.json text. */
export function launchConfigs(text: string, ctx: LaunchContext): FoundConfig[] {
  const data = parseJsonc(text) as { configurations?: Record<string, unknown>[] };
  const out: FoundConfig[] = [];
  for (const raw of data.configurations ?? []) {
    const name = str(raw.name) ?? 'Unnamed';
    const type = str(raw.type) ?? '';
    const request = str(raw.request) ?? 'launch';
    const sub = (v: unknown) => (str(v) !== undefined ? substitute(str(v)!, ctx) : undefined);
    if (type === 'node' || type === 'pwa-node') {
      if (request === 'attach') {
        out.push({
          name,
          config: {
            type: 'node',
            request: 'attach',
            name,
            port: typeof raw.port === 'number' ? raw.port : 9229,
            ...(sub(raw.address) ? { host: sub(raw.address)! } : {}),
          },
        });
        continue;
      }
      const program = sub(raw.program);
      if (!program) {
        out.push({
          name,
          config: null,
          unsupported: 'Only configurations with a program are supported',
        });
        continue;
      }
      const env =
        raw.env && typeof raw.env === 'object' ? (raw.env as Record<string, unknown>) : {};
      out.push({
        name,
        config: {
          type: 'node',
          request: 'launch',
          name,
          program,
          ...(strings(raw.args) ? { args: strings(raw.args)!.map((a) => substitute(a, ctx)) } : {}),
          ...(sub(raw.cwd) ? { cwd: sub(raw.cwd)! } : {}),
          ...(strings(raw.runtimeArgs) ? { runtimeArgs: strings(raw.runtimeArgs)! } : {}),
          ...(raw.stopOnEntry === true ? { stopOnEntry: true } : {}),
          env: Object.fromEntries(
            Object.entries(env)
              .filter(([, v]) => typeof v === 'string')
              .map(([k, v]) => [k, substitute(v as string, ctx)]),
          ),
        },
      });
    } else if (type === 'chrome' || type === 'pwa-chrome' || type === 'msedge') {
      const url = sub(raw.url);
      if (!url || request !== 'launch') {
        out.push({
          name,
          config: null,
          unsupported: 'Only Chrome launch configurations with a url are supported',
        });
        continue;
      }
      out.push({
        name,
        config: {
          type: 'chrome',
          request: 'launch',
          name,
          url,
          webRoot: sub(raw.webRoot) ?? ctx.workspaceFolder,
        },
      });
    } else if (type === 'java') {
      out.push({ name, config: null, unsupported: 'Java: run it with Zoho Services → Debug' });
    } else {
      out.push({ name, config: null, unsupported: `${type || 'This type'} is not supported` });
    }
  }
  return out;
}

const JS_FILE = /\.(c|m)?(j|t)s$/i;

/** Whether a file can be debugged with Node (TypeScript through Node's type stripping). */
export const isNodeScript = (file: string | null) =>
  !!file && JS_FILE.test(file) && !/\.d\.ts$/i.test(file);
