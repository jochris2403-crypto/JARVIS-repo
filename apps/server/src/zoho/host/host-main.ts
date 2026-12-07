import fs from 'node:fs';
import { createRequire, Module } from 'node:module';
import path from 'node:path';
import { format } from 'node:util';
import { Rpc } from '../rpc.js';
import { HostState, type HostInit } from './host-state.js';
import { Uri } from './primitives.js';
import { redirectProjectFolder } from './project-folder.js';
import { createVscodeStub } from './vscode-stub.js';
import { createZcode } from './zcode-api.js';

/**
 * The Zoho Services extension host: a child process of the STARK server that loads the
 * installed Zoho Services extension and runs its activation, with F.R.I.D.A.Y.'s `zcode`
 * (and a small `vscode`) in place of VS Code's. Like VS Code's extension host, a failure
 * in the extension cannot take the editor down.
 */

if (!process.send) {
  console.error('The Zoho Services host must be started by the STARK server.');
  process.exit(1);
}

const send = process.send.bind(process);
const rpc = new Rpc({
  send: (message) => send(message as never),
  onMessage: (listener) => process.on('message', listener),
});

// Everything the extension prints goes to the "Extension Host" output channel.
const forward =
  (level: 'info' | 'warn' | 'error') =>
  (...args: unknown[]) =>
    rpc.notify('host.log', { level, text: format(...args) });
/* eslint-disable no-console -- the extension's console goes to the Extension Host output */
console.log = forward('info');
console.info = forward('info');
console.debug = forward('info');
console.warn = forward('warn');
console.error = forward('error');
/* eslint-enable no-console */
/** A line in the Extension Host output channel. */
const info = (text: string) => rpc.notify('host.log', { level: 'info', text });
process.on('uncaughtException', (error) =>
  console.error('Uncaught exception in Zoho Services:', error),
);
process.on('unhandledRejection', (error) =>
  console.error('Unhandled rejection in Zoho Services:', error),
);
process.on('disconnect', () => process.exit(0));

const init = JSON.parse(process.env.ZOHO_HOST_INIT ?? '{}') as HostInit;
const state = new HostState(init, rpc);
// Real path: require() resolves symlinks (and /var → /private/var), and the cache is keyed by it.
const outDir = fs.realpathSync(path.join(init.extensionPath, 'out'));

const javaCommand = (id: string, args: unknown[]) =>
  rpc.request('java.command', { command: id, args });

const runtime = createZcode(state, (id, args) => {
  if (id === 'terminal.new') {
    const options = (args[0] ?? {}) as { title?: string; rootURI?: unknown };
    const cwd = options.rootURI instanceof Uri ? options.rootURI.fsPath : options.rootURI;
    return rpc.request('terminal.new', {
      title: options.title ?? 'Zoho Services',
      cwd: cwd ? String(cwd) : null,
    });
  }
  if (id === 'workbench.action.reloadWindow') {
    rpc.notify('host.reload');
    return Promise.resolve(undefined);
  }
  if (id === 'vscode.open') {
    const target = args[0] instanceof Uri ? args[0].fsPath : String(args[0] ?? '');
    if (target) state.ui({ t: 'openFile', path: target });
    return Promise.resolve(undefined);
  }
  if (id.startsWith('java.') || id.startsWith('vscode.java.')) return javaCommand(id, args);
  // Installing / disabling VS Code extensions has no meaning here.
  if (id.startsWith('workbench.extensions.') || id === 'setContext')
    return Promise.resolve(undefined);
  return undefined;
});
const vscode = createVscodeStub(state, runtime);

// The extension's `require('../zcode')` gets F.R.I.D.A.Y.'s zcode; `require('vscode')` the stub.
type ModuleInternals = typeof Module & {
  _cache: Record<string, unknown>;
  _resolveFilename: (request: string, ...rest: unknown[]) => string;
};
const internals = Module as ModuleInternals;
function cacheModule(id: string, exports: unknown) {
  const mod = new Module(id);
  mod.filename = id;
  mod.loaded = true;
  mod.exports = exports;
  internals._cache[id] = mod;
}
const ZCODE_ID = path.join(outDir, 'zcode', 'index.js');
const VSCODE_ID = path.join(outDir, '__friday_vscode__.js');
cacheModule(ZCODE_ID, runtime.api);
cacheModule(VSCODE_ID, vscode);
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === 'vscode') return VSCODE_ID;
  return resolveFilename.call(this, request, ...rest);
};

// ── Requests from the server ────────────────────────────────────────────────

const treeNode = (view: string, id: string) => runtime.trees.get(view)?.node(id);

