import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { chooseOption } from './helpers';

// What the module panels in F.R.I.D.A.Y. do: E.D.I.T.H. stages and commits the folder's
// changes, K.A.R.E.N. sends a request.

const API = 'http://127.0.0.1:4320';

function makeRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'module-content-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'E2E Tester');
  fs.writeFileSync(path.join(dir, 'app.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial commit');
  return dir;
}

async function openWith(page: Page, repoId: string, modules: Record<string, boolean>) {
  await page.addInitScript(
    ({ id, modules }) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
      localStorage.setItem(
        'stark.friday.layout',
        JSON.stringify({ version: 3, state: { modules } }),
      );
    },
    { id: repoId, modules },
  );
  await page.goto('/friday/explorer');
}

let dir: string;
let repoId: string;

test.beforeAll(async ({ request }) => {
  await expect
    .poll(async () => (await request.get('/api/health')).status(), { timeout: 30_000 })
    .toBe(200);
  dir = makeRepo();
  const added = await request.post('/api/git/repos', { data: { path: dir } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  repoId = ((await added.json()) as { id: string }).id;
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/git/repos/${repoId}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('E.D.I.T.H. panel: a change, staged, committed, in the recent commits', async ({ page }) => {
  fs.writeFileSync(path.join(dir, 'app.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'fresh\n');
  await openWith(page, repoId, { edith: true });
  const panel = page.locator('[data-dock-panel="edith"]');
  await expect(panel).toContainText('main');
  const changes = panel.getByRole('list', { name: 'Changes' });
  await expect(changes).toContainText('app.txt');
  await expect(changes).toContainText('new.txt');

  // Clicking a change opens it in the editor.
  await changes.getByRole('button', { name: 'app.txt', exact: true }).click();
  await expect(page.getByTestId('friday-editor').locator('.cm-content')).toContainText('two');

  await panel.getByRole('button', { name: 'Stage new.txt' }).click({ force: true });
  await expect(panel.getByRole('list', { name: 'Staged changes' })).toContainText('new.txt');
  await panel.getByLabel('Commit message').fill('Add new.txt from FRIDAY');
  await panel.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(panel.getByRole('list', { name: 'Staged changes' })).toHaveCount(0);
  // Only the staged file went in; app.txt is still changed.
  await expect(changes).toContainText('app.txt');
  await expect(changes).not.toContainText('new.txt');
  await panel.getByRole('button', { name: 'Recent commits' }).click();
  await expect(panel.getByRole('list', { name: 'Recent commits' })).toContainText(
    'Add new.txt from FRIDAY',
  );
  const log = execFileSync('git', ['log', '--format=%s', '-1'], { cwd: dir }).toString();
  expect(log.trim()).toBe('Add new.txt from FRIDAY');
});

test('K.A.R.E.N. panel: send a request and read the response', async ({ page }) => {
  await openWith(page, repoId, { karen: true });
  const panel = page.locator('[data-dock-panel="karen"]');
  await panel.getByLabel('Request URL').fill(`${API}/api/health`);
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.getByLabel('Response status')).toContainText('200', { timeout: 15_000 });
  await expect(panel.getByLabel('Response body')).toContainText('"status"');
  await panel.getByRole('button', { name: 'History' }).click();
  await expect(panel.getByRole('list', { name: 'Request history' })).toContainText('/api/health');
  await page.screenshot({ path: 'test-results/module-panels-karen.png' });
});

test('E.D.I.T.H. panel: a plain folder shows the repository inside it, and commits there', async ({
  page,
}) => {
  // A workspace folder without Git, holding a project that has it.
  const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'module-workspace-')));
  const inner = path.join(outer, 'projects', 'service');
  fs.mkdirSync(inner, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: inner, stdio: 'pipe' });
  git('init', '-q', '-b', 'trunk');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'E2E Tester');
  fs.writeFileSync(path.join(inner, 'svc.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Service start');
  fs.writeFileSync(path.join(inner, 'svc.txt'), 'one\nchanged in the service\n');

  const added = await page.request.post('/api/git/repos', { data: { path: outer } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  const outerId = ((await added.json()) as { id: string }).id;
  let innerId: string | undefined;
  try {
    await openWith(page, outerId, { edith: true });
    const panel = page.locator('[data-dock-panel="edith"]');
    // The nested repository is picked for it, and joins E.D.I.T.H.'s list.
    await expect(panel.getByRole('combobox', { name: 'Repository' })).toContainText(
      'projects/service',
      { timeout: 15_000 },
    );
    await expect(panel.getByLabel('Branch')).toHaveText('trunk');
    const changes = panel.getByRole('list', { name: 'Changes' });
    await expect(changes).toContainText('svc.txt');

    // Its file opens from F.R.I.D.A.Y.'s folder, under the nested path.
    await changes.getByRole('button', { name: 'svc.txt', exact: true }).click();
    await expect(page.getByTestId('friday-editor').locator('.cm-content')).toContainText(
      'changed in the service',
    );

    await panel.getByLabel('Commit message').fill('Service change from FRIDAY');
    await panel.getByRole('button', { name: 'Commit all' }).click();
    await expect(panel.getByText('No changes.')).toBeVisible();
    const log = execFileSync('git', ['log', '--format=%s', '-1'], { cwd: inner }).toString();
    expect(log.trim()).toBe('Service change from FRIDAY');
    // Nothing happened in the outer folder: still no Git there.
    expect(fs.existsSync(path.join(outer, '.git'))).toBe(false);

    const repos = (await (await page.request.get('/api/git/repos')).json()) as {
      id: string;
      path: string;
    }[];
    innerId = repos.find((r) => r.path === inner)?.id;
    expect(innerId).toBeTruthy();

    // Another repository in the list can be picked too.
    await chooseOption(panel.getByRole('combobox', { name: 'Repository' }), {
      label: path.basename(dir),
    });
    await expect(panel.getByLabel('Branch')).toHaveText('main');
  } finally {
    if (innerId) await page.request.delete(`/api/git/repos/${innerId}`);
    await page.request.delete(`/api/git/repos/${outerId}`);
    fs.rmSync(outer, { recursive: true, force: true });
  }
});
