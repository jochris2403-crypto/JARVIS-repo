import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useErdStore } from '@/stores/erd-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useQueryStore } from '@/stores/query-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { installFakeApi, type FakeApi } from '@/test/fake-api';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;
/** Renders the router location so tests can assert on navigation. */
function LocationProbe() {
  const current = useLocation();
  return <output data-testid="location">{`${current.pathname}${current.search}`}</output>;
}

const currentLocation = () => screen.getByTestId('location').textContent;

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  return user;
}

const workspaceTree = () => screen.getByRole('tree', { name: 'Schema of shop' });
const sidebarTree = () => screen.getByRole('tree', { name: 'Objects in shop' });
const item = (tree: HTMLElement, name: RegExp) => within(tree).getByRole('treeitem', { name });
const details = () =>
  screen.getByRole('region', { name: /^(Table|View|Stored procedure|Function|Trigger) / });

beforeEach(() => {
  useUiStore.setState({
    sidebarCollapsed: false,
    sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
    commandPaletteOpen: false,
  });
  useNotificationStore.setState({ items: [] });
  useSystemStore.setState({
    apiStatus: 'checking',
    health: null,
    latencyMs: null,
    lastCheckedAt: null,
    lastError: null,
  });
  useConnectionStore.getState().reset();
  useQueryStore.getState().ensureContext('reset');
  useErdStore.setState({ pendingFocus: null });
  api = installFakeApi({
    profiles: [
      {
        id: CONNECTION_ID,
        name: 'Shop DB',
        host: '127.0.0.1',
        port: 3306,
        user: 'app',
        database: 'shop',
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 10000,
        readOnly: false,
        engine: 'mysql',
        hasPassword: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastConnectedAt: '2026-01-01T00:00:00.000Z',
        connected: true,
        serverVersion: '8.0.45',
      },
    ],
  });
  useConnectionStore.setState({ activeId: CONNECTION_ID });
});

describe('Schematics', () => {
  it('shows the database and every object, then a table when chosen in the tree', async () => {
    const user = await renderAt('/schema');
    const objects = await screen.findByRole('table', { name: 'Objects' });
    expect(
      within(screen.getByLabelText('Database totals')).getByText('Procedures').nextElementSibling,
    ).toHaveTextContent('1');
    expect(within(objects).getByRole('row', { name: /^orders / })).toBeInTheDocument();
    expect(within(objects).getByRole('row', { name: /close_order/ })).toBeInTheDocument();

    await user.click(item(workspaceTree(), /^orders/));
    expect(currentLocation()).toBe('/schema?object=table%3Aorders');
    expect(screen.getByRole('heading', { level: 2, name: 'orders' })).toBeInTheDocument();
    expect(item(workspaceTree(), /^orders/)).toHaveAttribute('aria-selected', 'true');

    // The table's structure, editable in place.
    const columns = within(details()).getByRole('table', { name: 'Columns' });
    expect(within(columns).getByRole('row', { name: /customer_id/ })).toBeInTheDocument();
    expect(within(details()).getByRole('button', { name: /Add column/ })).toBeEnabled();

    await user.click(screen.getByRole('tab', { name: /Checks/ }));
    expect(currentLocation()).toContain('tab=checks');
    expect(screen.getByRole('table', { name: 'Checks' })).toHaveTextContent('chk_order_total');

    await user.click(screen.getByRole('tab', { name: /Foreign keys/ }));
    const foreignKeys = screen.getByRole('table', { name: 'Foreign keys' });
    expect(foreignKeys).toHaveTextContent('fk_order_customer');
    // Following the relationship opens the parent, which lists who references it.
    await user.click(within(foreignKeys).getByRole('button', { name: 'customers' }));
    expect(screen.getByRole('heading', { level: 2, name: 'customers' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Foreign keys/ }));
    expect(screen.getByRole('button', { name: 'orders' })).toBeInTheDocument();
  });

  it('opens a table from the object list', async () => {
    const user = await renderAt('/schema');
    const objects = await screen.findByRole('table', { name: 'Objects' });
    await user.click(within(objects).getByRole('button', { name: 'customers' }));
    expect(currentLocation()).toBe('/schema?object=table%3Acustomers');
  });

  it('opens sections and relationship targets from the tree', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    // Expand orders with its chevron-free keyboard path: focus, ArrowRight.
    item(workspaceTree(), /^orders/).focus();
    await user.keyboard('{ArrowRight}');
    expect(item(workspaceTree(), /^orders/)).toHaveAttribute('aria-expanded', 'true');
    await user.click(item(workspaceTree(), /^Indexes/));
    expect(currentLocation()).toBe('/schema?object=table%3Aorders&tab=indexes');
    expect(screen.getByRole('table', { name: 'Indexes' })).toHaveTextContent('idx_order_customer');
  });

  it('supports the WAI-ARIA tree keyboard pattern with a single tab stop', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    const tree = workspaceTree();
    const focusable = within(tree)
      .getAllByRole('treeitem')
      .filter((el) => el.tabIndex === 0);
    expect(focusable).toHaveLength(1);

    focusable[0]!.focus(); // the database
    await user.keyboard('{ArrowDown}'); // Tables
    expect(document.activeElement).toBe(item(tree, /^Tables/));
    await user.keyboard('{ArrowLeft}'); // collapse Tables
    expect(item(tree, /^Tables/)).toHaveAttribute('aria-expanded', 'false');
    expect(within(tree).queryByRole('treeitem', { name: /^customers/ })).toBeNull();
    await user.keyboard('{ArrowRight}{ArrowRight}'); // expand, then move to the first table
    expect(document.activeElement).toBe(item(tree, /^customers/));
    await user.keyboard('{ArrowLeft}'); // back to the parent group
    expect(document.activeElement).toBe(item(tree, /^Tables/));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(item(tree, /^Triggers/));
    await user.keyboard('{Home}{ArrowDown}{ArrowDown}{Enter}');
    expect(screen.getByRole('heading', { level: 2, name: 'customers' })).toBeInTheDocument();
  });

  it('searches table and column names and filters object types', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    const search = within(screen.getByRole('navigation', { name: 'Schema objects' })).getByRole(
      'searchbox',
    );

    await user.type(search, 'country');
    const tree = workspaceTree();
    expect(item(tree, /^customers/)).toBeInTheDocument();
    expect(item(tree, /^country/)).toBeInTheDocument();
    expect(within(tree).queryByRole('treeitem', { name: /^orders/ })).toBeNull();

    await user.clear(search);
    await user.click(screen.getAllByRole('button', { name: 'Filter object types' }).at(-1)!);
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Tables' }));
    await user.keyboard('{Escape}');
    expect(within(workspaceTree()).queryByRole('treeitem', { name: /^Tables/ })).toBeNull();
    expect(item(workspaceTree(), /^Views/)).toBeInTheDocument();
    // The sidebar tree has its own filter.
    expect(item(sidebarTree(), /^Tables/)).toBeInTheDocument();
  });

  it('shows routines with parameters and their definition', async () => {
    const user = await renderAt('/schema?object=procedure%3Aclose_order');
    await screen.findByRole('heading', { level: 2, name: 'close_order' });
    const parameters = screen.getByRole('table', { name: 'Parameters' });
    expect(within(parameters).getByRole('row', { name: /closed/ })).toHaveTextContent('OUT');
    expect(details()).toHaveTextContent('modifies sql data');

    await user.click(screen.getByRole('tab', { name: /Definition/ }));
    expect(await screen.findByLabelText('Definition of close_order')).toHaveTextContent(
      'CREATE PROCEDURE `close_order`',
    );
  });

  it('explains a definition hidden by privileges instead of failing', async () => {
    api.hiddenDefinitions = ['function:order_tax'];
    await renderAt('/schema?object=function%3Aorder_tax&tab=definition');
    expect(await screen.findByText(/does not show this definition/)).toBeInTheDocument();
  });

  it('counts rows exactly on request', async () => {
    const user = await renderAt('/schema?object=table%3Acustomers');
    await screen.findByRole('heading', { level: 2, name: 'customers' });
    await user.click(screen.getByRole('button', { name: 'Count exactly' }));
    expect(await within(details()).findByText(/1,234/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recount' })).toBeInTheDocument();
    expect(
      api.requests.some((r) => r.path.endsWith('/tables/customers/count') && r.method === 'POST'),
    ).toBe(true);
  });

  it('reports objects that no longer exist', async () => {
    const user = await renderAt('/schema?object=table%3Agone');
    expect(await screen.findByText('Table not found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show database' }));
    expect(currentLocation()).toBe('/schema');
  });
});

