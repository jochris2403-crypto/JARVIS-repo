import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// Uninstalling a Zoho Services project from F.R.I.D.A.Y.: its deployment and the
// extension's data go to the Trash, STARK forgets it, the source stays unless chosen.
// The server runs with a fixture home and Trash (playwright.config.ts), never ~.

const HOME = path.join(fs.realpathSync(os.tmpdir()), 'stark-e2e-home');
const TRASH = path.join(HOME, '.Trash');

test('uninstalls a Zoho project: deployment and data to the Trash, source kept', async ({
  page,
}) => {
  const ws = path.join(HOME, 'VsCode-ZohoServices');
  const project = path.join(ws, 'DemoUninstall');
  const deploy = path.join(ws, 'deployment', 'DemoUninstall');
  const meta = path.join(HOME, '.extensions', 'zoho-services', 'DemoUninstall');
  fs.mkdirSync(path.join(project, '.zcode'), { recursive: true });
  fs.writeFileSync(
    path.join(project, '.zcode', 'zohoprojectconf.json'),
    JSON.stringify({
      'ZIDE.DEPLOY_PATH': deploy,
      'ZIDE.REPO_NAME': 'DemoUninstall',
      'ZIDE.SCHEMA_NAME': 'jbossdb',
    }),
  );
  fs.writeFileSync(path.join(project, 'README.md'), '# Demo\n');
  fs.mkdirSync(path.join(deploy, 'AdventNet', 'Sas'), { recursive: true });
  fs.mkdirSync(meta, { recursive: true });

  const added = await page.request.post('/api/git/repos', { data: { path: project } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  const repo = (await added.json()) as { id: string };

  await page.addInitScript((id) => {
    if (sessionStorage.getItem('e2e.seeded')) return;
    sessionStorage.setItem('e2e.seeded', '1');
    localStorage.setItem(
      'stark.edith',
      JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
    );
  }, repo.id);
  await page.goto('/friday/zoho');

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  const list = page.getByRole('list', { name: 'Zoho projects' });
  await expect(list.getByText('DemoUninstall', { exact: true })).toBeVisible();
  await list.getByRole('button', { name: 'Uninstall DemoUninstall' }).click();

  const dialog = page.getByRole('dialog', { name: 'Uninstall DemoUninstall' });
  await expect(dialog.getByText('Deployment', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Zoho Services data')).toBeVisible();
  await expect(dialog.getByText(/schema “jbossdb” is left in place/)).toBeVisible();
  // The source folder is offered but not chosen.
  const source = dialog.getByRole('checkbox', { name: /Project folder/ });
  await expect(source).not.toBeChecked();
  const answer = page.waitForResponse(
    (r) => r.url().includes('/api/zoho/uninstall') && r.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Uninstall' }).click();
  const result = (await (await answer).json()) as { failed: unknown[]; done: { id: string }[] };
  expect(result.failed).toEqual([]);
  await expect(dialog).toBeHidden();
  await expect(page.getByText('DemoUninstall uninstalled')).toBeVisible();

  expect(fs.existsSync(deploy)).toBe(false);
  expect(fs.existsSync(meta)).toBe(false);
  expect(fs.existsSync(path.join(TRASH, 'DemoUninstall'))).toBe(true);
  expect(fs.existsSync(path.join(project, 'README.md'))).toBe(true);
  const repos = (await (await page.request.get('/api/git/repos')).json()) as { id: string }[];
  expect(repos.some((r) => r.id === repo.id)).toBe(false);
});
