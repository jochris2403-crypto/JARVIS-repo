import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { chooseOption, mysql, mysqlConfigured, unclickable, uniqueName } from './helpers';

// V.E.R.O.N.I.C.A. and H.O.M.E.R. as panels in F.R.I.D.A.Y., against the project-local
// MySQL and Redis: pick a connection, browse, run a read; writes are sent elsewhere.

const redis = {
  host: process.env.JARVIS_TEST_REDIS_HOST,
  port: Number(process.env.JARVIS_TEST_REDIS_PORT ?? '6379'),
  password: process.env.JARVIS_TEST_REDIS_PASSWORD ?? '',
};
/** homer.spec owns database 14 (and flushes it); this file uses 13. */
const REDIS_DB = 13;

let dir: string;
let repoId: string;

test.beforeAll(async ({ request }) => {
  await expect
    .poll(async () => (await request.get('/api/health')).status(), { timeout: 30_000 })
    .toBe(200);
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'module-data-')));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hi\n');
  const added = await request.post('/api/git/repos', { data: { path: dir } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  repoId = ((await added.json()) as { id: string }).id;
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/git/repos/${repoId}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

async function openWith(page: Page, modules: Record<string, boolean>) {
  await page.addInitScript(
    ({ id, modules }) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
      localStorage.setItem(
        'stark.friday.layout',
        JSON.stringify({ version: 3, state: { modules } }),
      );
    },
    { id: repoId, modules },
  );
  await page.goto('/friday/explorer');
}

test('V.E.R.O.N.I.C.A. panel: own queries (a write asks first), a table in pages, a search in every column', async ({
  page,
}) => {
  test.skip(!mysqlConfigured, 'needs the project-local MySQL (npm run db:init)');
  test.setTimeout(60_000);
  const name = uniqueName('Panel MySQL');
  const created = await page.request.post('/api/connections', {
    data: {
      engine: 'mysql',
      name,
      host: mysql.host,
      port: Number(mysql.port),
      user: mysql.user,
      password: mysql.password,
      database: mysql.database,
      ssl: { enabled: false, rejectUnauthorized: false },
      connectTimeoutMs: 10_000,
      readOnly: false,
    },
  });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const connectionId = ((await created.json()) as { id: string }).id;
  const table = `panel_e2e_${Date.now().toString(36)}`;
  const sqlUrl = `/api/connections/${connectionId}/databases/${encodeURIComponent(mysql.database!)}/sql/execute`;
  try {
    await openWith(page, { jarvis: true });
    const panel = page.locator('[data-dock-panel="jarvis"]');
    await chooseOption(panel.getByRole('combobox', { name: 'Connection' }), { label: name });
    await expect(panel.getByRole('combobox', { name: 'Database' })).toContainText(mysql.database!, {
      timeout: 15_000,
    });

    // A read runs straight away.
    await panel.getByRole('button', { name: 'Query' }).click();
    const query = panel.getByLabel('Query');
    await query.fill('SELECT 40 + 2 AS answer');
    await query.press('ControlOrMeta+Enter');
    await expect(panel.getByRole('table', { name: 'Result' })).toContainText('42');

    // A write asks first; Cancel runs nothing.
    await query.fill(`CREATE TABLE ${table} (id INT PRIMARY KEY, name VARCHAR(40))`);
    await panel.getByRole('button', { name: 'Run' }).click();
    const confirm = panel.getByRole('alertdialog', { name: 'Confirm the change' });
    await expect(confirm).toContainText(`changes ${name} / ${mysql.database}`);
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await panel.getByRole('button', { name: 'Run' }).click();
    await confirm.getByRole('button', { name: 'Run it' }).click();
    await expect(panel.getByLabel('Result summary')).toContainText('Done');

    // 120 rows: id 1..120, name-1..name-120.
    const digits = (n: number) =>
      Array.from({ length: n }, (_, i) => `SELECT ${i} n`).join(' UNION ALL ');
    await query.fill(
      `INSERT INTO ${table} (id, name) SELECT a.n * 10 + b.n + 1, CONCAT('name-', a.n * 10 + b.n + 1) FROM (${digits(12)}) a, (${digits(10)}) b`,
    );
    await panel.getByRole('button', { name: 'Run' }).click();
    await confirm.getByRole('button', { name: 'Run it' }).click();
    await expect(panel.getByLabel('Result summary')).toContainText('120 rows affected');

    // The write still offers the Workshop instead.
    await query.fill(`UPDATE ${table} SET name = 'x' WHERE id = 1`);
    await panel.getByRole('button', { name: 'Run' }).click();
    await confirm.getByRole('button', { name: 'Cancel' }).click();

    // Find the table, page through it.
    await panel.getByRole('button', { name: 'Tables' }).click();
    await panel.getByLabel('Search tables').fill(table);
    const tables = panel.getByRole('list', { name: 'Tables' });
    await expect(tables.getByRole('button')).toHaveCount(1, { timeout: 15_000 });
    await tables.getByRole('button', { name: new RegExp(table) }).click();
    const rows = panel.getByRole('table', { name: 'Table rows' });
    const shown = panel.getByLabel('Rows shown');
    await expect(shown).toHaveText(/^1–50/);
    await expect(rows.locator('tbody tr')).toHaveCount(50);
    await panel.getByRole('button', { name: 'Next page' }).click();
    await expect(shown).toHaveText(/^51–100/);
    await panel.getByRole('button', { name: 'Next page' }).click();
    await expect(shown).toHaveText(/^101–120/);
    await expect(rows.locator('tbody tr')).toHaveCount(20);
    await expect(panel.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await page.screenshot({ path: 'test-results/module-panels-veronica.png' });
    // Every control stays clickable at 1024 wide.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(shown).toHaveText(/^101–120/);
    expect(await unclickable(page), 'bottom, 1024').toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });

    // A value in any column: a number finds the id, text finds the name.
    const search = panel.getByLabel('Search all columns');
    await search.fill('77');
    await search.press('Enter');
    await expect(shown).toHaveText('1–1 of 1');
    await expect(rows).toContainText('name-77');
    await search.fill('name-11');
    await search.press('Enter');
    // name-11 and name-110 … name-119.
    await expect(shown).toHaveText('1–11 of 11');
    await search.press('Escape');
    await expect(shown).toHaveText(/^1–50/);

    // In a side zone the panel is narrow: one pane at a time, still all clickable.
    await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem('stark.friday.layout') ?? '{}') as {
        state?: { zones?: Record<string, string> };
      };
      raw.state = { ...raw.state, zones: { ...raw.state?.zones, jarvis: 'right' } };
      localStorage.setItem('stark.friday.layout', JSON.stringify(raw));
    });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.reload();
    const side = page.locator('[data-dock-zone="right"] [data-dock-panel="jarvis"]');
    await expect(side).toBeVisible();
    if (!(await panel.getByRole('combobox', { name: 'Connection' }).textContent())?.includes(name))
      await chooseOption(panel.getByRole('combobox', { name: 'Connection' }), { label: name });
    await panel.getByLabel('Search tables').fill(table);
    await panel
      .getByRole('list', { name: 'Tables' })
      .getByRole('button', { name: new RegExp(table) })
      .click();
    await expect(panel.getByRole('list', { name: 'Tables' })).toBeHidden();
    await expect(shown).toHaveText(/^1–50/);
    expect(await unclickable(page), 'side, 1024').toEqual([]);
    await page.screenshot({ path: 'test-results/module-panels-veronica-side.png' });
    await panel.getByRole('button', { name: 'Back to tables' }).click();
    await expect(panel.getByRole('list', { name: 'Tables' })).toBeVisible();

    // Another write path: the Workshop.
    await panel.getByRole('button', { name: 'Query' }).click();
    await query.fill(`DROP TABLE ${table}`);
    await panel.getByRole('button', { name: 'Run' }).click();
    await panel.getByRole('button', { name: 'Open in the Workshop' }).click();
    await expect(page).toHaveURL(/\/query\?mode=sql/);
  } finally {
    await page.request.post(sqlUrl, {
      data: {
        sql: `DROP TABLE IF EXISTS ${table}`,
        executionId: crypto.randomUUID(),
        confirmWrite: true,
      },
    });
    await page.request.delete(`/api/connections/${connectionId}`);
  }
});

