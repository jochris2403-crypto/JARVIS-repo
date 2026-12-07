import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@jarvis/shared';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { chooseOption } from '@/test/choose-option';
import { installFakeApi, type FakeApi } from '@/test/fake-api';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

function LocationProbe() {
  const current = useLocation();
  return <output data-testid="location">{`${current.pathname}${current.search}`}</output>;
}
const currentLocation = () => screen.getByTestId('location').textContent;

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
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
    ...overrides,
  };
}

function setup(overrides: Partial<ConnectionProfile> = {}) {
  api = installFakeApi({ profiles: [profile(overrides)] });
  useConnectionStore.setState({ activeId: CONNECTION_ID });
}

const databases = () => screen.findByRole('list', { name: 'Database list' });
const objects = () => screen.findByRole('table', { name: 'Objects' });
/** The innermost open dialog (a change dialog opens over the database manager). */
const dialog = () => screen.getAllByRole('dialog').at(-1)!;

/** Opens the database manager from the top-bar database picker. */
async function openDatabases(user: ReturnType<typeof userEvent.setup>, how = 'Manage databases…') {
  await user.click(
    await screen.findByRole('button', { name: /^(Active database|Select a database)/ }),
  );
  await user.click(await screen.findByRole('button', { name: how }));
  return databases();
}

async function openActions(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(within(await objects()).getByRole('button', { name: `Actions for ${name}` }));
}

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
});

