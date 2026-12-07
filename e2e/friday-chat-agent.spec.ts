import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// The chat sends the message, with the selection and the file added as context (full
// path and the code), to the coding agent CLI (a stand-in here, see playwright.config).
// What the agent changes shows in the editor, each change with its own Keep and Undo.

const ORIGINAL = 'alpha one\nbeta two\ngamma three\n';

async function openFolder(page: Page, dir: string): Promise<string> {
  const added = await page.request.post('/api/git/repos', { data: { path: dir } });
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
  return repo.id;
}

test('selection and file as context, then keep one change and undo another', async ({ page }) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-agent-')));
  const file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, ORIGINAL);
  let repoId: string | undefined;
  try {
    repoId = await openFolder(page, dir);
    await page.goto('/friday/explorer');
    const tree = page.getByRole('tree', { name: 'Files' });
    await tree.getByRole('button', { name: 'notes.txt', exact: true }).click();
    const editor = page.getByTestId('friday-editor');
    const content = editor.locator('.cm-content');
    await expect(content).toContainText('beta two');

    // Select line 2 and use the button over the selection.
    await content.getByText('beta two').click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.getByRole('button', { name: 'Add the selection to the chat' }).click();

    const chat = page
      .locator('[data-dock-panel]')
      .filter({ has: page.getByLabel('Message the agent') });
    await expect(chat).toBeVisible();
    const context = chat.getByRole('list', { name: 'Context', exact: true });
    await expect(context.getByRole('listitem')).toHaveText(['notes.txt:2']);
    // The open file, with one click.
    await chat.getByRole('button', { name: 'Add the current file' }).click();
    await expect(context.getByRole('listitem')).toHaveText(['notes.txt:2', 'notes.txt']);
    await expect(chat.getByRole('button', { name: 'Add the current file' })).toHaveCount(0);

    const input = chat.getByLabel('Message the agent');
    await input.fill('Please tidy this up\nEDIT notes.txt');
    await input.press('Enter');

    // The user's message shows what went with it; the composer is empty again.
    await expect(chat.getByRole('list', { name: 'Sent context' })).toContainText('notes.txt:2');
    await expect(context).toHaveCount(0);
    // The agent got the full paths and the selected code.
    await expect(chat).toContainText('PROMPT-ECHO');
    await expect(chat).toContainText(`Selection from ${file}, line 2:`);
    await expect(chat).toContainText(`File: ${file}`);
    await expect(chat.locator('pre code').filter({ hasText: /^beta two$/ })).toHaveCount(1);

    // Two changes, in the editor and in the chat's list.
    const review = chat.getByRole('region', { name: 'Changes to review' });
    await expect(review).toContainText('2 changes in 1 file');
    await expect(content).toContainText('ALPHA ONE');
    await expect(content).toContainText('added by the agent');
    const groups = editor.getByRole('group', { name: 'Agent change' });
    await expect(groups).toHaveCount(2);
    await expect(editor.getByLabel('Removed lines')).toContainText('alpha one');
    await expect(editor.locator('.cm-chat-added')).toHaveCount(2);

    // Keep the first (in the editor), undo the second (in the chat list).
    await groups.first().getByRole('button', { name: 'Keep this change' }).click();
    await expect(groups).toHaveCount(1);
    await expect(review).toContainText('1 change in 1 file');
    await review.getByRole('button', { name: 'Show the changes in notes.txt' }).click();
    await review
      .getByRole('group', { name: /Change at line/ })
      .getByRole('button', { name: 'Undo' })
      .click();

    await expect(review).toHaveCount(0);
    await expect(groups).toHaveCount(0);
    await expect
      .poll(() => fs.readFileSync(file, 'utf8'))
      .toBe('ALPHA ONE\nbeta two\ngamma three\n');
    await expect(content).not.toContainText('added by the agent');
    await expect(content).toContainText('ALPHA ONE');
    await page.screenshot({ path: 'test-results/friday-chat-agent.png' });
  } finally {
    if (repoId) await page.request.delete(`/api/git/repos/${repoId}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unsaved file is saved before sending; its changes show in the editor; undo all', async ({
  page,
}) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-agent-')));
  const file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, ORIGINAL);
  let repoId: string | undefined;
  try {
    repoId = await openFolder(page, dir);
    await page.goto('/friday/explorer');
    await page
      .getByRole('tree', { name: 'Files' })
      .getByRole('button', { name: 'notes.txt', exact: true })
      .click();
    const content = page.getByTestId('friday-editor').locator('.cm-content');
    await content.getByText('gamma three').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' (not saved)');

    // From the editor's "⋯" menu.
    await page.getByRole('button', { name: 'Editor features' }).click();
    await page.getByRole('menuitem', { name: 'Add this file to the chat' }).click();
    const chat = page
      .locator('[data-dock-panel]')
      .filter({ has: page.getByLabel('Message the agent') });
    await expect(chat.getByRole('list', { name: 'Context', exact: true })).toContainText(
      'notes.txt',
    );
    const input = chat.getByLabel('Message the agent');
    await input.fill('Look at it\nEDIT notes.txt\nCREATE src/new.txt');
    await input.press('Enter');
    const saved = ORIGINAL.replace('gamma three', 'gamma three (not saved)');
    // Saved first: the agent works on what the editor showed.
    await expect(chat).toContainText('PROMPT-ECHO');
    await expect(chat).not.toContainText('It has unsaved changes in the editor');
    await expect(page.getByRole('tab', { name: /notes\.txt.*unsaved/ })).toHaveCount(0);

    const review = chat.getByRole('region', { name: 'Changes to review' });
    await expect(review).toContainText('in 2 files');
    expect(fs.existsSync(path.join(dir, 'src/new.txt'))).toBe(true);
    // The editor reloaded the agent's text and marks both changes.
    await expect(content).toContainText('ALPHA ONE');
    await expect(content).toContainText('gamma three (not saved)');
    await expect(
      page.getByTestId('friday-editor').getByRole('group', { name: 'Agent change' }),
    ).toHaveCount(2);

    await review.getByRole('button', { name: 'Undo all' }).click();
    await expect(review).toHaveCount(0);
    await expect.poll(() => fs.existsSync(path.join(dir, 'src/new.txt'))).toBe(false);
    await expect.poll(() => fs.readFileSync(file, 'utf8')).toBe(saved);
    await expect(content).toContainText('alpha one');
    await expect(content).not.toContainText('added by the agent');
  } finally {
    if (repoId) await page.request.delete(`/api/git/repos/${repoId}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
