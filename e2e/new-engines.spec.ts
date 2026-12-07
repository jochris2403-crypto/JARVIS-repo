import { expect, test, type Page } from '@playwright/test';
import {
  fakeClickHouse,
  fakeElasticsearch,
  type FakeServer,
} from '../apps/server/src/test/fake-engines';
import { chooseOption, uniqueName } from './helpers';

/*
 * ClickHouse and Elasticsearch in V.E.R.O.N.I.C.A., against the fake servers the
 * server's route tests use: the API server connects to them over HTTP like to real ones.
 */

let ch: FakeServer;
let es: FakeServer;

test.beforeAll(async () => {
  [ch, es] = await Promise.all([fakeClickHouse(), fakeElasticsearch()]);
});
test.afterAll(async () => {
  await Promise.all([ch?.close(), es?.close()]);
});

async function connect(
  page: Page,
  engine: 'ClickHouse' | 'Elasticsearch',
  port: number,
  database?: string,
): Promise<string> {
  const name = uniqueName(engine);
  await page.goto('/overview');
  await expect(page.getByText('Server online')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'New connection' }).click();
  await page.getByRole('button', { name: new RegExp(`^${engine} —`) }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Connection name').fill(name);
  await dialog.getByLabel('Host').fill('127.0.0.1');
  await dialog.getByLabel('Port').fill(String(port));
  await dialog.getByLabel('Username').fill(engine === 'ClickHouse' ? 'default' : 'elastic');
  await dialog.getByLabel('Password').fill('secret');
  if (database) await dialog.getByLabel(/Default database/).fill(database);
  await dialog.getByRole('button', { name: 'Save & connect' }).click();
  await expect(dialog).toBeHidden();
  return name;
}

const tabs = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });

test.describe('ClickHouse', () => {
  test('overview, schematics and a read-only Browse of a MergeTree table', async ({ page }) => {
    await connect(page, 'ClickHouse', ch.port, 'web');
    // No Holomap: ClickHouse has no foreign keys.
    await expect(tabs(page).getByRole('link')).toHaveText(['Overview', 'Schematics', 'Workshop']);
    await expect(page.getByText('ClickHouse 25.3.1.1').first()).toBeVisible();

    await tabs(page).getByRole('link', { name: 'Schematics' }).click();
    await expect(page.getByText(/Browse only/)).toBeVisible();
    await page
      .getByRole('treeitem', { name: /hits\b/ })
      .first()
      .click();
    await expect(page.getByText('PARTITION KEY').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rename' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add column' })).toHaveCount(0);
    await page.getByRole('tab', { name: /Skipping indexes/ }).click();
    await expect(page.getByText('BLOOM_FILTER')).toBeVisible();

    await page.goto('/query?mode=browse&table=hits');
    await expect(page.getByRole('radio', { name: 'Browse' })).toBeChecked();
    await expect(page.getByText('Read-only').first()).toBeVisible();
    await expect(page.getByText('https://stark.example/arc-reactor')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /^Export/ })).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('button', { name: /Add row/ })).toHaveCount(0);

    await page.getByRole('radio', { name: 'SQL' }).click();
    await expect(page.getByRole('radio', { name: 'Build' })).toBeVisible();
  });
});

test.describe('Elasticsearch', () => {
  test('indices and aliases, Discover search and sort, and ES|QL', async ({ page }) => {
    await connect(page, 'Elasticsearch', es.port);
    await expect(tabs(page).getByRole('link')).toHaveText(['Overview', 'Schematics', 'Workshop']);
    await expect(page.getByText('Elasticsearch 9.4.0').first()).toBeVisible();
    await expect(page.getByText('stark-cluster').first()).toBeVisible();

    await tabs(page).getByRole('link', { name: 'Schematics' }).click();
    await expect(page.getByRole('treeitem', { name: /^Indices/ })).toBeVisible();
    await expect(page.getByRole('treeitem', { name: /^Aliases/ })).toBeVisible();

    await page.goto('/query?mode=browse');
    await expect(page.getByRole('radio', { name: 'Discover' })).toBeChecked();
    await expect(page.getByRole('heading', { name: 'Choose an index to search' })).toBeVisible();
    const browsed = page.waitForResponse(/elastic\/browse/);
    await page
      .getByRole('list', { name: 'Indices' })
      .getByRole('button', { name: /products/ })
      .click();
    const response = await browsed;
    expect(response.status(), await response.text()).toBe(200);
    await expect(page.getByText('1–4 of 4 documents')).toBeVisible();

    await page.getByRole('textbox', { name: 'Query' }).fill('category:armor');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('1–3 of 3 documents')).toBeVisible();
    await chooseOption(page.getByLabel('Sort by'), 'price');
    await expect(page.getByRole('cell', { name: 'Nano gauntlet' })).toBeVisible();
    await page.getByRole('radio', { name: 'JSON' }).click();
    await expect(page.getByRole('list', { name: 'Documents' })).toContainText(
      '"warehouse": "avengers"',
    );

    await page.getByRole('radio', { name: 'ES|QL' }).click();
    await expect(page.getByRole('radio', { name: 'Build' })).toHaveCount(0);
  });

  test('plain names: Mappings and Search', async ({ page }) => {
    await connect(page, 'Elasticsearch', es.port);
    await page.evaluate(() => {
      const raw = localStorage.getItem('jarvis.ui');
      if (!raw) return;
      const data = JSON.parse(raw) as { state?: Record<string, unknown> };
      if (data.state) data.state.starkTheme = false;
      localStorage.setItem('jarvis.ui', JSON.stringify(data));
    });
    await page.reload();
    await expect(tabs(page).getByRole('link')).toHaveText(['Overview', 'Mappings', 'Search']);
  });
});
