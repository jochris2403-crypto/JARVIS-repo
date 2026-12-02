import { expect, test, type Page } from '@playwright/test';
import { connectToDemoDatabase, mysqlConfigured } from './helpers';

const workspaceTree = (page: Page) => page.getByRole('tree', { name: /^Schema of/ });
const sidebarTree = (page: Page) =>
  page.getByRole('complementary', { name: 'Sidebar' }).getByRole('tree');

test.describe('schema explorer', () => {
  test.skip(!mysqlConfigured, 'needs the dev MySQL instance (npm run db:init)');

  test('opens objects from the sidebar and shows their metadata in tabs', async ({ page }) => {
    await connectToDemoDatabase(page, 'Explorer');

    await sidebarTree(page)
      .getByRole('treeitem', { name: /^OrderItems/ })
      .click();
    await expect(page).toHaveURL(/\/schema\?object=table%3AOrderItems/);
    await expect(page.getByRole('heading', { level: 2, name: 'OrderItems' })).toBeVisible();

    const columns = page.getByRole('table', { name: 'Columns' });
    await expect(columns.getByRole('row', { name: /line_total/ })).toContainText(
      'STORED GENERATED',
    );
    await expect(columns.getByRole('row', { name: /item_id/ })).toContainText('PK');

    const constraintsTab = page.getByRole('tab', { name: /Constraints/ });
    await constraintsTab.click();
    await expect(constraintsTab).toHaveAttribute('aria-selected', 'true');
    const constraints = page.getByRole('table', { name: 'Constraints' });
    await expect(constraints).toContainText('chk_item_quantity');
    await expect(constraints).toContainText('fk_item_order');
    await expect(page).toHaveURL(/tab=constraints/);

    await page.getByRole('tab', { name: /Definition/ }).click();
    await expect(page.getByLabel('Definition of OrderItems')).toContainText(
      'CREATE TABLE `OrderItems`',
    );

    // The object and tab live in the URL, so a reload lands in the same place.
    await page.reload();
    await expect(page.getByRole('tab', { name: /Definition/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Count exactly replaces InnoDB's estimate with a real COUNT(*).
    await page.getByRole('tab', { name: /Columns/ }).click();
    await page.getByRole('button', { name: 'Count exactly' }).click();
    await expect(page.getByText(/^3\s+exact$/)).toBeVisible();
  });

  test('searches tables and columns, filters object types, and navigates by keyboard', async ({
    page,
  }) => {
    await connectToDemoDatabase(page, 'Search');
    await page.goto('/schema');
    const tree = workspaceTree(page);
    const search = page.getByRole('navigation', { name: 'Schema objects' }).getByRole('searchbox');

    // A column match reveals the table with just that column.
    await search.fill('region_code');
    await expect(tree.getByRole('treeitem', { name: /^Orders/ })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^region_code/ }).first()).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^ContactDetails/ })).toHaveCount(0);
    await search.press('Escape');
    await expect(tree.getByRole('treeitem', { name: /^ContactDetails/ })).toBeVisible();

    // Only views and triggers.
    await page
      .getByRole('button', { name: /^Filter object types/ })
      .last()
      .click();
    await page.getByRole('menuitemcheckbox', { name: 'Tables' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Stored procedures' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Functions' }).click();
    await page.keyboard.press('Escape');
    await expect(tree.getByRole('treeitem', { name: /^Tables/ })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: /^Triggers/ })).toBeVisible();

    // Keyboard: open the Triggers group, move to the trigger and open it.
    await tree.getByRole('treeitem', { name: /^Triggers/ }).click();
    await expect(tree.getByRole('treeitem', { name: /^Triggers/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: 'trg_contact_audit' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('after insert on');
  });

  test('right-click actions open the table in the Relationship Designer', async ({ page }) => {
    await connectToDemoDatabase(page, 'Context');
    await page.goto('/schema');
    await workspaceTree(page)
      .getByRole('treeitem', { name: /^ContactPhones/ })
      .click({
        button: 'right',
      });
    await page.getByRole('menuitem', { name: 'Show in Relationship Designer' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Relationship Designer' }),
    ).toBeVisible();
    // Selected (details panel) after the designer's own initial layout.
    await expect(
      page.getByRole('complementary', { name: 'Selection details' }).getByRole('heading', {
        name: 'ContactPhones',
      }),
    ).toBeVisible();
  });

  test('shows routines, hides definitions the account may not read, and handles missing objects', async ({
    page,
  }) => {
    await connectToDemoDatabase(page, 'Routines');
    await page.goto('/schema?object=procedure%3Acontacts_by_status');
    const parameters = page.getByRole('table', { name: 'Parameters' });
    await expect(parameters.getByRole('row', { name: /wanted/ })).toContainText('IN');
    await expect(parameters.getByRole('row', { name: /matched/ })).toContainText('OUT');
    await expect(page.getByRole('main')).toContainText('reads sql data');

    // The demo routines belong to root; the dev account cannot read their bodies.
    await page.goto('/schema?object=function%3Afull_name&tab=definition');
    await expect(page.getByText(/does not show this definition/)).toBeVisible();

    await page.goto('/schema?object=table%3ANoSuchTable');
    await expect(page.getByText('Table not found')).toBeVisible();
    await page.getByRole('button', { name: 'Show database' }).click();
    await expect(page.getByRole('table', { name: 'Tables and views' })).toBeVisible();
  });
});
