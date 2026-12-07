import type { ConnectionProfile } from '@jarvis/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { chooseOption } from '@/test/choose-option';
import { installFakeApi, type FakeApi } from '@/test/fake-api';
import { resetDataStore } from '../data-store';
import { resetPendingStore } from './pending-store';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

const profile = (readOnly: boolean): ConnectionProfile => ({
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
});

function setup(readOnly = false) {
  api = installFakeApi({ profiles: [profile(readOnly)] });
  useConnectionStore.setState({ activeId: CONNECTION_ID });
}

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const grid = () => screen.getByRole('grid');
const dataRows = () =>
  within(grid())
    .getAllByRole('row')
    .filter(
      (r) =>
        r.getAttribute('aria-rowindex') !== '1' &&
        r.getAttribute('aria-label') !== 'Column filters',
    );
const changeRequests = (step: 'preview' | 'apply') =>
  api.requests.filter((r) => r.path.endsWith(`/changes/${step}`));

beforeEach(() => {
  for (const [prop, value] of [
    ['clientHeight', 800],
    ['clientWidth', 1200],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
  }
  useUiStore.setState({
    sidebarCollapsed: false,
    sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
    commandPaletteOpen: false,
  });
  useNotificationStore.setState({ items: [] });
  useConnectionStore.getState().reset();
  resetDataStore();
  resetPendingStore();
});

afterAll(() => {
  for (const prop of ['clientHeight', 'clientWidth'] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 0 });
  }
});