describe('objects in Schematics and databases in the top bar', () => {
  it('lists databases with their statistics and every object with real metadata', async () => {
    setup();
    const user = renderAt('/schema');
    const list = await openDatabases(user);
    const shop = await within(list).findByRole('button', { name: 'Use database shop' });
    await waitFor(() =>
      expect(shop).toHaveTextContent('2 tables · 1 view · 2 routines · 1 trigger'),
    );
    // System databases are hidden until asked for.
    expect(within(list).queryByText('information_schema')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Show system databases/ }));
    expect(within(list).getByText('information_schema')).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const table = await objects();
    expect(within(table).getAllByRole('row')).toHaveLength(7); // header + 6 objects
    expect(within(table).getByRole('row', { name: /close_order/ })).toHaveTextContent(
      '(IN order_id int unsigned, OUT closed tinyint(1))',
    );
    expect(within(table).getByRole('row', { name: /trg_order_audit/ })).toHaveTextContent(
      'AFTER INSERT on orders',
    );

    await user.click(screen.getByRole('radio', { name: /Views/ }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await user.click(screen.getByRole('radio', { name: /All/ }));
    await user.type(screen.getByRole('textbox', { name: 'Search objects' }), 'country');
    // Column names are searchable too.
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByRole('row', { name: /customers/ })).toBeInTheDocument();
  });

  it('opens a table from its row menu', async () => {
    setup();
    const user = renderAt('/schema');
    await openActions(user, 'orders');
    await user.click(screen.getByRole('menuitem', { name: 'Open' }));
    expect(currentLocation()).toBe('/schema?object=table%3Aorders');
  });

  it.each([
    ['Rename…', '/schema?object=table%3Aorders&action=rename'],
    ['Drop…', '/schema?object=table%3Aorders&action=drop'],
  ])('links %s to %s', async (item, path) => {
    setup();
    const user = renderAt('/schema');
    await openActions(user, 'orders');
    await user.click(screen.getByRole('menuitem', { name: item }));
    expect(currentLocation()).toBe(path);
  });

  it('opens "Create table" as a Schematics dialog', async () => {
    setup();
    const user = renderAt('/schema');
    await objects();
    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Table…' }));
    expect(currentLocation()).toBe('/schema?action=create');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('creates a database after previewing its SQL', async () => {
    setup();
    const user = renderAt('/schema');
    // "New database…" opens the manager with the create form showing.
    await user.click(await screen.findByRole('button', { name: /^Active database/ }));
    await user.click(await screen.findByRole('button', { name: 'New database…' }));
    await user.type(within(await screen.findByRole('dialog')).getByLabelText('Name'), 'analytics');
    await chooseOption(
      user,
      within(dialog()).getByRole('combobox', { name: 'Collation' }),
      'utf8mb4_bin',
    );
    await user.click(within(dialog()).getByRole('button', { name: 'Review SQL' }));
    expect(await within(dialog()).findByLabelText('SQL to run')).toHaveTextContent(
      'CREATE DATABASE `analytics`',
    );
    expect(api.manageApplied).toHaveLength(0);
    await user.click(within(dialog()).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    expect(api.manageApplied).toEqual([
      { action: 'createDatabase', name: 'analytics', collation: 'utf8mb4_bin' },
    ]);
    expect(
      await within(await databases()).findByRole('button', { name: 'Use database analytics' }),
    ).toBeInTheDocument();
  });

  it('drops the active database only after its name is typed, then deselects it', async () => {
    // Not the connection's default database (that one cannot be dropped).
    setup({ database: undefined });
    useConnectionStore.setState({ lastDatabase: { [CONNECTION_ID]: 'shop' } });
    const user = renderAt('/schema');
    await objects();
    const list = await openDatabases(user);
    await user.click(within(list).getByRole('button', { name: 'Drop database shop' }));
    const apply = await within(dialog()).findByRole('button', { name: /Apply/ });
    expect(within(dialog()).getByText('This cannot be undone.')).toBeInTheDocument();
    expect(apply).toBeDisabled();
    await user.type(within(dialog()).getByLabelText('Type shop to confirm'), 'sho');
    expect(apply).toBeDisabled();
    await user.type(within(dialog()).getByLabelText('Type shop to confirm'), 'p');
    await user.click(apply);
    await waitFor(() => expect(useConnectionStore.getState().activeDatabase).toBeNull());
    expect(api.manageApplied).toEqual([{ action: 'dropDatabase', name: 'shop' }]);
    expect((await screen.findAllByText('Select a database')).length).toBeGreaterThan(0);
    expect(useConnectionStore.getState().lastDatabase[CONNECTION_ID]).toBeUndefined();
  });

  it("never offers to drop system databases or the connection's default", async () => {
    setup();
    const user = renderAt('/schema');
    const list = await openDatabases(user);
    await user.click(screen.getByRole('checkbox', { name: /Show system databases/ }));
    await within(list).findByText('information_schema');
    expect(within(list).queryByRole('button', { name: /^Drop database/ })).not.toBeInTheDocument();
  });

  it('creates a view and shows MySQL errors from apply', async () => {
    setup();
    const user = renderAt('/schema');
    await objects();
    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'View…' }));
    await user.type(within(dialog()).getByLabelText('Name'), 'big_orders');
    await user.type(
      within(dialog()).getByLabelText('SELECT statement'),
      'SELECT id FROM orders WHERE total > 100',
    );
    await chooseOption(
      user,
      within(dialog()).getByRole('combobox', { name: 'Algorithm' }),
      'MERGE',
    );
    await user.click(within(dialog()).getByRole('button', { name: 'Review SQL' }));
    api.manageApplyError = {
      status: 400,
      code: 'DB_QUERY_FAILED',
      message: 'CREATE VIEW command denied — This needs the CREATE VIEW privilege.',
    };
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(
      'This needs the CREATE VIEW privilege',
    );
    api.manageApplyError = null;
    await user.click(within(dialog()).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.manageApplied).toHaveLength(1));
    expect(api.manageApplied[0]).toMatchObject({
      action: 'createView',
      database: 'shop',
      name: 'big_orders',
      select: 'SELECT id FROM orders WHERE total > 100',
      algorithm: 'MERGE',
      orReplace: false,
    });
  });

  it('builds a procedure from parameters, characteristics and body', async () => {
    setup();
    const user = renderAt('/schema');
    await objects();
    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Stored procedure…' }));
    const d = dialog();
    await user.type(within(d).getByLabelText('Name'), 'archive');
    await user.click(within(d).getByRole('button', { name: 'Add parameter' }));
    await chooseOption(
      user,
      within(d).getByRole('combobox', { name: 'Mode of parameter 1' }),
      'INOUT',
    );
    await user.type(within(d).getByLabelText('Name of parameter 1'), 'cutoff');
    await user.type(within(d).getByLabelText('Type of parameter 1'), 'enum(1)');
    expect(within(d).getByRole('button', { name: 'Review SQL' })).toBeDisabled();
    await user.clear(within(d).getByLabelText('Type of parameter 1'));
    await user.type(within(d).getByLabelText('Type of parameter 1'), 'date');
    await user.type(within(d).getByLabelText('Body'), 'DELETE FROM orders WHERE id < 0');
    await user.click(within(d).getByRole('checkbox', { name: 'Deterministic' }));
    await user.click(within(d).getByRole('button', { name: 'Review SQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.manageApplied).toHaveLength(1));
    expect(api.manageApplied[0]).toMatchObject({
      action: 'createRoutine',
      kind: 'procedure',
      name: 'archive',
      parameters: [{ name: 'cutoff', mode: 'INOUT', type: 'date' }],
      deterministic: true,
      body: 'DELETE FROM orders WHERE id < 0',
    });
    expect(api.manageApplied[0]).not.toHaveProperty('returns');
  });

  it('truncates a table only with typed confirmation', async () => {
    setup();
    const user = renderAt('/schema');
    await openActions(user, 'customers');
    await user.click(screen.getByRole('menuitem', { name: 'Truncate…' }));
    const apply = await within(dialog()).findByRole('button', { name: /Apply/ });
    expect(apply).toBeDisabled();
    await user.type(within(dialog()).getByLabelText('Type customers to confirm'), 'customers');
    await user.click(apply);
    await waitFor(() =>
      expect(api.manageApplied).toEqual([
        { action: 'truncateTable', database: 'shop', table: 'customers' },
      ]),
    );
  });

  it('drops a trigger and shows a routine definition', async () => {
    setup();
    const user = renderAt('/schema');
    await openActions(user, 'order_tax');
    await user.click(screen.getByRole('menuitem', { name: 'Show definition' }));
    expect(await within(dialog()).findByLabelText('Definition of order_tax')).toHaveTextContent(
      'CREATE FUNCTION `order_tax`',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openActions(user, 'trg_order_audit');
    await user.click(screen.getByRole('menuitem', { name: 'Drop…' }));
    await user.click(await within(dialog()).findByRole('button', { name: /Apply/ }));
    await waitFor(() =>
      expect(api.manageApplied).toEqual([
        { action: 'dropTrigger', database: 'shop', name: 'trg_order_audit' },
      ]),
    );
  });

  it('offers no changes on a read-only connection', async () => {
    setup({ readOnly: true });
    const user = renderAt('/schema');
    await objects();
    expect(screen.getByText(/Read-only: changes are disabled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create/ })).not.toBeInTheDocument();
    await openActions(user, 'orders');
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Truncate…' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    const list = await openDatabases(user);
    expect(screen.queryByRole('button', { name: 'New database…' })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /^Drop database/ })).not.toBeInTheDocument();
  });
});
