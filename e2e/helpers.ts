import { expect, type Locator, type Page } from '@playwright/test';

export const mysql = {
  host: process.env.JARVIS_TEST_MYSQL_HOST,
  port: process.env.JARVIS_TEST_MYSQL_PORT ?? '3306',
  user: process.env.JARVIS_TEST_MYSQL_USER,
  password: process.env.JARVIS_TEST_MYSQL_PASSWORD ?? '',
  database: process.env.JARVIS_TEST_MYSQL_DATABASE ?? 'jarvis_demo',
};

export const mysqlConfigured = Boolean(mysql.host && mysql.user);

export const uniqueName = (label: string) =>
  `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** Creates a connection to the dev database through the UI and waits until its schema is loaded. */
export async function connectToDemoDatabase(page: Page, label = 'E2E'): Promise<string> {
  const name = uniqueName(label);
  await page.goto('/overview');
  await expect(page.getByText('Server online')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'New connection' }).click();
  // Scoped to the dialog: other labelled elements (e.g. a "SupportTickets" tree row) match too.
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Connection name').fill(name);
  await dialog.getByLabel('Host').fill(mysql.host!);
  await dialog.getByLabel('Port').fill(mysql.port);
  await dialog.getByLabel('Username').fill(mysql.user!);
  await dialog.getByLabel('Password').fill(mysql.password);
  await dialog.getByLabel('Default database').fill(mysql.database);
  await dialog.getByRole('button', { name: 'Save & connect' }).click();
  await expect(page.getByLabel('Schema totals')).toBeVisible();
  return name;
}

/**
 * Picks an option from a JARVIS `Select` (searchable dropdown) — the
 * replacement for Playwright's `selectOption` on a native select. Matches the
 * option's value or, with `{ label }`, its visible text.
 */
export async function chooseOption(
  trigger: Locator,
  option: string | { label: string },
): Promise<void> {
  await trigger.click();
  const listbox = trigger.page().getByRole('listbox');
  const target =
    typeof option === 'string'
      ? listbox
          .locator(`[role="option"][data-value="${option.replace(/"/g, '\\"')}"]`)
          .or(listbox.getByRole('option', { name: option, exact: true }))
      : listbox.getByRole('option', { name: option.label, exact: true });
  await target.first().click();
  await expect(listbox).toBeHidden();
}
