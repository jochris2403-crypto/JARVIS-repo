import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { connectToDemoDatabase, mysqlConfigured } from './helpers';

const grid = (page: Page) => page.getByRole('grid');
const bodyRows = (page: Page) => grid(page).locator('[role=row][aria-selected]');

async function downloadText(
  page: Page,
  open: () => Promise<void>,
): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), open()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), text: fs.readFileSync(path, 'utf8') };
}

test.describe('Workshop: Browse mode', () => {
  test.skip(!mysqlConfigured, 'needs the dev MySQL instance (npm run db:init)');

  test('browses a table: search, header filters, sort, literal % and _', async ({ page }) => {
    await connectToDemoDatabase(page, 'Data');
    await page.goto('/schema?object=table%3AContactDetails');
    await page.getByRole('button', { name: 'Browse data' }).click();
    await expect(page).toHaveURL(/\/query\?table=ContactDetails$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Workshop' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Browse' })).toBeChecked();
    await expect(bodyRows(page)).toHaveCount(4);
    await expect(page.getByText('Rows 1–4 of 4')).toBeVisible();

    const search = page.getByRole('searchbox', { name: 'Search all columns' });
    await search.fill('gmail');
    await expect(bodyRows(page)).toHaveCount(2);
    await expect(page.getByText(/^Matching/)).toContainText('2');
    // Searched literally: % and _ are not wildcards.
    await search.fill('%');
    await expect(page.getByText('No rows match the current search and filters.')).toBeVisible();
    await search.fill('');
    await expect(bodyRows(page)).toHaveCount(4);

    await grid(page).getByRole('textbox', { name: 'Filter status' }).fill('=INACTIVE');
    await expect(bodyRows(page)).toHaveCount(1);
    await expect(bodyRows(page).first()).toContainText('Chloe');
    await page.getByRole('button', { name: 'Clear' }).click();
    await expect(bodyRows(page)).toHaveCount(4);

    // Click twice: descending.
    const header = grid(page).getByRole('button', { name: /^first_name/ });
    await header.click();
    await header.click();
    await expect(grid(page).getByRole('columnheader', { name: /^first_name/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await expect(bodyRows(page).first()).toContainText('Dev');
  });

  test('opens a record and follows foreign keys both ways', async ({ page }) => {
    await connectToDemoDatabase(page, 'Record');
    await page.goto('/query?mode=browse&table=ContactPhones');
    await expect(bodyRows(page)).toHaveCount(4);
    await page.getByRole('button', { name: 'Open row 1' }).click();
    const record = page.getByRole('complementary', { name: 'Record' });
    await expect(record).toContainText('phone_number');
    await record.getByRole('button', { name: 'Open ContactDetails row' }).click();
    await expect(page).toHaveURL(/table=ContactDetails&where=/);
    await expect(bodyRows(page)).toHaveCount(1);
    await expect(page.getByRole('button', { name: /Filters/ })).toContainText('1');

    // From the parent, back down to its children.
    await page.getByRole('button', { name: 'Open row 1' }).click();
    await page
      .getByRole('complementary', { name: 'Record' })
      .getByRole('button', { name: /ContactPhones rows with this contact_id/ })
      .click();
    await expect(page).toHaveURL(/table=ContactPhones&where=/);
    await expect(bodyRows(page).first()).toBeVisible();

    // Back returns to the filtered parent.
    await page.goBack();
    await expect(page).toHaveURL(/table=ContactDetails&where=/);
    await expect(bodyRows(page)).toHaveCount(1);
  });

  test('exports all matching rows and a selection as real files', async ({ page }) => {
    await connectToDemoDatabase(page, 'Export');
    await page.goto('/query?mode=browse&table=ContactDetails');
    await expect(bodyRows(page)).toHaveCount(4);

    const csv = await downloadText(page, async () => {
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await page.getByRole('menuitem', { name: 'CSV' }).first().click();
    });
    expect(csv.name).toBe('ContactDetails.csv');
    const lines = csv.text
      .replace(new RegExp(`^${String.fromCharCode(0xfeff)}`), '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe('contact_id,first_name,last_name,email,status,created_at');
    expect(lines).toHaveLength(5);

    await page.getByRole('checkbox', { name: 'Select row 1' }).click();
    await page.getByRole('checkbox', { name: 'Select row 3' }).click();
    const json = await downloadText(page, async () => {
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await page.getByRole('menuitem', { name: 'JSON' }).last().click();
    });
    expect(json.name).toBe('ContactDetails selection.json');
    const rows = JSON.parse(json.text) as { first_name: string }[];
    expect(rows.map((r) => r.first_name)).toEqual(['Asha', 'Chloe']);
  });

  test('copies selected cells and remembers hidden columns', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await connectToDemoDatabase(page, 'Copy');
    await page.goto('/query?mode=browse&table=ContactDetails');
    await expect(bodyRows(page)).toHaveCount(4);

    const cell = (row: number, col: number) =>
      bodyRows(page)
        .nth(row)
        .getByRole('gridcell')
        .nth(col + 1);
    await cell(0, 1).click(); // Asha
    await cell(1, 2).click({ modifiers: ['Shift'] }); // Okafor
    await page.keyboard.press('ControlOrMeta+c');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('first_name\tlast_name\nAsha\tRaman\nBen\tOkafor');

    await page.getByRole('button', { name: /Columns/ }).click();
    await page.getByRole('checkbox', { name: 'email', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(grid(page).getByRole('columnheader', { name: /^email/ })).toHaveCount(0);
    await page.reload();
    await expect(bodyRows(page)).toHaveCount(4);
    await expect(grid(page).getByRole('columnheader', { name: /^email/ })).toHaveCount(0);
  });
});
