import { expect, test } from '@playwright/test';

test.describe('application shell', () => {
  test('opens on F.R.I.D.A.Y., the first module', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/friday\//);
    const modules = page.getByRole('navigation', { name: 'Modules' }).getByRole('link');
    await expect(modules).toHaveText([/FRIDAY/, /EDITH/, /VERONICA/, /HOMER/, /KAREN/]);
  });

  test('loads, reaches the API and reports it online', async ({ page }) => {
    await page.goto('/overview');
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Server online')).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'STARK server' }).getByText(/^v\d+\.\d+\.\d+$/),
    ).toBeVisible();
  });

  test('navigates between workspaces via tabs and keyboard', async ({ page }) => {
    await page.goto('/overview');
    await page
      .getByRole('navigation', { name: 'Workspaces' })
      .getByRole('link', { name: 'Workshop' })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Workshop' })).toBeVisible();
    await page.keyboard.press('Alt+Digit2');
    await expect(page.getByRole('heading', { level: 1, name: 'Schematics' })).toBeVisible();
  });

  test('command palette switches theme and the choice persists', async ({ page }) => {
    await page.goto('/overview');
    // The shell (which owns keyboard shortcuts) mounts once the session check completes.
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByPlaceholder('Search views and commands…').fill('theme light');
    await page.keyboard.press('Enter');
    // The theme opens in Settings as a preview; nothing changes until it is saved.
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await settings.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('sidebar collapses and the preference persists', async ({ page }) => {
    await page.goto('/overview');
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    await page.reload();
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true');
  });

  test('unknown API routes return a JSON error, not the SPA', async ({ request }) => {
    const res = await request.get('/api/nope');
    expect(res.status()).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
  });
});
