import { expect, test, type Page } from '@playwright/test';
import { uniqueName } from './helpers';

const redis = {
  host: process.env.JARVIS_TEST_REDIS_HOST,
  port: process.env.JARVIS_TEST_REDIS_PORT ?? '6379',
  password: process.env.JARVIS_TEST_REDIS_PASSWORD ?? '',
};
/** The e2e run owns database 14 of the project-local Redis (`npm run redis:init`). */
const DB = '14';

test.skip(!redis.host, 'needs the project-local Redis (npm run redis:init)');

async function addConnection(page: Page): Promise<string> {
  const name = uniqueName('Redis');
  await page.goto('/homer/keys');
  await page.getByRole('main').getByRole('button', { name: 'Add Redis connection' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Connection name').fill(name);
  await dialog.getByLabel('Host').fill(redis.host!);
  await dialog.getByLabel('Port').fill(redis.port);
  await dialog.getByLabel('Password').fill(redis.password);
  await dialog.getByLabel('Default database').fill(DB);
  await dialog.getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog.getByRole('status')).toContainText('Connection successful');
  await dialog.getByRole('button', { name: 'Add connection' }).click();
  await expect(dialog).toBeHidden();
  return name;
}

async function openView(page: Page, label: string) {
  // In-app navigation: a reload would forget the selected connection (H.O.M.E.R. never
  // reconnects on its own when opened).
  await page
    .getByRole('navigation', { name: 'HOMER views' })
    .getByRole('link', { name: label })
    .click();
}

async function run(page: Page, command: string) {
  const input = page.getByLabel('Redis command');
  await expect(input).toBeEnabled();
  await input.fill(command);
  await input.press('Enter');
}

test('H.O.M.E.R.: connect, run commands, browse and edit keys, watch the server', async ({
  page,
}) => {
  const name = await addConnection(page);
  await expect(page.getByRole('button', { name: `Redis connection: ${name}` })).toBeVisible();
  await expect(page.getByRole('button', { name: `Redis database: db${DB}` })).toBeVisible();

  // Console: a dangerous command asks first.
  await openView(page, 'Comms');
  await run(page, 'FLUSHDB');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('FLUSHDB');
  await confirm.getByRole('button', { name: 'Run it' }).click();
  const log = page.getByRole('log', { name: 'Console output' });
  await expect(log).toContainText('OK');
  await run(page, 'HSET e2e:user:1 name "Tony Stark" suit mk42');
  await expect(log).toContainText('(integer) 2');
  await run(page, 'RPUSH e2e:list a b c');
  await run(page, 'SET e2e:greeting hello');
  await run(page, 'LRANGE e2e:list 0 -1');
  await expect(log).toContainText('1) "a"');
  // History: ↑ brings back the last command.
  await page.getByLabel('Redis command').press('ArrowUp');
  await expect(page.getByLabel('Redis command')).toHaveValue('LRANGE e2e:list 0 -1');

  // Keys: tree, search, string editing.
  await openView(page, 'Vault');
  const list = page.getByRole('tree', { name: 'Key list' });
  await expect(list.getByText('e2e', { exact: true })).toBeVisible();
  await page.getByLabel('Search keys').fill('greeting');
  await list.getByRole('treeitem', { name: /greeting/ }).click();
  const value = page.getByLabel('String value');
  await expect(value).toHaveValue('hello');
  await value.fill('hello world');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: false }).or(value)).toBeVisible();

  // Hash: fields table, add a field.
  await page.getByLabel('Search keys').fill('e2e:user');
  await list.getByRole('treeitem', { name: /user:1/ }).click();
  await expect(page.getByRole('cell', { name: 'Tony Stark' })).toBeVisible();
  await page.getByRole('button', { name: 'Add field' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Field', { exact: true }).fill('city');
  await form.locator('#form-value').fill('Malibu');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('cell', { name: 'Malibu' })).toBeVisible();

  // The console sees the string edit.
  await openView(page, 'Comms');
  await run(page, 'GET e2e:greeting');
  await expect(page.getByRole('log', { name: 'Console output' })).toContainText('"hello world"');

  // Server dashboard.
  await openView(page, 'Reactor');
  await expect(page.getByText('Used memory')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Keyspace', exact: true })).toBeVisible();
});

test('H.O.M.E.R. waits for a connection to be picked after a reload', async ({ page }) => {
  const name = await addConnection(page);
  await page.reload();
  await expect(page.getByText('Pick a Redis connection')).toBeVisible();
  await page.getByRole('complementary', { name: 'Sidebar' }).getByText(name).click();
  await expect(page.getByRole('button', { name: `Redis connection: ${name}` })).toBeVisible();
});