describe('record editing', () => {
  it('edits a cell in the grid, previews the statement and applies it in one transaction', async () => {
    setup();
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));

    await user.dblClick(within(dataRows()[0]!).getByText('Customer 1'));
    const editor = screen.getByRole('textbox', { name: 'Edit name' });
    await user.clear(editor);
    await user.type(editor, 'Ada Lovelace{Enter}');

    // Staged, not saved: shown in the grid and in the pending bar.
    const bar = screen.getByRole('region', { name: 'Pending changes' });
    expect(within(bar).getByText('1 pending change')).toBeInTheDocument();
    expect(within(bar).getByText('1 row to update')).toBeInTheDocument();
    expect(
      within(dataRows()[0]!).getByText('Ada Lovelace').closest('[data-pending]'),
    ).not.toBeNull();
    expect(changeRequests('apply')).toHaveLength(0);

    await user.click(within(bar).getByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    const statement = await within(dialog).findByRole('listitem', { name: 'Statement 1' });
    expect(within(statement).getByText('affects 1 row')).toBeInTheDocument();
    expect(changeRequests('preview')[0]!.body).toEqual({
      changes: [
        {
          kind: 'update',
          id: expect.any(String),
          keys: [{ id: 1 }],
          values: { name: 'Ada Lovelace' },
        },
      ],
    });

    await user.click(within(dialog).getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(changeRequests('apply')[0]!.body).toMatchObject({ confirm: true, expected: [1] });
    expect(api.tableRows.customers![0]!.name).toBe('Ada Lovelace');
    expect(screen.queryByRole('region', { name: 'Pending changes' })).not.toBeInTheDocument();
    expect(useNotificationStore.getState().items[0]).toMatchObject({
      level: 'success',
      description: '1 row updated',
    });
    // The grid was read again: the value now comes from the server.
    await waitFor(() =>
      expect(within(dataRows()[0]!).getByText('Ada Lovelace').closest('[data-pending]')).toBeNull(),
    );
  });

  it('inserts a row from a form generated from the columns', async () => {
    setup();
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('button', { name: 'Insert row' }));
    const dialog = await screen.findByRole('dialog');
    // The auto-increment key is left to MySQL.
    expect(dialog.querySelector('#field-id')).toBeDisabled();
    // Nullable columns start as NULL; switch one off to type a value.
    await user.click(within(dialog).getAllByRole('button', { name: 'NULL', pressed: true })[0]!);
    await user.type(within(dialog).getByRole('textbox', { name: /^name/ }), 'Grace');
    await user.click(within(dialog).getByRole('button', { name: 'Review & apply' }));

    const review = await screen.findByRole('dialog');
    await within(review).findByText('adds 1 row');
    expect(changeRequests('preview')[0]!.body).toEqual({
      changes: [
        { kind: 'insert', id: expect.any(String), values: { name: 'Grace', country: null } },
      ],
    });
    await user.click(within(review).getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(dataRows()).toHaveLength(31));
    expect(api.tableRows.customers!.at(-1)).toMatchObject({ id: 31, name: 'Grace' });
  });

  it('validates the form by column type before staging', async () => {
    setup();
    const user = await renderAt('/data?table=orders');
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Insert row' }));
    const dialog = await screen.findByRole('dialog');
    const total = within(dialog).getByRole('textbox', { name: /^total/ });
    const nullChips = within(dialog).getAllByRole('button', { name: 'NULL', pressed: true });
    // total is the last nullable column.
    await user.click(nullChips.at(-1)!);
    await user.type(total, 'abc');
    await user.click(within(dialog).getByRole('button', { name: 'Add to changes' }));
    expect(within(dialog).getByText('Enter a number, e.g. 12.50.')).toBeInTheDocument();
    expect(within(dialog).getByText('1 field to fix')).toBeInTheDocument();
    await user.clear(total);
    await user.type(total, '19.99');
    await user.click(within(dialog).getByRole('button', { name: 'Add to changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('1 row to insert')).toBeInTheDocument();
  });

  it('deletes selected rows and sets a column on many rows, after review', async () => {
    setup();
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('checkbox', { name: 'Select row 1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select row 2' }));

    await user.click(screen.getByRole('button', { name: /Set column/ }));
    const bulk = await screen.findByRole('dialog');
    await chooseOption(
      user,
      within(bulk).getByRole('combobox', { name: 'Column to set' }),
      'country',
    );
    await user.type(within(bulk).getByRole('textbox'), 'FR');
    await user.click(within(bulk).getByRole('button', { name: 'Review' }));
    let review = await screen.findByRole('dialog', { name: /Review changes/ });
    await within(review).findByText('affects 2 rows');
    await user.click(within(review).getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(api.tableRows.customers![1]!.country).toBe('FR'));

    await user.click(screen.getByRole('button', { name: /Delete selected/ }));
    review = await screen.findByRole('dialog', { name: /Review changes/ });
    await within(review).findByText('affects 2 rows');
    await user.click(within(review).getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(dataRows()).toHaveLength(28));
    expect(changeRequests('apply').at(-1)!.body).toMatchObject({
      changes: [{ kind: 'delete', keys: [{ id: 1 }, { id: 2 }] }],
      expected: [2],
    });
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
  });

  it('reports a stale-data rollback and asks for a fresh preview', async () => {
    setup();
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('button', { name: 'Open row 3' }));
    await user.click(await screen.findByRole('button', { name: 'Delete record' }));
    const review = await screen.findByRole('dialog', { name: /Review changes/ });
    await within(review).findByText('affects 1 row');
    api.rowChangeError = {
      status: 409,
      code: 'CONFLICT',
      message: 'Change 1 (delete of 1 row): the preview found 1 matching row, now there are 0.',
      details: { changeId: 'x', changeIndex: 0, expected: 1, actual: 0 },
    };
    await user.click(within(review).getByRole('button', { name: 'Apply 1 change' }));
    expect(await within(review).findByRole('alert')).toHaveTextContent(/now there are 0/);
    expect(within(review).getByText('failed')).toBeInTheDocument();
    expect(within(review).getByRole('button', { name: 'Apply 1 change' })).toBeDisabled();
    // Nothing was lost: the change is still pending.
    expect(api.tableRows.customers).toHaveLength(30);
    api.rowChangeError = null;
    await user.click(within(review).getByRole('button', { name: /Preview again/ }));
    await waitFor(() =>
      expect(within(review).getByRole('button', { name: 'Apply 1 change' })).toBeEnabled(),
    );
  });

  it('keeps read-only connections and views read-only, with the reason', async () => {
    setup(true);
    await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    expect(screen.queryByRole('button', { name: 'Insert row' })).not.toBeInTheDocument();
    expect(screen.getByText('Read-only').closest('[title]')).toHaveAttribute(
      'title',
      expect.stringMatching(/connection is read-only/),
    );
  });

  it('offers no editing on a view', async () => {
    setup();
    await renderAt('/data?table=recent_orders');
    await screen.findByRole('grid');
    expect(screen.queryByRole('button', { name: 'Insert row' })).not.toBeInTheDocument();
    expect(screen.getByText('Read-only').closest('[title]')).toHaveAttribute(
      'title',
      expect.stringMatching(/Views are read-only/),
    );
  });
});
