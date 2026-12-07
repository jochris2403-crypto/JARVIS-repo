import path from 'node:path';
import type { ZohoAlert } from '@jarvis/shared';
import type { SettingsScope } from '../settings-files.js';
import type { HostState } from './host-state.js';
import {
  ConfigurationTarget,
  Diagnostic,
  DiagnosticSeverity,
  Disposable,
  EventEmitter,
  Position,
  Range,
  RelativePattern,
  Uri,
} from './primitives.js';
import type { ZcodeRuntime } from './zcode-api.js';

/**
 * The slice of the `vscode` module that four files of the extension call directly
 * (project picker, prerequisites, JDK lookup, Java settings sync), backed by F.R.I.D.A.Y.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- the extension's objects are untyped JavaScript */
type Any = any;

function isOptions(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && !('title' in (value as object));
}

export function createVscodeStub(state: HostState, zcode: ZcodeRuntime): Record<string, unknown> {
  const message =
    (type: ZohoAlert['type']) =>
    async (text: unknown, ...rest: Any[]): Promise<Any> => {
      const options = isOptions(rest[0]) ? rest.shift() : undefined;
      const items = rest.filter((item) => item !== undefined);
      if (items.length === 0 && !options?.modal) {
        state.ui({ t: 'notify', level: type, message: String(text) });
        return undefined;
      }
      const labels = items.map((item) => (typeof item === 'string' ? item : String(item.title)));
      const answer = await state.rpc.request<string | null>('ui.alert', {
        title: options?.detail ? String(text) : '',
        message: options?.detail ? String(options.detail) : String(text),
        type,
        modal: Boolean(options?.modal),
        actions: labels.map((label, index) => ({ id: String(index), label, type: 'secondary' })),
      } satisfies Omit<ZohoAlert, 'id'>);
      return answer === null || answer === undefined ? undefined : items[Number(answer)];
    };

  const folderOf = (scope: Any): string | undefined => {
    if (!scope) return undefined;
    const uri: Uri | undefined = scope instanceof Uri ? scope : scope.uri;
    if (!uri) return undefined;
    return state.projectOf(uri.fsPath);
  };

  const targetScope = (target: Any): SettingsScope => {
    if (target === true || target === ConfigurationTarget.Global) return 'user';
    if (target === ConfigurationTarget.WorkspaceFolder) return 'project';
    return 'workspace';
  };

  const getConfiguration = (section?: string, scope?: Any) => {
    const project = folderOf(scope);
    const full = (key: string) => (section ? `${section}.${key}` : key);
    return {
      get: (key: string, fallback?: unknown) => {
        const value = state.settings.get(full(key), project);
        return value === undefined ? fallback : value;
      },
      has: (key: string) => state.settings.get(full(key), project) !== undefined,
      inspect: (key: string) => ({ key: full(key), ...state.settings.inspect(full(key), project) }),
      update: async (key: string, value: unknown, target?: Any) => {
        const scopeName = targetScope(target);
        if (scopeName === 'project' && !project) {
          throw new Error(`Unable to write ${full(key)}: no project folder`);
        }
        state.writeSetting(
          scopeName,
          full(key),
          value,
          scopeName === 'project' ? project : undefined,
        );
      },
    };
  };

  const folders = () =>
    state.projects.map((p, index) => ({ uri: Uri.file(p), name: path.basename(p), index }));

  const knownExtension = (id: string) => {
    const lower = id.toLowerCase();
    if (lower === state.init.extensionId.toLowerCase()) {
      return {
        id,
        isActive: true,
        activate: async () => ({}),
        exports: {},
        packageJSON: { version: state.init.extensionVersion },
      };
    }
    if (!state.init.java) return undefined;
    if (
      [
        'redhat.java',
        'vscjava.vscode-java-debug',
        'vscjava.vscode-java-dependency',
        'vscjava.vscode-java-pack',
      ].includes(lower)
    ) {
      const exports = { serverMode: 'Standard', apiVersion: '0.13' };
      return {
        id,
        isActive: true,
        activate: async () => exports,
        exports,
        packageJSON: { version: '' },
      };
    }
    return undefined;
  };

  return {
    Uri,
    Disposable,
    EventEmitter,
    Position,
    Range,
    Diagnostic,
    DiagnosticSeverity,
    ConfigurationTarget,
    RelativePattern,
    UIKind: { Desktop: 1, Web: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    env: { uiKind: 1, language: 'en', appName: 'F.R.I.D.A.Y.' },
    version: '1.99.0',

    window: {
      showInformationMessage: message('info'),
      showWarningMessage: message('warning'),
      showErrorMessage: message('error'),
      showQuickPick: async (items: Any, options?: Any) => {
        const list: Any[] = await items;
        const normalized = list.map((item) =>
          typeof item === 'string'
            ? { label: item }
            : {
                label: String(item.label ?? ''),
                ...(item.description ? { description: String(item.description) } : {}),
                ...(item.detail ? { detail: String(item.detail) } : {}),
              },
        );
        const index = await state.rpc.request<number | null>('ui.quickPick', {
          placeholder: String(options?.placeHolder ?? ''),
          items: normalized,
          matchOnDescription: Boolean(options?.matchOnDescription),
        });
        return index === null || index === undefined ? undefined : list[index];
      },
      showInputBox: async (options?: Any) => {
        const value = await state.rpc.request<string | null>('ui.inputBox', {
          prompt: String(options?.prompt ?? ''),
          placeholder: String(options?.placeHolder ?? ''),
          value: String(options?.value ?? ''),
          password: Boolean(options?.password),
        });
        return value === null ? undefined : value;
      },
      createOutputChannel: (name: string) => ({
        name,
        append: (text: unknown) => state.ui({ t: 'log', channel: name, lines: [String(text)] }),
        appendLine: (text: unknown) => state.ui({ t: 'log', channel: name, lines: [String(text)] }),
        show: () => state.ui({ t: 'showChannel', channel: name }),
        clear: () => undefined,
        hide: () => undefined,
        dispose: () => undefined,
      }),
      get activeTextEditor() {
        return zcode.documents.active()?.document ? zcode.documents.active() : undefined;
      },
    },

    commands: {
      executeCommand: (id: string, ...args: unknown[]) => zcode.commands.run(id, args),
      registerCommand: (id: string, handler: (...args: Any[]) => unknown) =>
        zcode.commands.register(id, handler),
    },

    workspace: {
      getConfiguration,
      get workspaceFolders() {
        const list = folders();
        return list.length > 0 ? list : undefined;
      },
      workspaceFile: undefined,
      getWorkspaceFolder: (uri: Uri) => {
        const project = state.projectOf(uri.fsPath);
        return project ? folders().find((f) => path.resolve(f.uri.fsPath) === project) : undefined;
      },
      onDidChangeWorkspaceFolders: (
        listener: (event: { added: Uri[]; removed: Uri[] }) => unknown,
      ) =>
        state.foldersChanged.event((event) =>
          listener({
            added: event.added.map((uri) => ({ uri, name: path.basename(uri.fsPath) })) as Any,
            removed: event.removed.map((uri) => ({ uri, name: path.basename(uri.fsPath) })) as Any,
          }),
        ),
      onDidChangeConfiguration: (
        listener: (event: { affectsConfiguration(section: string): boolean }) => unknown,
      ) =>
        state.settingsChanged.event((change) =>
          listener({
            affectsConfiguration: (section: string) =>
              change.key === section || change.key.startsWith(`${section}.`),
          }),
        ),
      updateWorkspaceFolders: (_start: number, _deleteCount: number, ...added: { uri: Uri }[]) => {
        for (const folder of added) {
          void state.rpc
            .request('project.create', { path: folder.uri.fsPath })
            .catch((error: unknown) =>
              console.warn('Zoho Services: could not add the project:', error),
            );
        }
        return true;
      },
    },

    extensions: {
      getExtension: knownExtension,
      get all() {
        return [
          state.init.extensionId,
          ...(state.init.java ? ['redhat.java', 'vscjava.vscode-java-debug'] : []),
        ]
          .map((id) => knownExtension(id))
          .filter(Boolean);
      },
    },
  };
}
