import type { ColumnInfo, ConnectionProfile, DatabaseSchema, TableInfo } from '@jarvis/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { DEMO_SCHEMA, installFakeApi, type FakeApi } from '@/test/fake-api';
import { resetDataStore } from '../data-store';
import { resetPendingStore } from './pending-store';

/*
 * The Data Explorer on a PostgreSQL connection: rows are editable and exportable like
 * MySQL's, with controls for PostgreSQL's types (boolean, jsonb, timestamptz, arrays)
 * and identity / generated columns left to the server.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000043';
let api: FakeApi;

const profile = (readOnly: boolean): ConnectionProfile => ({
  id: CONNECTION_ID,
  name: 'Shop PG',
  host: '127.0.0.1',
  port: 5432,
  user: 'app',
  database: 'shop',
  ssl: { enabled: false, rejectUnauthorized: true },
  connectTimeoutMs: 10000,
  readOnly,
  engine: 'postgres',
  hasPassword: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastConnectedAt: '2026-01-01T00:00:00.000Z',
  connected: true,
  serverVersion: 'PostgreSQL 17.2',
});

const col = (
  name: string,
  dataType: string,
  columnType: string,
  extra: Partial<ColumnInfo> = {},
): ColumnInfo => ({
  name,
  position: 0,
  dataType,
  columnType,
  nullable: true,
  defaultValue: null,
  isPrimaryKey: false,
  autoIncrement: false,
  generated: false,
  extra: '',
  comment: '',
  charMaxLength: null,
  numericPrecision: null,
  numericScale: null,
  ...extra,
});

// Columns as the PostgreSQL introspector reports them.
const GADGETS: TableInfo = {
  name: 'gadgets',
  type: 'table',
  engine: null,
  rowEstimate: 2,
  dataBytes: null,
  indexBytes: null,
  collation: null,
  comment: '',
  createdAt: null,
  updatedAt: null,
  autoIncrement: null,
  columns: [
    col('id', 'integer', 'integer', {
      nullable: false,
      isPrimaryKey: true,
      autoIncrement: true,
      extra: 'GENERATED ALWAYS AS IDENTITY',
    }),
    col('name', 'text', 'text', { nullable: false }),
    col('flag', 'boolean', 'boolean'),
    col('doc', 'jsonb', 'jsonb'),
    col('at', 'timestamptz', 'timestamp with time zone'),
    col('tags', 'text[]', 'text[]'),
    col('total', 'numeric', 'numeric', {
      generated: true,
      extra: 'GENERATED ALWAYS AS (…) STORED',
    }),
  ],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  checks: [],
};
const PG_SCHEMA: DatabaseSchema = { ...DEMO_SCHEMA, tables: [...DEMO_SCHEMA.tables, GADGETS] };

function setup(readOnly = false) {
  api = installFakeApi({ profiles: [profile(readOnly)] });
  api.tableRows.gadgets = [
    {
      id: 1,
      name: 'Gizmo',
      flag: true,
      doc: '{"a": 1}',
      at: '2026-01-31 04:00:00.123+00',
      tags: '{x,y}',
      total: '3.00',
    },
    { id: 2, name: 'Doohickey', flag: false, doc: null, at: null, tags: null, total: null },
  ];
  // The fake serves MySQL's demo schema; this connection's schema has the PostgreSQL table.
  const fake = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/databases/shop/schema')
        ? Promise.resolve(
            new Response(JSON.stringify(PG_SCHEMA), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          )
        : fake(input, init),
    ),
  );
  // PostgreSQL opens `public` by default; the fake's schema is `shop`.
  useConnectionStore.setState({
    activeId: CONNECTION_ID,
    lastDatabase: { [CONNECTION_ID]: 'shop' },
  });
}

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const dataRows = () =>
  within(screen.getByRole('grid'))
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

describe('PostgreSQL record editing', () => {
  it('is editable and exportable, with no read-only badge', async () => {
    setup();
    const user = await renderAt('/data?table=gadgets');
    await waitFor(() => expect(dataRows()).toHaveLength(2));
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insert row' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Export$/ }));
    await user.click(screen.getAllByRole('menuitem', { name: 'SQL' })[0]!);
    await waitFor(() => expect(api.exports).toHaveLength(1));
    expect(api.exports[0]).toMatchObject({ scope: 'all', format: 'sql' });
  });

  it('inserts with controls for boolean, jsonb, timestamptz and arrays, leaving identity and generated columns to PostgreSQL', async () => {
    setup();
    const user = await renderAt('/data?table=gadgets');
    await waitFor(() => expect(dataRows()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Insert row' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('Identity column (GENERATED ALWAYS): PostgreSQL assigns it.'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('Generated column: PostgreSQL computes it.'),
    ).toBeInTheDocument();

    await user.type(within(dialog).getByRole('textbox', { name: /^name/ }), 'Widget');
    // Nullable columns start as NULL: flag, doc, at, tags.
    const nulls = within(dialog).getAllByRole('button', { name: 'NULL', pressed: true });
    expect(nulls).toHaveLength(4);
    await user.click(nulls[0]!);
    const flag = dialog.querySelector<HTMLInputElement>('#field-flag')!;
    expect(flag.type).toBe('checkbox');
    await user.click(flag);
    await user.click(nulls[1]!);
    const doc = dialog.querySelector('#field-doc')!;
    expect(doc.tagName).toBe('TEXTAREA');
    await user.type(doc, '{{"k": [[1, 2]}');
    await user.click(nulls[2]!);
    await user.type(dialog.querySelector('#field-at')!, '2026-01-31 09:30:00.5+05:30');
    await user.click(nulls[3]!);
    // varchar(10)[] or text[]: the literal is typed as is.
    await user.type(dialog.querySelector('#field-tags')!, '{{a,"b c"}');
    await user.click(within(dialog).getByRole('button', { name: 'Review & apply' }));

    const review = await screen.findByRole('dialog');
    await within(review).findByText('adds 1 row');
    expect(changeRequests('preview')[0]!.body).toEqual({
      changes: [
        {
          kind: 'insert',
          id: expect.any(String),
          values: {
            name: 'Widget',
            flag: true,
            doc: '{"k": [1, 2]}',
            at: '2026-01-31 09:30:00.5+05:30',
            tags: '{a,"b c"}',
          },
        },
      ],
    });
    await user.click(within(review).getByRole('button', { name: 'Apply 1 change' }));
    await waitFor(() => expect(dataRows()).toHaveLength(3));
  });

  it('edits a stored timestamptz and boolean as loaded', async () => {
    setup();
    const user = await renderAt('/data?table=gadgets');
    await waitFor(() => expect(dataRows()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Open row 1' }));
    await user.click(await screen.findByRole('button', { name: 'Edit record' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector<HTMLInputElement>('#field-flag')!.checked).toBe(true);
    const at = dialog.querySelector<HTMLInputElement>('#field-at')!;
    expect(at.value).toBe('2026-01-31 04:00:00.123+00');
    await user.click(dialog.querySelector('#field-flag')!);
    await user.click(within(dialog).getByRole('button', { name: 'Review & apply' }));
    await within(await screen.findByRole('dialog')).findByText('affects 1 row');
    // Only the changed field is sent: the loaded timestamp is valid as it is.
    expect(changeRequests('preview')[0]!.body).toEqual({
      changes: [
        { kind: 'update', id: expect.any(String), keys: [{ id: 1 }], values: { flag: false } },
      ],
    });
  });

  it('keeps a read-only PostgreSQL connection read-only, with the reason', async () => {
    setup(true);
    await renderAt('/data?table=gadgets');
    await waitFor(() => expect(dataRows()).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Insert row' })).not.toBeInTheDocument();
    expect(screen.getByText('Read-only').closest('[title]')).toHaveAttribute(
      'title',
      expect.stringMatching(/connection is read-only/),
    );
  });
});
