import { expect, test } from '@playwright/test';
import { connectToDemoDatabase, mysqlConfigured } from './helpers';

test.describe('databases in the top bar, objects in Schematics', () => {
  test.skip(!mysqlConfigured, 'needs the dev MySQL instance (npm run db:init)');

  test('creates a throwaway database, then drops it after typing its name', async ({ page }) => {
    await connectToDemoDatabase(page, 'Manage');
    // The dev account may only create databases named jarvis_…; never touches jarvis_demo.
    const name = `jarvis_e2e_manage_${Date.now().toString(36)}`;
    await page.getByRole('button', { name: /^Active database/ }).click();
    await page.getByRole('button', { name: 'Manage databases…' }).click();
    const manager = page.getByRole('dialog', { name: 'Manage databases' });
    const databases = manager.getByRole('list', { name: 'Database list' });
    await expect(databases.getByRole('button', { name: /Use database jarvis_demo/ })).toBeVisible();

    await manager.getByRole('button', { name: 'New', exact: true }).click();
    const dialog = page.getByRole('dialog').last();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByRole('button', { name: 'Review SQL' }).click();
    await expect(dialog.getByLabel('SQL to run')).toContainText(`CREATE DATABASE \`${name}\``);
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(databases.getByRole('button', { name: `Use database ${name}` })).toBeVisible();

    await databases.getByRole('button', { name: `Use database ${name}` }).hover();
    await databases.getByRole('button', { name: `Drop database ${name}` }).click();
    const drop = page.getByRole('dialog').last();
    const apply = drop.getByRole('button', { name: /Apply/ });
    await expect(apply).toBeDisabled();
    await drop.getByLabel(`Type ${name} to confirm`).fill(name);
    await apply.click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(databases.getByRole('button', { name: `Use database ${name}` })).toBeHidden();
  });

  test('lists the demo objects and opens a table', async ({ page }) => {
    await connectToDemoDatabase(page, 'Manage links');
    await page.goto('/schema');
    const objects = page.getByRole('table', { name: 'Objects' });
    await expect(objects).toBeVisible();
    await objects.getByRole('button', { name: 'Actions for OrderItems' }).click();
    await page.getByRole('menuitem', { name: 'Open' }).click();
    await expect(page).toHaveURL(/\/schema\?object=table%3AOrderItems$/);
  });
});
