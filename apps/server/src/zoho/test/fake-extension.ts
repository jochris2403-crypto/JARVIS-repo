import fs from 'node:fs';
import path from 'node:path';

/**
 * Writes a tiny stand-in for the Zoho Services extension: same id and layout, a
 * `zcode`-based activation that registers a menu, a command, a form, a tree and a task.
 */
export function writeFakeExtension(root: string, version = '9.9.9'): string {
  const dir = path.join(root, `zohocode.zoho-services-${version}`);
  fs.mkdirSync(path.join(dir, 'out', 'zcode'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'out', 'utils'), { recursive: true });
  // Shaped like the real extension's compiled constants: a plain `exports.X = …` per value.
  fs.writeFileSync(
    path.join(dir, 'out', 'utils', 'constant_util.js'),
    `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ZS_WORKSPACE_DIR = void 0;
const path_1 = require("path");
exports.ZS_WORKSPACE_DIR = path_1.join(${JSON.stringify(path.join(root, 'own-projects'))});
exports.DEFAULT_DEPLOYMENT_FOLDER = path_1.join(exports.ZS_WORKSPACE_DIR, 'deployment');
`,
  );
  fs.writeFileSync(
    path.join(dir, 'img', 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'zoho-services',
      publisher: 'zohocode',
      displayName: 'Zoho Services',
      version,
      main: './out/extension.js',
      contributes: {
        viewsContainers: {
          activitybar: [{ id: 'zohoservices', title: 'Zoho Services', icon: 'img/icon.svg' }],
        },
        views: {
          zohoservices: [
            { id: 'zohoservicesView', name: 'Zoho Services' },
            { id: 'deploymentView', name: 'Deployment Viewer' },
          ],
        },
        commands: [{ command: 'fake.hello', title: 'Say Hello', category: 'Zoho Services' }],
        menus: {
          'view/item/context': [
            {
              command: 'fake.nodeCommand',
              when: 'view == deploymentView && viewItem == Context:File',
            },
          ],
        },
        configuration: {
          properties: {
            'zohoservices.user.email': { type: 'string', default: '', description: 'Email' },
          },
        },
      },
    }),
  );
  // The real zcode adapter, which must never be loaded by F.R.I.D.A.Y.
  fs.writeFileSync(
    path.join(dir, 'out', 'zcode', 'index.js'),
    "throw new Error('the VS Code adapter was loaded');\n",
  );
  fs.writeFileSync(
    path.join(dir, 'out', 'extension.js'),
    "throw new Error('extension.js was loaded');\n",
  );
  fs.writeFileSync(
    path.join(dir, 'out', 'helper.js'),
    `const vscode = require('vscode');
exports.pick = () => vscode.window.showQuickPick([{ label: 'one' }, { label: 'two' }], { placeHolder: 'Pick' });
`,
  );
  fs.writeFileSync(
    path.join(dir, 'out', 'extn_starter.js'),
    `const zcode = require('./zcode');
const helper = require('./helper');
const constant_util_1 = require('./utils/constant_util');
const log = zcode.workbench.createLogChannel('Zoho Services');
exports.activate = async function () {
  log.log('activating with ' + zcode.workspace.projects.length + ' projects');
  zcode.commands.registerCommand('fake.hello', () => zcode.workbench.showInformationMessage('hello'));
  zcode.commands.registerCommand('fake.pick', async () => {
    const picked = await helper.pick();
    zcode.workbench.showInformationMessage('picked ' + (picked ? picked.label : 'nothing'));
  });
  zcode.commands.registerCommand('fake.alert', async () => {
    const answer = await zcode.workbench.showAlertDialog({ title: 'Sure?', message: 'Really', actions: [{ id: 1, label: 'Yes', type: 'submit' }, { id: 2, label: 'No', type: 'cancel' }] });
    zcode.workbench.showInformationMessage('answer ' + answer);
  });
  zcode.commands.registerCommand('fake.form', () => {
    const dialog = zcode.workbench.createFormDialog({
      title: 'Form',
      inputs: [
        { id: 'name', label: 'Name', type: zcode.FormInputType.TEXT_FIELD, validation: (v) => (v ? '' : 'Required') },
        { id: 'ok', label: 'OK?', type: zcode.FormInputType.CHECK_BOX },
      ],
      actions: [{ id: 'go', label: 'Go', type: zcode.FormActionType.SUBMIT, action: (data) => {
        const name = data.find((f) => f.id === 'name').value;
        const ok = data.find((f) => f.id === 'ok').value;
        zcode.workbench.showInformationMessage('submitted ' + name + ' ' + ok);
        dialog.dispose();
      } }],
    });
    dialog.show();
  });
  zcode.commands.registerCommand('fake.where', () => zcode.workbench.showInformationMessage('clone into ' + require('path').join(constant_util_1.ZS_WORKSPACE_DIR, 'Proj') + ' deploy ' + constant_util_1.DEFAULT_DEPLOYMENT_FOLDER));
  zcode.commands.registerCommand('fake.leak', () => {
    log.log('fatal: could not read from https://ada:s3cret@repo.example/x.git');
    console.error('Error during clone operation: https://ada:s3cret@repo.example/x.git');
  });
  zcode.commands.registerCommand('fake.nodeCommand', (node) => zcode.workbench.showInformationMessage('node ' + node.id));
  zcode.commands.registerCommand('fake.task', async () => {
    zcode.terminal.registerTasks('/tmp', [{ label: 'Echo', command: 'echo hi && exit 3', projectPath: '/tmp' }]);
    const [task] = await zcode.terminal.fetchTasks('/tmp');
    try { await zcode.terminal.executeTaskAndWait(task); } catch (e) { zcode.workbench.showErrorMessage(e.message); }
  });
  zcode.commands.registerCommand('fake.setting', async () => {
    await zcode.settings.setValue('zohoservices.user.email', 'a@b.c', zcode.SettingsScope.User);
    zcode.workbench.showInformationMessage('email ' + zcode.user.email);
  });
  zcode.workbench.registerMenus('titlebar', [{ label: 'Zoho Services', subMenus: [
    { label: 'Hello', command: 'fake.hello', group: '2' },
    { label: 'First', command: 'fake.hello', group: '1' },
  ] }]);
  zcode.workbench.createTreeviewPanel({ id: 'deploymentView', label: 'Deployment Viewer' }, {
    getChildren: async (parent) => parent ? [{ id: parent + '/leaf', label: 'Leaf', hasChildren: false, contextValue: 'Context:File' }] : [{ id: 'root', label: 'Root', hasChildren: true }],
  });
};
`,
  );
  return dir;
}
