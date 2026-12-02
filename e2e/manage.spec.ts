import { expect, test } from '@playwright/test';
import { connectToDemoDatabase, mysqlConfigured } from './helpers';

test.describe('database management', () => {
  test.skip(!mysqlConfigured, 'needs the dev MySQL instance (npm run db:init)');

  test('creates a throwaway database, then drops it after typing its name', async ({ page }) => {
    await connectToDemoDatabase(page, 'Manage');
    // The dev account may only create databases named jarvis_…; never touches jarvis_demo.
    const name = `jarvis_e2e_manage_${Date.now().toString(36)}`;
    await page.goto('/manage');
    const databases = page.getByRole('list', { name: 'Database list' });
    await expect(databases.getByRole('button', { name: /Use database jarvis_demo/ })).toBeVisible();

    await page.getByRole('button', { name: 'New', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByRole('button', { name: 'Review SQL' }).click();
    await expect(dialog.getByLabel('SQL to run')).toContainText(`CREATE DATABASE \`${name}\``);
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden();
    await expect(databases.getByRole('button', { name: `Use database ${name}` })).toBeVisible();

    await databases.getByRole('button', { name: `Use database ${name}` }).hover();
    await databases.getByRole('button', { name: `Drop database ${name}` }).click();
    const apply = dialog.getByRole('button', { name: /Apply/ });
    await expect(apply).toBeDisabled();
    await dialog.getByLabel(`Type ${name} to confirm`).fill(name);
    await apply.click();
    await expect(dialog).toBeHidden();
    await expect(databases.getByRole('button', { name: `Use database ${name}` })).toBeHidden();
  });

  test('lists the demo objects and links tables to Table Structure', async ({ page }) => {
    await connectToDemoDatabase(page, 'Manage links');
    await page.goto('/manage');
    const objects = page.getByRole('table', { name: 'Database objects' });
    await expect(objects).toBeVisible();
    await objects.getByRole('button', { name: 'Actions for OrderItems' }).click();
    await page.getByRole('menuitem', { name: 'Open structure' }).click();
    await expect(page).toHaveURL(/\/structure\?table=OrderItems$/);
  });
});