const pg = {
  host: process.env.JARVIS_TEST_PG_HOST,
  port: Number(process.env.JARVIS_TEST_PG_PORT ?? '5432'),
  user: process.env.JARVIS_TEST_PG_USER,
  password: process.env.JARVIS_TEST_PG_PASSWORD ?? '',
  database: process.env.JARVIS_TEST_PG_DATABASE ?? 'stark_demo',
};

test('V.E.R.O.N.I.C.A. panel on PostgreSQL: a table opens in pages and searches', async ({
  page,
}) => {
  test.skip(!pg.host || !pg.user, 'needs the project-local PostgreSQL');
  const name = uniqueName('Panel PG');
  const created = await page.request.post('/api/connections', {
    data: {
      engine: 'postgres',
      name,
      host: pg.host,
      port: pg.port,
      user: pg.user,
      password: pg.password,
      database: pg.database,
      ssl: { enabled: false, rejectUnauthorized: false },
      connectTimeoutMs: 10_000,
      readOnly: false,
    },
  });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const connectionId = ((await created.json()) as { id: string }).id;
  try {
    await openWith(page, { jarvis: true });
    const panel = page.locator('[data-dock-panel="jarvis"]');
    await chooseOption(panel.getByRole('combobox', { name: 'Connection' }), { label: name });
    const tables = panel.getByRole('list', { name: 'Tables' });
    await expect(tables.getByRole('button').first()).toBeVisible({ timeout: 15_000 });
    await tables.getByRole('button').first().click();
    await expect(panel.getByRole('table', { name: 'Table rows' })).toBeVisible();
    await expect(panel.getByLabel('Rows shown')).toHaveText(/^(1–|No rows)/);
    // The search quotes PostgreSQL's way too.
    await panel.getByLabel('Search all columns').fill('a');
    await panel.getByLabel('Search all columns').press('Enter');
    await expect(panel.getByLabel('Rows shown')).toHaveText(/ of \d+$|No row matches/);
  } finally {
    await page.request.delete(`/api/connections/${connectionId}`);
  }
});