rpc.handle<{ command: string; node?: { view: string; id: string } }, unknown>(
  'command',
  async ({ command, node }) => {
    const args = node ? [treeNode(node.view, node.id)].filter((n) => n !== undefined) : [];
    await runtime.commands.execute(command, ...args);
    return null;
  },
);
rpc.handle<{ id: string }, unknown>('menuInvoke', async ({ id }) => {
  const item = runtime.menu.item(id);
  if (!item?.command) return null;
  await runtime.commands.execute(
    String(item.command),
    ...((item.commandArguments as unknown[]) ?? []),
  );
  return null;
});
rpc.handle<{ view: string; parent: string }, unknown>('treeChildren', async ({ view, parent }) => {
  const tree = runtime.trees.get(view);
  if (!tree) return [];
  return tree.children(parent);
});
rpc.handle<{ view: string; id: string }, unknown>('treeInvoke', async ({ view, id }) => {
  const node = treeNode(view, id);
  const command = node?.command;
  if (!command?.command) return null;
  await runtime.commands.execute(
    String(command.command),
    ...((command.arguments as unknown[]) ?? []),
  );
  return null;
});
rpc.handle<{ view: string; id: string; expanded: boolean }, unknown>(
  'treeToggle',
  ({ view, id, expanded }) => {
    runtime.trees.get(view)?.toggled(id, expanded);
    return null;
  },
);
rpc.handle<{ view: string; text: string }, unknown>('treeSearch', async ({ view, text }) => {
  await runtime.trees.get(view)?.setSearch(text);
  return null;
});
rpc.handle<{ id: string; action: string; values: Record<string, string> }, unknown>(
  'formAction',
  async ({ id, action, values }) => {
    await runtime.forms.get(id)?.act(action, values);
    return null;
  },
);
rpc.handle<{ id: string }, unknown>('formDismiss', ({ id }) => {
  runtime.forms.get(id)?.dismissed();
  return null;
});
rpc.handle<{ event: 'open' | 'save' | 'active'; path: string | null }, unknown>(
  'editor',
  ({ event, path: file }) => {
    runtime.documents.event(event, file);
    return null;
  },
);
rpc.handle<{ folder: string | null }, unknown>('cloneFolder', ({ folder }) => {
  if (folder !== state.cloneFolder) {
    state.cloneFolder = folder;
    if (folder)
      info(
        `New Zoho Services projects are cloned into ${folder}, deployments into ${folder}/deployment`,
      );
  }
  return null;
});
rpc.handle<{ projects: string[] }, unknown>('projects', ({ projects }) => {
  state.setProjects(projects);
  return null;
});
rpc.handle<{ key: string; exitCode: number }, unknown>('task.end', ({ key, exitCode }) => {
  runtime.tasks.ended(key, exitCode);
  return null;
});
rpc.handle('tasks', () => runtime.tasks.all());
rpc.handle<{ label: string; projectPath?: string }, unknown>(
  'task.start',
  async ({ label, projectPath }) => {
    const task = runtime.tasks.find(label, projectPath);
    if (!task) throw new Error(`No task named "${label}"`);
    await runtime.tasks.executeTask(task);
    return null;
  },
);
rpc.handle<{ key: string; scope: 'user' | 'workspace' | 'project'; project?: string }, unknown>(
  'settings.changed',
  (change) => {
    state.settingsChanged.fire(change);
    return null;
  },
);
rpc.handle<{ type: string; config: Record<string, unknown> }, unknown>(
  'debug.resolve',
  async ({ type, config }) => {
    const provider = runtime.debugProviders.get(type);
    return (await provider?.resolveDebugConfiguration?.(config)) ?? config;
  },
);
rpc.handle('snapshot', () => {
  runtime.pushMenu();
  runtime.pushTrees();
  for (const form of runtime.forms.values()) state.ui({ t: 'form', form: form.view() });
  return null;
});

// ── Activation (what the extension's VS Code entry point does) ──────────────

async function activate() {
  runtime.commands.register('zohoservices.refreshMenu', () => runtime.pushMenu());
  try {
    const requireFromExtension = createRequire(path.join(outDir, 'extension.js'));
    const starter = requireFromExtension('./extn_starter.js') as { activate(): Promise<void> };
    const ownFolder = redirectProjectFolder(outDir, requireFromExtension, () => state.cloneFolder);
    if (ownFolder) {
      info(
        state.cloneFolder
          ? `New Zoho Services projects are cloned into ${state.cloneFolder}, deployments into ${state.cloneFolder}/deployment`
          : `New Zoho Services projects are cloned into ${ownFolder} (no folder selected in F.R.I.D.A.Y.)`,
      );
    }
    await starter.activate();
    rpc.notify('host.activated', {});
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('Zoho Services activation failed:', error);
    state.ui({
      t: 'notify',
      level: 'error',
      message: `Zoho Services failed to activate: ${detail}`,
    });
    rpc.notify('host.activated', { error: detail });
  }
}

rpc.notify('host.ready', {});
void activate();
