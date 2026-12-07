import type { QuerySpec } from '@jarvis/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { installFakeApi, type FakeApi } from '@/test/fake-api';
import { resetDataStore } from './data-store';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

function LocationProbe() {
  const current = useLocation();
  return <output data-testid="location">{`${current.pathname}${current.search}`}</output>;
}
const currentLocation = () => decodeURIComponent(screen.getByTestId('location').textContent ?? '');

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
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
const specs = () =>
  api.requests
    .filter((r) => r.path.endsWith('/query/execute'))
    .map((r) => (r.body as { query: QuerySpec }).query);
const lastPageSpec = () =>
  specs()
    .filter((s) => s.select[0]?.kind === 'column')
    .at(-1)!;

beforeEach(() => {
  // jsdom lays nothing out; give elements a size so the grid virtualises rows in.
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
  useSystemStore.setState({
    apiStatus: 'checking',
    health: null,
    latencyMs: null,
    lastCheckedAt: null,
    lastError: null,
  });
  useConnectionStore.getState().reset();
  resetDataStore();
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

afterAll(() => {
  // Back to jsdom's own (zero) layout for other test files.
  for (const prop of ['clientHeight', 'clientWidth'] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 0 });
  }
});

describe('Workshop: Browse mode', () => {
  it('lets you pick a table and shows its rows, a page at a time from the server', async () => {
    // The old /data link lands on the Workshop's Browse mode.
    const user = await renderAt('/data');
    await user.click(await screen.findByRole('button', { name: /^customers/ }));
    await waitFor(() => expect(currentLocation()).toBe('/query?table=customers'));
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    expect(screen.getByText('Rows 1–30 of 30')).toBeInTheDocument();
    expect(lastPageSpec()).toMatchObject({
      from: { table: 'customers', alias: 't' },
      limit: 100,
      offset: 0,
    });
    // NULL is shown as NULL, not as an empty cell.
    expect(within(dataRows()[4]!).getByText('NULL')).toBeInTheDocument();
  });

  it('searches all columns on the server and counts the matches', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.type(screen.getByRole('searchbox', { name: 'Search all columns' }), 'customer 2');
    await waitFor(() => expect(dataRows()).toHaveLength(11)); // 2, 20–29
    expect(lastPageSpec().where?.items[0]).toMatchObject({ kind: 'group', op: 'or' });
    const counts = specs().filter((s) => s.select[0]?.kind === 'aggregate');
    expect(counts.length).toBeGreaterThan(0);
    expect(screen.getByText(/^Matching/)).toHaveTextContent('11');
  });

  it('sorts by a header click, with the primary key as tie-breaker, and pages', async () => {
    api.tableRows.customers = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      name: `C${String(i + 1).padStart(3, '0')}`,
      country: 'GB',
    }));
    const user = await renderAt('/data?table=customers');
    // Only the rows on screen are rendered; the grid reports how many it has.
    await waitFor(() => expect(grid()).toHaveAttribute('aria-rowcount', '101'));

    await user.click(within(grid()).getByRole('button', { name: /^name/ }));
    await user.click(within(grid()).getByRole('button', { name: /^name/ }));
    await waitFor(() => expect(lastPageSpec().orderBy).toHaveLength(2));
    expect(
      lastPageSpec().orderBy.map((o) => [
        o.expr.kind === 'column' && o.expr.column.column,
        o.direction,
      ]),
    ).toEqual([
      ['name', 'desc'],
      ['id', 'asc'],
    ]);
    expect(within(grid()).getByRole('columnheader', { name: /^name/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );

    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(dataRows()).toHaveLength(20));
    expect(lastPageSpec()).toMatchObject({ offset: 100 });
    expect(screen.getByText('Rows 101–120 of 120')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('validates header filters by column type before querying', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    const idFilter = within(grid()).getByRole('textbox', { name: 'Filter id' });
    await user.type(idFilter, 'abc');
    await waitFor(() => expect(idFilter).toHaveAttribute('aria-invalid', 'true'));
    expect(idFilter).toHaveAttribute('title', 'id: “abc” is not a number');
    await user.clear(idFilter);
    await user.type(idFilter, '>25');
    await waitFor(() => expect(dataRows()).toHaveLength(5));
  });

  it('hides columns but still fetches the key; the layout is remembered', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('button', { name: /Columns/ }));
    await user.click(screen.getByRole('checkbox', { name: 'id' }));
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(lastPageSpec().select.map((s) => s.kind === 'column' && s.column.column)).toEqual([
        'name',
        'country',
        'id',
      ]),
    );
    expect(within(grid()).queryByRole('columnheader', { name: /^id/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem('jarvis.data') ?? '{}').state.layouts).toMatchObject({
      [`${CONNECTION_ID}:shop:customers`]: { hidden: ['id'] },
    });
  });

  it('hides all columns but the primary key, and shows them all again', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('button', { name: /Columns/ }));
    await user.click(screen.getByRole('button', { name: 'Hide all columns' }));
    expect(screen.getByRole('checkbox', { name: 'id' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'name' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'country' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Hide all columns' })).toBeDisabled();
    await user.keyboard('{Escape}');
    const headers = () =>
      within(grid())
        .getAllByRole('columnheader')
        .map((h) => h.textContent);
    await waitFor(() => expect(headers()).toEqual(['#', 'idint']));
    await user.click(screen.getByRole('button', { name: /Columns/ }));
    await user.click(screen.getByRole('button', { name: 'Show all columns' }));
    await waitFor(() => expect(headers()).toHaveLength(4));
  });

  it('opens a record with all columns and follows a foreign key to the parent row', async () => {
    const user = await renderAt('/data?table=orders');
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Open row 2' }));
    const record = await screen.findByRole('complementary', { name: 'Record' });
    // Read again by primary key, every column.
    await waitFor(() => expect(within(record).getByText('25.50')).toBeInTheDocument());
    expect(specs().at(-1)).toMatchObject({
      limit: 1,
      where: { items: [{ operator: 'eq', right: { value: 2 } }] },
    });

    await user.click(within(record).getByRole('button', { name: 'Open customers row' }));
    await waitFor(() =>
      expect(currentLocation()).toBe(
        '/query?table=customers&where=[{"column":"id","operator":"eq","value":"1"}]',
      ),
    );
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveTextContent('1');
  });

  it('selects rows (Shift for a range) and exports the selection by key', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(screen.getByRole('checkbox', { name: 'Select row 2' }));
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('checkbox', { name: 'Select row 4' }));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('selected').parentElement).toHaveTextContent('3 selected');

    await user.click(screen.getByRole('button', { name: /Export/ }));
    await user.click(screen.getAllByRole('menuitem', { name: 'CSV' })[2]!);
    await waitFor(() => expect(api.exports).toHaveLength(1));
    const request = api.exports[0] as { scope: string; format: string; query: QuerySpec };
    expect(request).toMatchObject({ scope: 'all', format: 'csv' });
    expect(JSON.stringify(request.query.where)).toContain('"value":2');
    expect(JSON.stringify(request.query.where)).toContain('"value":4');
  });

  it('copies a range of cells as tab-separated text', async () => {
    const copied: string[] = [];
    const exec = vi.fn(() => {
      copied.push(document.querySelector<HTMLTextAreaElement>('textarea[readonly]')?.value ?? '');
      return true;
    });
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    const cells = (row: number) => within(dataRows()[row]!).getAllByRole('gridcell');
    await user.pointer({ keys: '[MouseLeft]', target: cells(0)[2]! }); // row 1, name
    await user.keyboard('{Shift>}');
    await user.pointer({ keys: '[MouseLeft]', target: cells(1)[3]! }); // row 2, country
    await user.keyboard('{/Shift}{Control>}c{/Control}');
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toBe('name\tcountry\nCustomer 1\tIN\nCustomer 2\tGB');
  });

  it('keeps keys pressed on controls inside the grid to those controls', async () => {
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(30));
    await user.click(within(dataRows()[0]!).getAllByRole('gridcell')[2]!); // an active cell
    within(grid()).getByRole('button', { name: /^name/ }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(within(grid()).getByRole('columnheader', { name: /^name/ })).toHaveAttribute(
        'aria-sort',
        'ascending',
      ),
    );
    // Enter sorted; it did not also open the active cell's record.
    expect(screen.queryByRole('complementary', { name: 'Record' })).toBeNull();
  });

  it('treats a binary primary key like no key: page-local selection, no selected export', async () => {
    api.tableRows.customers = Array.from({ length: 3 }, (_, i) => ({
      id: { binary: `0${i}ff`, bytes: 16 },
      name: `Customer ${i + 1}`,
      country: 'GB',
    }));
    const user = await renderAt('/data?table=customers');
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    expect(screen.getByText(/primary key is binary/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select row 1' }));
    await user.click(screen.getByRole('button', { name: /^Export$/ }));
    const selectedItems = screen.getAllByRole('menuitem', { name: 'CSV' });
    expect(selectedItems[2]).toHaveAttribute('aria-disabled', 'true');
  });
});