test('H.O.M.E.R. panel: a command, the key list, a value; a dangerous command is refused', async ({
  page,
}) => {
  test.skip(!redis.host, 'needs the project-local Redis (npm run redis:init)');
  const name = uniqueName('Panel Redis');
  const created = await page.request.post('/api/homer/connections', {
    data: { name, host: redis.host, port: redis.port, password: redis.password, db: REDIS_DB },
  });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const connectionId = ((await created.json()) as { id: string }).id;
  const key = `e2e:friday:${Date.now().toString(36)}`;
  try {
    await openWith(page, { homer: true });
    const panel = page.locator('[data-dock-panel="homer"]');
    await expect(panel.getByText('Pick a connection to browse its keys.')).toBeVisible();
    await chooseOption(panel.getByRole('combobox', { name: 'Redis connection' }), { label: name });
    await expect(panel.getByRole('combobox', { name: 'Redis database' })).toContainText(
      `db${REDIS_DB}`,
    );

    await panel.getByRole('button', { name: 'Console' }).click();
    const command = panel.getByLabel('Redis command');
    await command.fill(`SET ${key} "hello from friday"`);
    await command.press('Enter');
    await expect(panel.getByLabel('Console output')).toContainText('OK');

    await panel.getByLabel('Search keys').fill(key);
    await panel.getByLabel('Search keys').press('Enter');
    await panel
      .getByRole('list', { name: 'Keys' })
      .getByRole('button', { name: new RegExp(key) })
      .click();
    await expect(panel.getByLabel('Key value')).toContainText('hello from friday');

    await command.fill('FLUSHDB');
    await command.press('Enter');
    await expect(panel.getByLabel('Console output')).toContainText("H.O.M.E.R.'s console");
    // Nothing was flushed.
    await expect(panel.getByRole('list', { name: 'Keys' })).toContainText(key);
    await page.screenshot({ path: 'test-results/module-panels-homer.png' });

    await command.fill(`DEL ${key}`);
    await command.press('Enter');
    await expect(panel.getByLabel('Console output')).toContainText('(integer) 1');
  } finally {
    await page.request.delete(`/api/homer/connections/${connectionId}`);
  }
});
