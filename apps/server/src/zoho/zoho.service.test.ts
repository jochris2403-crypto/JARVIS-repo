import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ZohoServerMessage } from '@jarvis/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitService } from '../services/git.service.js';
import { TerminalService } from '../services/terminal.service.js';
import { createLogger } from '../lib/logger.js';
import { writeFakeExtension } from './test/fake-extension.js';
import { ZohoService } from './zoho.service.js';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

function fakeGit(projects: string[]): GitService {
  return {
    listRepos: () =>
      projects.map((p, i) => ({
        id: `repo-${i}`,
        name: path.basename(p),
        path: p,
        available: true,
      })),
    onReposChanged: () => () => {},
    addRepo: async () => {
      throw new Error('not used');
    },
  } as unknown as GitService;
}

describe('ZohoService with a stand-in extension', () => {
  let root: string;
  let service: ZohoService;
  let terminal: TerminalService;
  let messages: ZohoServerMessage[];

  const waitFor = async <T extends ZohoServerMessage>(
    test: (m: ZohoServerMessage) => m is T,
    ms = 15_000,
  ): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const found = messages.find(test);
      if (found) return found;
      if (Date.now() - start > ms)
        throw new Error('timed out; got ' + JSON.stringify(messages.map((m) => m.t)));
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const notified =
    (text: string) =>
    (m: ZohoServerMessage): m is Extract<ZohoServerMessage, { t: 'notify' }> =>
      m.t === 'notify' && m.message === text;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'zoho-test-'));
    const vscodeDir = path.join(root, 'vscode-extensions');
    fs.mkdirSync(vscodeDir);
    writeFakeExtension(vscodeDir);
    terminal = new TerminalService({ enabled: true });
    service = new ZohoService({
      enabled: true,
      dataDir: path.join(root, 'data'),
      git: fakeGit([root]),
      terminal,
      logger: createLogger('error'),
      vscodeExtensionsDir: vscodeDir,
      // The host is TypeScript here; tsx loads it (by absolute path: the host runs in the extension's folder).
      hostExecArgv: ['--conditions=development', '--import', TSX],
    });
    messages = [];
    service.subscribe((m) => messages.push(m));
    await service.configure({ enabled: true });
    await waitFor((m): m is ZohoServerMessage => m.t === 'status' && m.status.activated);
  }, 30_000);

  afterEach(async () => {
    await service.stop();
    terminal.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds the extension, activates it and shows its menu, output and tree', async () => {
    const status = service.status();
    expect(status.extension?.source).toBe('vscode');
    expect(status.extension?.version).toBe('9.9.9');
    const snapshot = service.snapshot();
    expect(snapshot.contributes?.commands[0]?.title).toBe('Say Hello');
    expect(snapshot.contributes?.iconSvg).toContain('<svg');
    // Sorted by group, as the VS Code adapter does.
    expect(snapshot.menu.map((m) => m.label)).toEqual(['First', 'Hello']);
    expect(snapshot.channels['Zoho Services']).toEqual(['activating with 1 projects']);
    expect(snapshot.trees).toEqual([{ id: 'deploymentView', label: 'Deployment Viewer' }]);

    const replies: ZohoServerMessage[] = [];
    await service.handleClient(
      { t: 'treeChildren', req: 'r1', view: 'deploymentView', parent: '' },
      (m) => replies.push(m),
    );
    await service.handleClient(
      { t: 'treeChildren', req: 'r2', view: 'deploymentView', parent: 'root' },
      (m) => replies.push(m),
    );
    expect(replies).toMatchObject([
      { t: 'treeChildren', req: 'r1', nodes: [{ id: 'root', hasChildren: true }] },
      { t: 'treeChildren', req: 'r2', nodes: [{ id: 'root/leaf', contextValue: 'Context:File' }] },
    ]);
    // A context-menu command receives the node object.
    await service.handleClient(
      {
        t: 'command',
        command: 'fake.nodeCommand',
        node: { view: 'deploymentView', id: 'root/leaf' },
      },
      () => {},
    );
    await waitFor(notified('node root/leaf'));
  }, 30_000);

  it('runs menu commands, alerts, quick picks and forms', async () => {
    const menu = service.snapshot().menu;
    await service.handleClient({ t: 'menuInvoke', id: menu[0]!.id }, () => {});
    await waitFor(notified('hello'));

    void service.handleClient({ t: 'command', command: 'fake.alert' }, () => {});
    const alert = await waitFor(
      (m): m is Extract<ZohoServerMessage, { t: 'alert' }> => m.t === 'alert',
    );
    expect(alert.alert.actions.map((a) => a.label)).toEqual(['Yes', 'No']);
    await service.handleClient({ t: 'alertAnswer', id: alert.alert.id, action: '1' }, () => {});
    await waitFor(notified('answer 1'));

    void service.handleClient({ t: 'command', command: 'fake.pick' }, () => {});
    const pick = await waitFor(
      (m): m is Extract<ZohoServerMessage, { t: 'quickPick' }> => m.t === 'quickPick',
    );
    await service.handleClient({ t: 'quickPickAnswer', id: pick.pick.id, index: 1 }, () => {});
    await waitFor(notified('picked two'));

    await service.handleClient({ t: 'command', command: 'fake.form' }, () => {});
    const form = await waitFor(
      (m): m is Extract<ZohoServerMessage, { t: 'form' }> => m.t === 'form',
    );
    expect(form.form.fields.map((f) => f.type)).toEqual(['textfield', 'checkbox']);
    // Validation runs in the extension.
    await service.handleClient(
      { t: 'formAction', id: form.form.id, action: 'go', values: { name: '', ok: 'false' } },
      () => {},
    );
    await waitFor(
      (m): m is ZohoServerMessage => m.t === 'form' && m.form.errors.name === 'Required',
    );
    await service.handleClient(
      { t: 'formAction', id: form.form.id, action: 'go', values: { name: 'Ada', ok: 'true' } },
      () => {},
    );
    await waitFor(notified('submitted Ada true'));
    await waitFor((m): m is ZohoServerMessage => m.t === 'formClosed' && m.id === form.form.id);
    expect(service.snapshot().forms).toEqual([]);
  }, 30_000);

  it('runs a task in a terminal and reports its exit code', async () => {
    await service.handleClient({ t: 'command', command: 'fake.task' }, () => {});
    const opened = await waitFor(
      (m): m is Extract<ZohoServerMessage, { t: 'openTerminal' }> => m.t === 'openTerminal',
    );
    expect(opened.name).toBe('Echo');
    await waitFor(notified('Zoho Services task "Echo" exited with code 3.'));
  }, 30_000);

  it('writes settings where VS Code would and reads them back', async () => {
    await service.handleClient({ t: 'command', command: 'fake.setting' }, () => {});
    await waitFor(notified('email a@b.c'));
    const userFile = JSON.parse(
      fs.readFileSync(path.join(root, 'data', 'zoho-services', 'user-settings.json'), 'utf8'),
    );
    expect(userFile['zohoservices.user.email']).toBe('a@b.c');
    expect(service.snapshot().settings['zohoservices.user.email']).toBe('a@b.c');
  }, 30_000);

  it('clones and deploys new projects in the folder selected in F.R.I.D.A.Y.', async () => {
    const own = path.join(root, 'vscode-extensions', 'own-projects');
    await service.handleClient({ t: 'command', command: 'fake.where' }, () => {});
    await waitFor(
      notified(`clone into ${path.join(own, 'Proj')} deploy ${path.join(own, 'deployment')}`),
    );

    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace);
    await service.handleClient({ t: 'workspace', folder: workspace }, () => {});
    await service.handleClient({ t: 'command', command: 'fake.where' }, () => {});
    // The deployment goes beside the project, in <folder>/deployment.
    await waitFor(
      notified(
        `clone into ${path.join(workspace, 'Proj')} deploy ${path.join(workspace, 'deployment')}`,
      ),
    );

    // A selected Zoho project: new projects go beside it, not inside it.
    const project = path.join(workspace, 'Contacts');
    fs.mkdirSync(path.join(project, '.zcode'), { recursive: true });
    fs.writeFileSync(path.join(project, '.zcode', 'zohoprojectconf.json'), '{}');
    await service.handleClient({ t: 'workspace', folder: project }, () => {});
    expect(service.cloneFolder()).toBe(workspace);

    // A folder that does not exist: back to the extension's own.
    await service.handleClient({ t: 'workspace', folder: path.join(root, 'gone') }, () => {});
    expect(service.cloneFolder()).toBeNull();
  }, 30_000);

  it('keeps output channels in log files, without credentials', async () => {
    await service.handleClient({ t: 'command', command: 'fake.leak' }, () => {});
    const logs = path.join(root, 'data', 'zoho-services', 'logs');
    const read = (name: string) => {
      try {
        return fs.readFileSync(path.join(logs, name), 'utf8');
      } catch {
        return '';
      }
    };
    const start = Date.now();
    while (
      !read('Extension-Host.log').includes('Error during clone') &&
      Date.now() - start < 10_000
    )
      await new Promise((r) => setTimeout(r, 50));
    const output = read('Zoho-Services.log');
    const host = read('Extension-Host.log');
    expect(output).toContain('activating with 1 projects');
    expect(output).toContain('https://***@repo.example/x.git');
    expect(host).toContain('Error during clone operation: https://***@repo.example/x.git');
    expect(output + host).not.toContain('s3cret');
    expect(JSON.stringify(service.snapshot().channels)).not.toContain('s3cret');
  }, 30_000);
});
