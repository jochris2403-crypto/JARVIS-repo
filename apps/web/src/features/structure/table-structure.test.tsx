import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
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
const currentLocation = () => decodeURIComponent(screen.getByTestId('location').textContent ?? '');

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const requestsTo = (suffix: string) => api.requests.filter((r) => r.path.endsWith(suffix));
const lastChange = (suffix: string) =>
  (requestsTo(suffix).at(-1)?.body as { change: Record<string, unknown> } | undefined)?.change;

/** Waits for the server preview (the button is disabled until it arrives), then reviews. */
async function review(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  const button = within(dialog).getByRole('button', { name: 'Review change' });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
}

function install(readOnly = false) {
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
        readOnly,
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
  install();
});

describe('table structure in Schematics', () => {
  it('picks a table from the list and shows its columns, keys and checks', async () => {
    const user = renderAt('/schema');
    const objects = await screen.findByRole('table', { name: 'Objects' });
    await user.click(within(objects).getByRole('button', { name: 'orders' }));
    expect(currentLocation()).toBe('/schema?object=table:orders');
    const columns = await screen.findByRole('table', { name: 'Columns' });
    expect(within(columns).getByText('customer_id')).toBeInTheDocument();
    expect(within(columns).getByText('decimal(10,2)')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Foreign keys/ }));
    expect(await screen.findByText('fk_order_customer')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Checks/ }));
    expect(await screen.findByText('(`total` >= 0)')).toBeInTheDocument();
  });

  it('shows a view without structural changes', async () => {
    renderAt('/schema?object=view:recent_orders');
    expect(await screen.findByRole('tab', { name: /Definition/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add column' })).not.toBeInTheDocument();
  });

  it('still opens old Table Structure links', async () => {
    renderAt('/structure?table=orders');
    await waitFor(() => expect(currentLocation()).toBe('/schema?object=table:orders'));
    expect(await screen.findByRole('table', { name: 'Columns' })).toBeInTheDocument();
  });

  it('drops a column only after review and acknowledgement, then refreshes the schema', async () => {
    const user = renderAt('/schema?object=table:orders');
    await user.click(await screen.findByRole('button', { name: 'Drop column total' }));
    const dialog = await screen.findByRole('dialog');
    // The server's SQL and explanation are shown before anything runs.
    expect(await within(dialog).findByText(/Permanently deletes total/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Generated SQL')).toHaveTextContent('DROP COLUMN `total`');
    expect(lastChange('/structure/preview')).toEqual({
      kind: 'dropColumn',
      table: 'orders',
      column: 'total',
    });
    const apply = within(dialog).getByRole('button', { name: 'Drop column' });
    expect(apply).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    const schemaReads = requestsTo('/schema').length;
    await user.click(apply);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo('/structure/apply').at(-1)?.body).toMatchObject({
      confirm: true,
      expectedStatements: ['ALTER TABLE `shop`.`orders` DROP COLUMN `total`'],
    });
    await waitFor(() => expect(requestsTo('/schema').length).toBeGreaterThan(schemaReads));
  });

  it('shows MySQL errors and keeps the dialog open', async () => {
    api.structurePreview = {
      statements: ['ALTER …'],
      risk: 'safe',
      explanations: ['Adds an index.'],
    };
    api.structureApplyError = {
      status: 400,
      code: 'DB_QUERY_FAILED',
      message: "Duplicate entry 'X' for key 'uq'",
    };
    const user = renderAt('/schema?object=table:customers');
    await user.click(await screen.findByRole('tab', { name: /Indexes/ }));
    await user.click(screen.getByRole('button', { name: 'Add unique constraint' }));
    const dialog = await screen.findByRole('dialog');
    await chooseOption(user, within(dialog).getByRole('combobox', { name: 'Column 1' }), 'country');
    await review(user, dialog);
    expect(lastChange('/structure/preview')).toEqual({
      kind: 'addIndex',
      table: 'customers',
      name: null,
      indexKind: 'unique',
      columns: [{ column: 'country', length: null }],
    });
    await user.click(within(dialog).getByRole('button', { name: 'Add unique constraint' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Duplicate entry/);
  });

  it('adds a column described by the form', async () => {
    api.structurePreview = { statements: ['ALTER …'], risk: 'safe', explanations: ['Adds it.'] };
    const user = renderAt('/schema?object=table:customers');
    await user.click(await screen.findByRole('button', { name: 'Add column' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'score');
    await chooseOption(user, within(dialog).getByRole('combobox', { name: 'Type' }), 'DECIMAL');
    await user.click(within(dialog).getByLabelText('Allow NULL'));
    await chooseOption(
      user,
      within(dialog).getByRole('combobox', { name: 'Position' }),
      'after:name',
    );
    await waitFor(() =>
      expect(lastChange('/structure/preview')).toMatchObject({
        kind: 'addColumn',
        table: 'customers',
        column: {
          name: 'score',
          type: { name: 'DECIMAL', length: 10, scale: 2 },
          nullable: false,
          default: { kind: 'none' },
        },
        position: { kind: 'after', column: 'name' },
      }),
    );
    await review(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Add column' }));
    await waitFor(() => expect(requestsTo('/structure/apply')).toHaveLength(1));
  });

  it('opens the drop-table dialog from the URL and requires typing the name', async () => {
    const user = renderAt('/schema?object=table:orders&action=drop');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('Generated SQL')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox'));
    const apply = within(dialog).getByRole('button', { name: 'Drop table' });
    expect(apply).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type the name to confirm'), 'orders');
    await user.click(apply);
    await waitFor(() => expect(currentLocation()).toBe('/schema'));
    expect(lastChange('/structure/apply')).toEqual({ kind: 'dropTable', table: 'orders' });
  });

  it('renames a table from the URL and lands on the new name', async () => {
    api.structurePreview = {
      statements: ['RENAME …'],
      risk: 'caution',
      explanations: ['Renames.'],
    };
    const user = renderAt('/schema?object=table:customers&action=rename');
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('New name');
    await user.clear(input);
    await user.type(input, 'clients');
    await review(user, dialog);
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Rename table' }));
    await waitFor(() => expect(currentLocation()).toBe('/schema?object=table:clients'));
  });

  it('creates a table from the grid editor via ?action=create', async () => {
    api.structurePreview = { statements: ['CREATE …'], risk: 'safe', explanations: ['Creates.'] };
    const user = renderAt('/schema?action=create');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Table name'), 'items');
    await user.click(within(dialog).getByRole('button', { name: 'Add column' }));
    await user.type(within(dialog).getByLabelText('Column 2 name'), 'state');
    await chooseOption(
      user,
      within(dialog).getByRole('combobox', { name: 'Column 2 type' }),
      'ENUM',
    );
    await user.type(within(dialog).getByLabelText('Column 2 size'), "new, 'a,b'");
    await waitFor(() =>
      expect(lastChange('/structure/preview')).toMatchObject({
        kind: 'createTable',
        table: 'items',
        primaryKey: ['id'],
        engine: 'InnoDB',
        columns: [
          {
            name: 'id',
            type: { name: 'INT', unsigned: true },
            autoIncrement: true,
            nullable: false,
          },
          { name: 'state', type: { name: 'ENUM', values: ['new', 'a,b'] } },
        ],
      }),
    );
    await review(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Create table' }));
    await waitFor(() => expect(currentLocation()).toBe('/schema?object=table:items'));
  });

  it('cannot change anything on a read-only connection', async () => {
    useConnectionStore.getState().reset();
    install(true);
    renderAt('/schema?object=table:orders');
    expect(await screen.findByRole('button', { name: 'Drop column total' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Drop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
  });

  it('re-previews after a CONFLICT instead of retrying stale SQL', async () => {
    api.structureApplyError = {
      status: 409,
      code: 'CONFLICT',
      message: 'The table has changed since this preview.',
    };
    const user = renderAt('/schema?object=table:orders');
    await user.click(await screen.findByRole('button', { name: 'Drop column total' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText('Generated SQL');
    await user.click(within(dialog).getByRole('checkbox'));
    const previews = requestsTo('/structure/preview').length;
    await user.click(within(dialog).getByRole('button', { name: 'Drop column' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/changed since/);
    await waitFor(() => expect(requestsTo('/structure/preview').length).toBeGreaterThan(previews));
    // The new SQL has to be acknowledged again.
    expect(within(dialog).getByRole('checkbox')).not.toBeChecked();
  });

  it('is where the Workshop structure link lands', async () => {
    const user = renderAt('/query?mode=browse&table=orders');
    await user.click(await screen.findByRole('button', { name: 'Structure' }));
    expect(currentLocation()).toBe('/schema?object=table:orders');
    expect(await screen.findByRole('table', { name: 'Columns' })).toBeInTheDocument();
  });
});