describe('object actions', () => {
  it('offers the same actions from the row menu, including the Holomap handoff', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    await user.click(within(workspaceTree()).getByRole('button', { name: 'Actions for orders' }));
    const menu = screen.getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent?.trim()),
    ).toEqual([
      'Open in Schematics',
      'Show definition',
      'Browse data',
      'Show in Holomap',
      'Add to query',
      'Count rows exactly',
      'Rename…',
      'Truncate…',
      'Drop…',
      'Copy name',
      'Copy SELECT statement',
      'Refresh schema',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Show in Holomap' }));
    expect(currentLocation()).toBe('/relationships?table=orders');
    await waitFor(() => expect(useErdStore.getState().selected).toEqual(['orders']));
  });

  it('opens the row menu from the keyboard (Shift+F10)', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    item(workspaceTree(), /^customers/).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(await screen.findByRole('menu')).toHaveTextContent('Table customers');
  });

  it('keeps "Add to query" on sidebar rows', async () => {
    const user = await renderAt('/overview');
    await screen.findByLabelText('Schema totals');
    await user.click(within(sidebarTree()).getByRole('button', { name: 'Add customers to query' }));
    expect(currentLocation()).toBe('/query');
    expect(useQueryStore.getState().builder.tables.map((t) => t.table)).toEqual(['customers']);
  });

  it('routines and triggers get only the actions that apply', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    await user.click(item(workspaceTree(), /^Triggers/));
    await user.click(
      within(workspaceTree()).getByRole('button', { name: 'Actions for trg_order_audit' }),
    );
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((m) => m.textContent?.trim()),
    ).toEqual(['Open in Schematics', 'Show definition', 'Copy name', 'Refresh schema']);
  });
});

describe('menus inside the tree', () => {
  it('keeps Enter inside a menu from also opening the focused row', async () => {
    const user = await renderAt('/schema');
    await screen.findByRole('table', { name: 'Objects' });
    item(workspaceTree(), /^customers/).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    await screen.findByRole('menu');
    // The menu opens with its first action focused; one step down is "Show definition".
    const focusedItem = () => {
      const el = document.activeElement;
      return el?.getAttribute('role') === 'menuitem' ? el.textContent?.trim() : null;
    };
    await waitFor(() => expect(focusedItem()).toBe('Open in Schematics'));
    await user.keyboard('{ArrowDown}');
    // Radix moves menu focus a tick after the key; wait for it as a person would.
    await waitFor(() => expect(focusedItem()).toBe('Show definition'));
    await user.keyboard('{Enter}');
    expect(currentLocation()).toBe('/schema?object=table%3Acustomers&tab=definition');
  });
});
