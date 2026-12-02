import { expect, test } from '@playwright/test';
import { connectToDemoDatabase, mysqlConfigured } from './helpers';

test.skip(!mysqlConfigured, 'Dev MySQL is not set up. Run: npm run db:init');

test.describe('typed SQL', () => {
  test('runs a typed SELECT and a confirmed UPDATE against MySQL', async ({ page }) => {
    await connectToDemoDatabase(page, 'SQL');
    await page.goto('/query');
    await page.getByRole('radio', { name: 'SQL' }).click();

    const editor = page.getByRole('textbox', { name: 'SQL statement' });
    await editor.fill('SELECT contact_id, first_name FROM ContactDetails ORDER BY contact_id;');
    await editor.press('ControlOrMeta+Enter');
    const results = page.getByRole('region', { name: 'Results' });
    await expect(results.getByRole('cell', { name: 'Asha' })).toBeVisible();

    // A no-op UPDATE: confirmed first, then MySQL reports 1 matched, 0 changed.
    await editor.fill('UPDATE ContactDetails SET first_name = first_name WHERE contact_id = 1');
    await page.getByRole('button', { name: /^Run/ }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Run this UPDATE statement?');
    await dialog.getByRole('button', { name: 'Run UPDATE' }).click();
    await expect(results).toContainText('1 row updated (0 actually changed)');
    await expect(results).toContainText('Rows matched: 1');
  });
});
