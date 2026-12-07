import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// F.R.I.D.A.Y. marks syntax errors itself (no language server): JSON, XML and the
// languages with a grammar. The marks follow the text as it is edited.

test('syntax errors in JSON, XML and TypeScript, cleared when fixed', async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-errors-'));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{\n  "a": 1,\n  "b" 2\n}\n');
  fs.writeFileSync(path.join(dir, 'web.xml'), '<web-app>\n  <servlet>\n</web-app>\n');
  fs.writeFileSync(path.join(dir, 'app.ts'), 'const total = ;\n');
  let repoId: string | undefined;
  try {
    const added = await page.request.post('/api/git/repos', { data: { path: dir } });
    expect(added.status(), await added.text()).toBeLessThan(300);
    repoId = ((await added.json()) as { id: string }).id;
    await page.addInitScript((id) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: null } }),
      );
    }, repoId);
    await page.goto('/friday/explorer');
    const tree = page.getByRole('tree', { name: 'Files' });
    const editor = page.getByTestId('friday-editor');
    const errors = editor.locator('.cm-lintRange-error');

    for (const file of ['bad.json', 'web.xml', 'app.ts']) {
      await tree.getByRole('button', { name: file, exact: true }).click();
      await expect(errors.first(), file).toBeVisible();
      await expect(editor.locator('.cm-lint-marker-error').first(), file).toBeVisible();
    }

    // Fixing the TypeScript clears its mark.
    const content = editor.locator('.cm-content');
    await content.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('const total = 1;');
    await expect(errors).toHaveCount(0);
  } finally {
    if (repoId) await page.request.delete(`/api/git/repos/${repoId}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
