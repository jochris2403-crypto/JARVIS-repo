import type { HistoryEntry, SavedQuery } from '@jarvis/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useHistoryStore } from '@/features/history/history-store';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { chooseOption } from '@/test/choose-option';
import { installFakeApi, type FakeApi } from '@/test/fake-api';
import { useSavedStore } from './saved-store';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const sidebar = () => screen.getByRole('complementary', { name: 'Sidebar' });
const steps = () => screen.getByLabelText('Query steps');
const historyPosts = () => api.requests.filter((r) => r.path === '/history' && r.method === 'POST');

function saved(overrides: Partial<SavedQuery>): SavedQuery {
  return {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Customers',
    description: '',
    folderId: null,
    connectionId: CONNECTION_ID,
    database: 'shop',
    mode: 'sql',
    sql: 'SELECT 1',
    builder: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function historyEntry(overrides: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    connectionId: CONNECTION_ID,
    database: 'shop',
    mode: 'sql',
    sql: 'SELECT 1',
    builder: null,
    startedAt: '2026-01-01T10:00:00.000Z',
    durationMs: 5,
    status: 'success',
    statement: 'SELECT',
    rowCount: 1,
    affectedRows: null,
    errorMessage: null,
    errorCode: null,
    recordedAt: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  useUiStore.setState({
    sidebarCollapsed: false,
    sidebarSections: { ...DEFAULT_SIDEBAR_SECTIONS, saved: true, recent: true },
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
  useSqlStore.setState({
    mode: 'visual',
    text: '',
    run: { status: 'idle' },
    pendingWrite: null,
    contextKey: null,
  });
  useSavedStore.setState({
    folders: [],
    queries: [],
    status: 'idle',
    dialog: null,
    openedId: null,
  });
  useHistoryStore.setState({ recent: [], recentStatus: 'idle', dialogOpen: false });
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

describe('query history', () => {
  it('records a visual run with its builder state and lists it in Recent activity', async () => {
    const user = renderAt('/query?mode=visual');
    await screen.findByRole('heading', { level: 1, name: 'Workshop' });
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await waitFor(() =>
      expect(screen.getByLabelText('SQL statement')).toHaveTextContent('FROM customers'),
    );
    await user.click(screen.getAllByRole('button', { name: 'Run query' })[0]!);
    await screen.findByText('2 rows');

    await waitFor(() => expect(historyPosts()).toHaveLength(1));
    const body = historyPosts()[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      connectionId: CONNECTION_ID,
      database: 'shop',
      mode: 'visual',
      status: 'success',
      rowCount: 2,
    });
    expect(body).not.toHaveProperty('rows');
    const builder = body.builder as { version: number; state: { tables: { table: string }[] } };
    expect(builder.version).toBe(1);
    expect(builder.state.tables[0]!.table).toBe('customers');

    const recent = within(sidebar()).getByRole('list', { name: 'Recent queries' });
    expect(within(recent).getByText(/FROM customers/)).toBeInTheDocument();
  });

  it('records typed SQL runs', async () => {
    const user = renderAt('/query?mode=visual');
    await user.click(await screen.findByRole('radio', { name: 'SQL' }));
    await user.type(screen.getByRole('textbox', { name: 'SQL statement' }), 'SELECT 42 AS n');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(historyPosts()).toHaveLength(1));
    expect(historyPosts()[0]!.body).toMatchObject({
      mode: 'sql',
      sql: 'SELECT 42 AS n',
      status: 'success',
      statement: 'SELECT',
      rowCount: 1,
    });
  });

  it('searches, filters, reopens, deletes and clears in the history panel', async () => {
    api.library.history = [
      historyEntry({
        id: '30000000-0000-4000-8000-000000000001',
        sql: 'SELECT name FROM customers',
      }),
      historyEntry({
        id: '30000000-0000-4000-8000-000000000002',
        sql: 'SELECT nope FROM orders',
        status: 'error',
        errorMessage: "Unknown column 'nope'",
        rowCount: null,
      }),
    ];
    const user = renderAt('/overview');
    await user.click(await within(sidebar()).findByRole('button', { name: 'View all history' }));
    const dialog = await screen.findByRole('dialog');
    const entries = await within(dialog).findByRole('list', { name: 'History entries' });
    expect(within(entries).getAllByRole('listitem')).toHaveLength(2);
    expect(within(entries).getByText("Unknown column 'nope'")).toBeInTheDocument();

    await chooseOption(user, within(dialog).getByLabelText('Status'), 'Failed');
    await waitFor(() => expect(within(entries).getAllByRole('listitem')).toHaveLength(1));
    expect(api.requests.some((r) => r.path.includes('status=error'))).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(within(entries).getAllByRole('listitem')).toHaveLength(2));

    await user.type(within(dialog).getByLabelText('Search history'), 'customers');
    await waitFor(() => expect(within(entries).getAllByRole('listitem')).toHaveLength(1));
    await user.clear(within(dialog).getByLabelText('Search history'));
    await waitFor(() => expect(within(entries).getAllByRole('listitem')).toHaveLength(2));

    const failed = within(entries).getAllByRole('listitem')[0]!;
    await user.click(within(failed).getByRole('button', { name: 'Delete from history' }));
    await waitFor(() => expect(api.library.history).toHaveLength(1));

    await user.click(within(dialog).getByRole('button', { name: 'Clear all history' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Clear history' }));
    await waitFor(() => expect(api.library.history).toHaveLength(0));
    expect(
      await within(screen.getByRole('dialog')).findByText('No queries yet'),
    ).toBeInTheDocument();
  });

  it('reopens a SQL entry in the editor', async () => {
    api.library.history = [historyEntry({ sql: 'SHOW TABLES' })];
    const user = renderAt('/overview');
    await user.click(await within(sidebar()).findByRole('button', { name: 'View all history' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Open in builder' }));
    expect(await screen.findByRole('textbox', { name: 'SQL statement' })).toHaveValue(
      'SHOW TABLES',
    );
  });
});

describe('saved queries', () => {
  it('saves a visual query into a new folder and reopens it visually', async () => {
    const user = renderAt('/query?mode=visual');
    await screen.findByRole('heading', { level: 1, name: 'Workshop' });
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'orders');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('orders');
    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'All orders');
    await chooseOption(user, within(dialog).getByLabelText('Folder'), 'New folder…');
    await user.type(within(dialog).getByLabelText('New folder name'), 'Reports');
    await user.click(within(dialog).getByRole('button', { name: 'Save query' }));

    await waitFor(() => expect(api.library.queries).toHaveLength(1));
    const [query] = api.library.queries;
    expect(query).toMatchObject({ name: 'All orders', mode: 'visual', database: 'shop' });
    expect(query!.folderId).toBe(api.library.folders[0]!.id);
    expect((query!.builder!.state as { tables: { table: string }[] }).tables[0]!.table).toBe(
      'orders',
    );

    const list = within(sidebar()).getByRole('list', { name: 'Saved queries' });
    expect(within(list).getByText('Reports')).toBeInTheDocument();

    // Start over, then reopen the saved query: the builder state comes back.
    useQueryStore.getState().clear();
    await waitFor(() => expect(within(steps()).queryByText('orders')).not.toBeInTheDocument());
    await user.click(within(list).getByRole('button', { name: 'Open All orders' }));
    await waitFor(() =>
      expect(screen.getByLabelText('SQL statement')).toHaveTextContent('FROM orders'),
    );
    expect(useQueryStore.getState().builder.tables.map((t) => t.table)).toEqual(['orders']);
  });

  it('offers to update the saved query that is open, and only that one', async () => {
    api.library.queries = [saved({ name: 'Tables', sql: 'SHOW TABLES' })];
    api.library.history = [historyEntry({ sql: 'SELECT 7' })];
    const user = renderAt('/overview');
    const list = await within(sidebar()).findByRole('list', { name: 'Saved queries' });
    await user.click(within(list).getByRole('button', { name: 'Open Tables' }));
    await screen.findByRole('textbox', { name: 'SQL statement' });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Update “Tables”' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // Opening something else from the history forgets the saved query.
    const recent = within(sidebar()).getByRole('list', { name: 'Recent queries' });
    await user.click(within(recent).getByRole('button', { name: /SELECT 7/ }));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'SQL statement' })).toHaveValue('SELECT 7'),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: /Update/ })).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('SELECT 7');
  });

  it('opens a visual query whose builder state no longer fits as SQL text', async () => {
    api.library.queries = [
      saved({
        name: 'Legacy',
        mode: 'visual',
        sql: 'SELECT * FROM `orders`',
        builder: { version: 1, state: { tables: 'not a list' } },
      }),
    ];
    const user = renderAt('/overview');
    const list = await within(sidebar()).findByRole('list', { name: 'Saved queries' });
    await user.click(within(list).getByRole('button', { name: 'Open Legacy' }));
    expect(await screen.findByRole('textbox', { name: 'SQL statement' })).toHaveValue(
      'SELECT * FROM `orders`',
    );
    expect(await screen.findByText('Opened as SQL')).toBeInTheDocument();
  });

  it('renames, duplicates, searches and deletes saved queries', async () => {
    api.library.queries = [
      saved({ name: 'Customers' }),
      saved({
        id: '20000000-0000-4000-8000-000000000002',
        name: 'Orders',
        sql: 'SELECT * FROM orders',
      }),
    ];
    const user = renderAt('/overview');
    const list = await within(sidebar()).findByRole('list', { name: 'Saved queries' });

    await user.type(within(sidebar()).getByLabelText('Search saved queries'), 'orders');
    expect(within(list).queryByText('Customers')).not.toBeInTheDocument();
    await user.clear(within(sidebar()).getByLabelText('Search saved queries'));

    await user.click(within(list).getByRole('button', { name: 'Actions for Customers' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    const rename = await screen.findByRole('dialog');
    await user.clear(within(rename).getByLabelText('Name'));
    await user.type(within(rename).getByLabelText('Name'), 'Clients');
    await user.click(within(rename).getByRole('button', { name: 'Rename' }));
    expect(await within(list).findByText('Clients')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Actions for Clients' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    expect(await within(list).findByText('Clients (copy)')).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Actions for Orders' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete query' }),
    );
    await waitFor(() => expect(within(list).queryByText('Orders')).not.toBeInTheDocument());
    expect(api.library.queries.map((q) => q.name).sort()).toEqual(['Clients', 'Clients (copy)']);
  });
});
