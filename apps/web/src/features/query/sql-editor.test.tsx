import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { installFakeApi, type FakeApi } from '@/test/fake-api';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

function profile(readOnly: boolean) {
  return {
    id: CONNECTION_ID,
    name: 'Shop DB',
    host: '127.0.0.1',
    port: 3306,
    user: 'app',
    database: 'shop',
    ssl: { enabled: false, rejectUnauthorized: true },
    connectTimeoutMs: 10000,
    readOnly,
    engine: 'mysql' as const,
    hasPassword: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastConnectedAt: '2026-01-01T00:00:00.000Z',
    connected: true,
    serverVersion: '8.0.45',
  };
}

async function renderSqlMode(readOnly = false) {
  api = installFakeApi({ profiles: [profile(readOnly)] });
  useConnectionStore.setState({ activeId: CONNECTION_ID });
  render(
    <MemoryRouter initialEntries={['/query']}>
      <AppRoutes />
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'SQL' }));
  return user;
}

const editor = () => screen.getByRole('textbox', { name: 'SQL statement' });
const sqlRequests = () => api.requests.filter((r) => r.path.endsWith('/sql/execute'));

beforeEach(() => {
  useConnectionStore.getState().reset();
  useQueryStore.getState().ensureContext('reset');
  useSqlStore.setState({
    mode: 'visual',
    text: '',
    run: { status: 'idle' },
    pendingWrite: null,
    contextKey: null,
  });
});

describe('typed SQL', () => {
  it('runs a typed SELECT straight away and shows its rows', async () => {
    const user = await renderSqlMode();
    await user.type(editor(), 'SELECT COUNT(*) AS n FROM customers;');
    await user.keyboard('{Control>}{Enter}{/Control}');

    const results = await screen.findByRole('region', { name: 'Results' });
    expect(await within(results).findByText('42')).toBeInTheDocument();
    expect(sqlRequests()).toHaveLength(1);
    expect(sqlRequests()[0]!.body).toMatchObject({
      sql: 'SELECT COUNT(*) AS n FROM customers',
      confirmWrite: false,
    });
  });

  it('asks before an UPDATE, then runs it and reports the affected rows', async () => {
    const user = await renderSqlMode();
    api.sqlResult = {
      kind: 'ok',
      statement: 'UPDATE',
      affectedRows: 3,
      changedRows: 2,
      insertId: null,
      warningCount: 0,
      info: 'Rows matched: 3  Changed: 2  Warnings: 0',
      schemaChanged: false,
      durationMs: 5,
    };
    await user.type(editor(), "UPDATE customers SET country = 'FR'");
    await user.click(screen.getByRole('button', { name: /^Run/ }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Run this UPDATE statement/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no WHERE clause/)).toBeInTheDocument();
    // Nothing is sent until the user confirms.
    expect(sqlRequests()).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Run UPDATE' }));
    expect(await screen.findByText(/3 rows updated \(2 actually changed\)/)).toBeInTheDocument();
    expect(sqlRequests()).toHaveLength(1);
    expect(sqlRequests()[0]!.body).toMatchObject({ confirmWrite: true });
  });

  it('does not run a write when the confirmation is cancelled', async () => {
    const user = await renderSqlMode();
    await user.type(editor(), 'DELETE FROM customers WHERE id = 1');
    await user.click(screen.getByRole('button', { name: /^Run/ }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(sqlRequests()).toHaveLength(0);
  });

  it('runs only the selected statement', async () => {
    const user = await renderSqlMode();
    await user.type(editor(), 'SELECT 1;{Enter}INSERT INTO customers (name) VALUES (1)');
    const el = editor() as HTMLTextAreaElement;
    el.setSelectionRange(0, 'SELECT 1;'.length);
    fireEvent.select(el);
    await user.click(await screen.findByRole('button', { name: /Run selection/ }));
    await waitFor(() => expect(sqlRequests()).toHaveLength(1));
    expect(sqlRequests()[0]!.body).toMatchObject({ sql: 'SELECT 1' });
  });

  it('shows the read-only refusal without asking for confirmation', async () => {
    const user = await renderSqlMode(true);
    expect(screen.getByText(/Read-only connection/)).toBeInTheDocument();
    await user.type(editor(), 'DELETE FROM customers WHERE id = 1');
    await user.click(screen.getByRole('button', { name: /^Run/ }));
    expect(await screen.findByText('Not allowed on a read-only connection')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('returns to the visual builder when a table is added from the Explorer', async () => {
    const user = await renderSqlMode();
    expect(editor()).toBeInTheDocument();
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    await user.click(await within(sidebar).findByRole('button', { name: 'Add orders to query' }));
    expect(await screen.findByLabelText('Query steps')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Build' })).toHaveAttribute('aria-checked', 'true');
  });

  it('refuses several statements before asking to confirm', async () => {
    const user = await renderSqlMode();
    await user.type(editor(), 'SELECT 1; DELETE FROM customers');
    await user.click(screen.getByRole('button', { name: /^Run/ }));
    expect(await screen.findByText(/one statement at a time/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sqlRequests()).toHaveLength(0);
  });

  it('opens the builder’s generated SQL in the editor', async () => {
    api = installFakeApi({ profiles: [profile(false)] });
    useConnectionStore.setState({ activeId: CONNECTION_ID });
    useSqlStore.getState().openInEditor('SELECT * FROM `shop`.`customers`');
    render(
      <MemoryRouter initialEntries={['/query']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('textbox', { name: 'SQL statement' })).toHaveValue(
      'SELECT * FROM `shop`.`customers`',
    );
  });
});
