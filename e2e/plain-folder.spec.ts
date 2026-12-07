import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// F.R.I.D.A.Y. opens a plain folder without running git init; E.D.I.T.H. says Git is
// not initialised there, offers the repository inside it, and keeps its own choice:
// FRIDAY stays on the plain folder.

test('a plain folder in FRIDAY, a repository inside it in EDITH, no .git created', async ({
  page,
}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-folder-'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'first line\n');
  const inner = path.join(dir, 'Contacts');
  fs.mkdirSync(inner);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: inner });
  let repoId: string | undefined;
  let innerId: string | undefined;
  try {
    const errors: string[] = [];
    page.on('response', (r) => {
      if (r.url().includes('/api/git/') && r.status() >= 400)
        errors.push(`${r.status()} ${r.url()}`);
    });

    const added = await page.request.post('/api/git/repos', { data: { path: dir } });
    expect(added.status(), await added.text()).toBeLessThan(300);
    const repo = (await added.json()) as { id: string; git: boolean };
    repoId = repo.id;
    expect(repo.git).toBe(false);

    // Before the app loads, so its own first save cannot overwrite the choice.
    // Once, before the app loads: both modules start on the plain folder.
    await page.addInitScript((id) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
    }, repo.id);
    await page.goto('/friday/explorer');

    const tree = page.getByRole('tree', { name: 'Files' });
    await expect(tree).toBeVisible();
    await expect(page.getByText('No Git').first()).toBeVisible();
    await tree.getByRole('button', { name: 'notes.txt', exact: true }).click();
    const content = page.getByTestId('friday-editor').locator('.cm-content');
    await expect(content).toContainText('first line');
    await content.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('second line');
    await page.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(() => fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'))
      .toContain('second line');

    const modules = page.getByRole('navigation', { name: 'Modules' });
    await modules.getByRole('link', { name: /EDITH/ }).click();
    await expect(page.getByText('Git not initialized')).toBeVisible();
    await expect(page.getByRole('button', { name: /init/i })).toHaveCount(0);
    const added2 = page.waitForResponse(
      (r) => r.url().endsWith('/api/git/repos') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Open Contacts' }).click();
    innerId = ((await (await added2).json()) as { id: string }).id;
    await expect(page.getByText('Git not initialized')).toHaveCount(0);
    await expect(page.getByRole('banner').getByText('Contacts').first()).toBeVisible();

    // FRIDAY kept its own folder.
    await modules.getByRole('link', { name: /FRIDAY/ }).click();
    await expect(page.getByText('No Git').first()).toBeVisible();
    await expect(tree.getByRole('button', { name: 'notes.txt', exact: true })).toBeVisible();
    // And EDITH its repository.
    await modules.getByRole('link', { name: /EDITH/ }).click();
    await expect(page.getByText('Git not initialized')).toHaveCount(0);

    expect(errors).toEqual([]);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
    // EDITH's own repository is a real one; the plain folder still has no Git.
    expect(fs.existsSync(path.join(inner, '.git'))).toBe(true);
  } finally {
    if (repoId) await page.request.delete(`/api/git/repos/${repoId}`);
    if (innerId) await page.request.delete(`/api/git/repos/${innerId}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
