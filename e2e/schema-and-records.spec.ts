import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import mysql2 from 'mysql2/promise';
import { chooseOption, connectToDemoDatabase, mysql, mysqlConfigured } from './helpers';

test.skip(!mysqlConfigured, 'Dev MySQL is not set up. Run: npm run db:init');

// Writes go to a throwaway database: other specs read jarvis_demo in parallel.
const scratch = `jarvis_e2e_${randomUUID().slice(0, 8)}`;

async function admin<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
  const connection = await mysql2.createConnection({
    host: mysql.host,
    port: Number(mysql.port),
    user: mysql.user,
    password: mysql.password,
  });
  try {
    const [rows] = await connection.query(sql, params);
    return rows as T;
  } finally {
    await connection.end();
  }
}

test.beforeAll(async () => {
  await admin(`CREATE DATABASE \`${scratch}\``);
  await admin(
    `CREATE TABLE \`${scratch}\`.gadgets (
       id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
       name VARCHAR(40) NOT NULL,
       price DECIMAL(8,2) NULL
     ) ENGINE=InnoDB`,
  );
  await admin(
    `INSERT INTO \`${scratch}\`.gadgets (name, price) VALUES ('Repulsor', 9.5), ('Arc', 120)`,
  );
});

test.afterAll(async () => {
  await admin(`DROP DATABASE IF EXISTS \`${scratch}\``);
});

const columnsOf = async () =>
  (
    await admin<{ COLUMN_NAME: string }[]>(
      'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
      [scratch, 'gadgets'],
    )
  ).map((c) => c.COLUMN_NAME);

async function openScratch(page: Page) {
  await connectToDemoDatabase(page, 'Schema');
  await page.getByRole('button', { name: /^Active database:/ }).click();
  await page.getByRole('listbox').getByRole('option', { name: scratch, exact: true }).click();
  await expect(page.getByRole('button', { name: `Active database: ${scratch}` })).toBeVisible();
}

/**
 * Confirms a structure change. Form dialogs have a "Review change" step once the
 * server's SQL preview arrives; drop dialogs open straight on the confirmation.
 */
async function reviewAndApply(page: Page, apply: string) {
  const dialog = page.getByRole('dialog');
  const reviewButton = dialog.getByRole('button', { name: 'Review change' });
  const acknowledge = dialog.getByRole('checkbox', { name: /I have read what this does/ });
  await expect(reviewButton.or(acknowledge)).toBeVisible();
  if (await reviewButton.isVisible()) {
    await expect(reviewButton).toBeEnabled();
    await reviewButton.click();
  }
  if (await acknowledge.isVisible()) await acknowledge.check();
  await dialog.getByRole('button', { name: apply }).click();
  await expect(dialog).toBeHidden();
}

test.describe.configure({ mode: 'serial' });

test.describe('table structure and record editing', () => {
  test('changes a table structure with previewed, confirmed SQL', async ({ page }) => {
    await openScratch(page);
    await page.goto(`/schema?object=table%3Agadgets`);
    await expect(page.getByRole('button', { name: 'Drop column price' })).toBeVisible();

    // Add a column: the server-generated SQL is shown before anything runs.
    await page.getByRole('button', { name: 'Add column' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('stock');
    await chooseOption(dialog.getByRole('combobox', { name: 'Type' }), 'INT');
    await expect(dialog.getByLabel('Generated SQL')).toContainText('ADD COLUMN `stock`');
    expect(await columnsOf()).toEqual(['id', 'name', 'price']);
    await reviewAndApply(page, 'Add column');
    await expect.poll(columnsOf).toEqual(['id', 'name', 'price', 'stock']);
    await expect(page.getByRole('button', { name: 'Drop column stock' })).toBeVisible();

    // Dropping a column explains the data loss and needs confirmation.
    await page.getByRole('button', { name: 'Drop column price' }).click();
    await expect(page.getByRole('dialog').getByLabel('Generated SQL')).toContainText(
      'DROP COLUMN `price`',
    );
    await reviewAndApply(page, 'Drop column');
    await expect.poll(columnsOf).toEqual(['id', 'name', 'stock']);
  });

  test('edits and deletes rows, each after a reviewed preview', async ({ page }) => {
    await openScratch(page);
    await page.goto(`/data?table=gadgets`);
    const grid = page.getByRole('grid');
    await expect(grid.getByText('Repulsor', { exact: true })).toBeVisible();

    // Inline edit → pending bar → review with affected-row count → apply.
    await grid.getByText('Repulsor', { exact: true }).dblclick();
    const editor = page.getByRole('textbox', { name: 'Edit name' });
    await editor.fill('Repulsor Mk II');
    await editor.press('Enter');
    const bar = page.getByRole('region', { name: 'Pending changes' });
    await expect(bar).toContainText('1 pending change');
    await bar.getByRole('button', { name: 'Review' }).click();
    const review = page.getByRole('dialog');
    await expect(review.getByRole('listitem', { name: 'Statement 1' })).toContainText(
      'affects 1 row',
    );
    await review.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(review).toBeHidden();
    await expect
      .poll(
        async () =>
          (
            await admin<{ name: string }[]>(`SELECT name FROM \`${scratch}\`.gadgets WHERE id = 1`)
          )[0]?.name,
      )
      .toBe('Repulsor Mk II');

    // Delete a row from the record panel.
    await page.getByRole('button', { name: 'Open row 2' }).click();
    await page.getByRole('button', { name: 'Delete record' }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm.getByRole('listitem', { name: 'Statement 1' })).toContainText(
      'affects 1 row',
    );
    await confirm.getByRole('button', { name: 'Apply 1 change' }).click();
    await expect(confirm).toBeHidden();
    await expect
      .poll(
        async () =>
          (await admin<{ n: number }[]>(`SELECT COUNT(*) AS n FROM \`${scratch}\`.gadgets`))[0]?.n,
      )
      .toBe(1);
  });
});
