import { expect, test } from '@playwright/test';

// The playground calls the e2e API server itself: a real HTTP target with no extra setup.
const API = 'http://127.0.0.1:4320';

test('K.A.R.E.N.: variables, send, checks, save to a collection, history and cURL import', async ({
  page,
}) => {
  await page.goto('/karen/requests');
  await page.getByRole('main').getByRole('button', { name: 'New request' }).first().click();

  const url = page.getByLabel('Request URL');
  await url.fill('{{base}}/api/health?probe=1');
  await expect(page.getByText(/Undefined variable/)).toContainText('{{base}}');
  // The query string shows up as a param.
  await expect(
    page.getByRole('table', { name: 'Query params' }).getByLabel('Query params value').first(),
  ).toHaveValue('1');

  // Define the variable in the globals.
  await page.goto('/karen/environments');
  await page.getByLabel('Variable name').last().fill('base');
  await page.getByLabel('Value of base').fill(API);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

  // Back to the tab (kept across views), add a check and send.
  await page.goto('/karen/requests');
  await expect(page.getByText(/Undefined variable/)).toBeHidden();
  await page.getByRole('tab', { name: /Checks/ }).click();
  await page.getByRole('button', { name: 'Add check' }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Status')).toContainText('200');
  await expect(page.getByText('1/1 checks passed')).toBeVisible();
  await expect(page.getByRole('tree', { name: 'JSON response' })).toBeVisible();

  // Save into a new collection.
  await page.getByRole('button', { name: 'Save request' }).click();
  const save = page.getByRole('dialog');
  await save.getByLabel('Name', { exact: true }).fill('Health check');
  await save.getByLabel('New collection name').fill('E2E API');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(save).toBeHidden();
  const tree = page.getByRole('tree', { name: 'Collections' });
  await expect(tree.getByText('E2E API')).toBeVisible();
  await expect(tree.getByText('Health check')).toBeVisible();

  // History records it.
  await page.goto('/karen/history');
  await expect(page.getByText(`${API}/api/health?probe=1`)).toBeVisible();

  // cURL import opens a new tab with method, headers and JSON body.
  await page.goto('/karen/requests');
  await page.getByRole('button', { name: 'Import cURL' }).first().click();
  await page
    .getByLabel('cURL command')
    .fill(`curl -X POST '${API}/api/nope' -H 'X-Trace: 7' --data-raw '{"a":1}'`);
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await expect(page.getByLabel('HTTP method')).toContainText('POST');
  await page.getByRole('tab', { name: /Headers/ }).click();
  await expect(page.getByLabel('Headers value').first()).toHaveValue('7');
  // Typing into the blank row keeps the focus in the row it creates.
  await page.getByLabel('Headers key').last().pressSequentially('X-Typed');
  await expect(page.getByLabel('Headers key')).toHaveCount(3);
  await expect(page.getByLabel('Headers key').nth(1)).toHaveValue('X-Typed');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Status')).toContainText('4');
});
