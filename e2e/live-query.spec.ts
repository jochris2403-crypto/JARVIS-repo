import { expect, test } from '@playwright/test';
import mysql2 from 'mysql2/promise';
import { chooseOption, connectToDemoDatabase, mysql, mysqlConfigured } from './helpers';

test.skip(!mysqlConfigured, 'Dev MySQL is not set up. Run: npm run db:init');

test('live mode shows changes made in the database by someone else', async ({ page }) => {
  const db = await mysql2.createConnection({
    host: mysql.host,
    port: Number(mysql.port),
    user: mysql.user,
    password: mysql.password,
    database: mysql.database,
  });
  const [[first]] = (await db.query(
    'SELECT tag_id, name FROM Tags ORDER BY tag_id LIMIT 1',
  )) as unknown as [{ tag_id: number; name: string }[]];
  try {
    await connectToDemoDatabase(page, 'Live');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await sidebar.getByRole('treeitem', { name: /^Tags/ }).hover();
    await sidebar.getByRole('button', { name: 'Add Tags to query' }).click();
    await page.getByRole('button', { name: 'Run query' }).first().click();
    const results = page.getByRole('region', { name: 'Results' });
    await expect(results.getByRole('cell', { name: first!.name, exact: true })).toBeVisible();

    await results.getByRole('switch', { name: 'Live' }).click();
    await chooseOption(results.getByRole('combobox', { name: 'Refresh every' }), '1000');

    // Another client changes a row and adds one.
    await db.query('UPDATE Tags SET name = ? WHERE tag_id = ?', ['live-renamed', first!.tag_id]);
    const changed = results.getByRole('cell', { name: 'live-renamed', exact: true });
    await expect(changed).toBeVisible({ timeout: 5000 });
    await expect(changed).toHaveAttribute('data-changed', 'true');
    await expect(results).toContainText('1 cell changed');
  } finally {
    await db.query('UPDATE Tags SET name = ? WHERE tag_id = ?', [first!.name, first!.tag_id]);
    await db.end();
  }
});
