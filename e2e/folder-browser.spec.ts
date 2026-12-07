import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// Opening an existing project in F.R.I.D.A.Y. by browsing the server's folders instead
// of typing the path: into a folder, up again, Choose, Open.

let root: string;

test.beforeAll(async ({ request }) => {
  await expect
    .poll(async () => (await request.get('/api/health')).status(), { timeout: 30_000 })
    .toBe(200);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-browser-')));
  const app = path.join(root, 'workspace', 'app');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(root, 'workspace', 'notes'));
  fs.writeFileSync(path.join(root, 'workspace', 'readme.txt'), 'not a folder\n');
  execFileSync('git', ['init', '-q'], { cwd: app });
});

test.afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('Open folder: browse to a project, choose it, open it', async ({ page }) => {
  const app = path.join(root, 'workspace', 'app');
  let added: string | undefined;
  try {
    await page.goto('/friday/explorer');
    await page.getByRole('button', { name: 'Add a repository' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Open a folder' });
    // Start from the test folder (typed once); from then on it is remembered.
    await dialog.getByLabel('Folder').fill(path.join(root, 'workspace'));
    await dialog.getByRole('button', { name: 'Browse…' }).click();
    const browser = dialog.getByRole('region', { name: 'Folder browser' });
    const folders = browser.getByRole('list', { name: 'Folders' });
    await expect(browser.getByLabel('Current folder')).toHaveText(path.join(root, 'workspace'));
    // Folders only: the file is not listed.
    await expect(folders.getByRole('listitem')).toHaveCount(2);
    await expect(folders).not.toContainText('readme.txt');

    // Up, then back down by clicking.
    await browser.getByRole('button', { name: 'Parent folder' }).click();
    await expect(browser.getByLabel('Current folder')).toHaveText(root);
    await folders.getByRole('button', { name: 'workspace', exact: true }).click();
    await expect(folders).toContainText('app');
    await page.screenshot({ path: 'test-results/folder-browser.png' });

    await browser.getByRole('button', { name: 'Choose app' }).click({ force: true });
    await expect(browser).toBeHidden();
    await expect(dialog.getByLabel('Folder')).toHaveValue(app);

    // Browse again with the field cleared: it starts where it was last.
    await dialog.getByLabel('Folder').fill('');
    await dialog.getByRole('button', { name: 'Browse…' }).click();
    await expect(browser.getByLabel('Current folder')).toHaveText(path.join(root, 'workspace'));
    await folders.getByRole('button', { name: 'app', exact: true }).click();
    await expect(browser.getByLabel('Current folder')).toHaveText(app);
    await browser.getByRole('button', { name: 'Choose this folder' }).click();
    await expect(dialog.getByLabel('Folder')).toHaveValue(app);

    await dialog.getByRole('button', { name: 'Open folder' }).click();
    await expect(dialog).toBeHidden();
    const repos = (await (await page.request.get('/api/git/repos')).json()) as {
      id: string;
      path: string;
    }[];
    added = repos.find((r) => r.path === app)?.id;
    expect(added).toBeTruthy();
  } finally {
    if (added) await page.request.delete(`/api/git/repos/${added}`);
  }
});
