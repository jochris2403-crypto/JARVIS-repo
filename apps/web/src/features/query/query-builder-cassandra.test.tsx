import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ColumnInfo,
  ConnectionProfile,
  CqlKeyspaceObjects,
  DatabaseSchema,
  QuerySpec,
  TableInfo,
} from '@jarvis/shared';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useQueryStore } from '@/stores/query-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { chooseOption } from '@/test/choose-option';
import { installFakeApi } from '@/test/fake-api';
import { useCqlIndexStore } from './cql-indexes';
import { chooseCqlTable, cqlIssues, newCqlCondition, updateCql } from './cql-model';
import { emptyState, toSpec } from './model';

/*
 * The visual builder on a Cassandra connection: one table or view, key roles shown
 * on the columns, filters limited to what the key and indexes can find (or ALLOW
 * FILTERING), sorting and grouping limited to the clustering order and key prefixes,
 * and forward paging. The CQL itself is covered by the server tests.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000099';

const profile: ConnectionProfile = {
  id: CONNECTION_ID,
  name: 'Cluster',
  host: '127.0.0.1',
  port: 9042,
  user: 'cassandra',
  database: 'stark_demo',
  ssl: { enabled: false, rejectUnauthorized: true },
  connectTimeoutMs: 10000,
  readOnly: false,
  engine: 'cassandra',
  localDataCenter: 'datacenter1',
  hasPassword: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastConnectedAt: '2026-01-01T00:00:00.000Z',
  connected: true,
  serverVersion: 'Cassandra 5.0.9',
} as ConnectionProfile;

const column = (name: string, type: string, extra = ''): ColumnInfo => ({
  name,
  position: 1,
  dataType: type.replace(/<.*$/, ''),
  columnType: type,
  nullable: extra === '' || extra === 'STATIC',
  defaultValue: null,
  isPrimaryKey: extra === 'PARTITION KEY' || extra.startsWith('CLUSTERING'),
  autoIncrement: false,
  generated: false,
  extra,
  comment: '',
  charMaxLength: null,
  numericPrecision: null,
  numericScale: null,
});
const table = (
  name: string,
  columns: ColumnInfo[],
  type: 'table' | 'view' = 'table',
): TableInfo => ({
  name,
  type,
  engine: null,
  rowEstimate: null,
  dataBytes: null,
  indexBytes: null,
  collation: null,
  comment: '',
  createdAt: null,
  updatedAt: null,
  autoIncrement: null,
  columns,
  primaryKey: [],
  indexes: [],
  foreignKeys: [],
  checks: [],
});

const SCHEMA: DatabaseSchema = {
  database: 'stark_demo',
  tables: [
    table('events', [
      column('tenant', 'text', 'PARTITION KEY'),
      column('bucket', 'int', 'PARTITION KEY'),
      column('day', 'date', 'CLUSTERING DESC'),
      column('seq', 'int', 'CLUSTERING ASC'),
      column('owner', 'text', 'STATIC'),
      column('label', 'text'),
      column('note', 'text'),
      column('score', 'int'),
      column('tags', 'set<text>'),
    ]),
    table(
      'events_by_label',
      [column('label', 'text', 'PARTITION KEY'), column('tenant', 'text', 'CLUSTERING ASC')],
      'view',
    ),
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '2026-01-01T00:00:00.000Z',
};

const OBJECTS = {
  keyspace: 'stark_demo',
  system: false,
  tables: [],
  views: [],
  indexes: [
    { name: 'events_label', table: 'events', column: 'label', target: 'value', className: null },
    {
      name: 'events_score',
      table: 'events',
      column: 'score',
      target: 'value',
      className: 'StorageAttachedIndex',
    },
    { name: 'events_tags', table: 'events', column: 'tags', target: 'values', className: null },
  ],
  types: [],
  functions: [],
  aggregates: [],
} satisfies CqlKeyspaceObjects;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let executed: { query: QuerySpec; pageState?: string }[];

function setup() {
  installFakeApi({ profiles: [profile] });
  executed = [];
  const base = globalThis.fetch;
  const prefix = `/api/connections/${CONNECTION_ID}`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const rest = url.startsWith(prefix) ? url.slice(prefix.length) : null;
      const body = init?.body ? JSON.parse(init.body as string) : {};
      if (rest === '/databases')
        return json({
          databases: [{ name: 'stark_demo', charset: null, collation: null, system: false }],
        });
      if (rest === '/databases/stark_demo/schema') return json(SCHEMA);
      if (rest === '/manage/keyspaces/stark_demo/objects') return json(OBJECTS);
      if (rest === '/databases/stark_demo/query/compile')
        return json({
          sql: 'SELECT * FROM "stark_demo"."events"',
          params: [],
          displaySql: 'SELECT *',
        });
      if (rest === '/databases/stark_demo/query/execute') {
        executed.push(body);
        const second = Boolean(body.pageState);
        return json({
          sql: 'SELECT',
          displaySql: 'SELECT',
          columns: [{ name: 'tenant', table: null, dataType: 'text', numeric: false }],
          rows: second ? [['zeta']] : [['acme'], ['acme']],
          rowCount: second ? 1 : 2,
          durationMs: 3,
          limit: 2,
          offset: 0,
          pageState: second ? null : 'abcd',
        });
      }
      return base(input, init);
    }),
  );
  useConnectionStore.setState({
    activeId: CONNECTION_ID,
    lastDatabase: { [CONNECTION_ID]: 'stark_demo' },
  });
}

async function renderBuilder() {
  render(
    <MemoryRouter initialEntries={['/query?mode=visual']}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Workshop' });
  const user = userEvent.setup();
  const steps = screen.getByLabelText('Query steps');
  await chooseOption(user, await within(steps).findByLabelText('Table or view'), 'events');
  await waitFor(() => expect(useCqlIndexStore.getState().status).toBe('ready'));
  return { user, steps };
}

const optionsOf = async (user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement) => {
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  return within(listbox).getAllByRole('option');
};

beforeEach(() => {
  useUiStore.setState({
    sidebarCollapsed: false,
    sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
    commandPaletteOpen: false,
  });
  useNotificationStore.setState({ items: [] });
  useConnectionStore.getState().reset();
  useQueryStore.getState().ensureContext('reset');
  useCqlIndexStore.setState({ key: null, indexes: [], status: 'idle' });
});

describe('visual query builder on Cassandra', () => {
  it('opens the builder with CQL as its text mode, tables and views, and no joins', async () => {
    setup();
    render(
      <MemoryRouter initialEntries={['/query?mode=visual']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Workshop' });
    const mode = screen.getByRole('radiogroup', { name: 'Workshop mode' });
    expect(within(mode).getByText('CQL')).toBeInTheDocument();
    const steps = screen.getByLabelText('Query steps');
    expect(within(steps).queryByLabelText('Add table')).not.toBeInTheDocument();
    const user = userEvent.setup();
    const options = await optionsOf(user, await within(steps).findByLabelText('Table or view'));
    expect(options.map((o) => o.dataset.value)).toEqual(['events', 'events_by_label']);
    await user.click(options[0]!);

    expect(within(steps).queryByRole('region', { name: 'Advanced' })).not.toBeInTheDocument();
    expect(within(steps).queryByText(/join/i, { selector: 'button' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Generated CQL' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Edit as CQL/ })).toBeInTheDocument();
  });

  it('shows key roles and indexes as badges', async () => {
    setup();
    const { steps } = await renderBuilder();
    const columns = within(steps).getByRole('list', { name: 'Table columns' });
    const row = (name: string) =>
      within(columns)
        .getAllByRole('listitem')
        .find((li) => li.textContent?.startsWith(name))!;
    expect(row('tenant')).toHaveTextContent('partition key');
    expect(row('day')).toHaveTextContent('clustering DESC');
    expect(row('owner')).toHaveTextContent('static');
    expect(row('label')).toHaveTextContent('indexed');
    expect(row('score')).toHaveTextContent('SAI');
    expect(row('note')).not.toHaveTextContent(/indexed|SAI/);
  });

  it('disables unindexed columns until ALLOW FILTERING is ticked, with a warning', async () => {
    setup();
    const { user } = await renderBuilder();
    const filters = screen.getByRole('region', { name: 'Filter rows' });
    await user.click(within(filters).getByRole('button', { name: 'Add condition' }));
    let options = await optionsOf(user, within(filters).getByLabelText('Condition column'));
    const note = options.find((o) => o.dataset.value === 'note')!;
    expect(note).toHaveAttribute('aria-disabled', 'true');
    expect(note).toHaveTextContent(/not part of the key and not indexed: enable ALLOW FILTERING/i);
    expect(options.find((o) => o.dataset.value === 'label')).not.toHaveAttribute('aria-disabled');
    expect(options.find((o) => o.dataset.value === 'tenant')).not.toHaveAttribute('aria-disabled');
    await user.keyboard('{Escape}');

    // A partition-key column offers = and IN only; the SAI column offers ranges too.
    await chooseOption(user, within(filters).getByLabelText('Condition column'), 'tenant');
    let operators = await optionsOf(user, within(filters).getByLabelText('Operator'));
    expect(operators.map((o) => o.textContent)).toEqual(['=', 'IN']);
    await user.keyboard('{Escape}');
    await user.type(within(filters).getByLabelText('Value'), 'acme');
    // Half the partition key: the builder says what is missing and blocks the run.
    expect(
      await screen.findByText(/partition key is incomplete: also give bucket/, { selector: 'li' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Run query' })[0]).toBeDisabled();

    await user.click(within(filters).getByLabelText('ALLOW FILTERING'));
    expect(within(filters).getByRole('note')).toHaveTextContent(/scans every node of the cluster/);
    options = await optionsOf(user, within(filters).getByLabelText('Condition column'));
    expect(options.find((o) => o.dataset.value === 'note')).not.toHaveAttribute('aria-disabled');
    await user.keyboard('{Escape}');
    operators = await optionsOf(user, within(filters).getByLabelText('Operator'));
    expect(operators.map((o) => o.textContent)).toContain('>=');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(useQueryStore.getState().issues).toEqual([]));
    expect(toSpec(useQueryStore.getState().builder).cql).toMatchObject({
      allowFiltering: true,
      where: [{ column: 'tenant', operator: 'eq', value: 'acme' }],
    });
  });

  it('sorts only by reversing the clustering order and groups only by key prefixes', async () => {
    setup();
    const { user } = await renderBuilder();
    const sort = screen.getByRole('region', { name: 'Sort' });
    await user.click(within(sort).getByRole('button', { name: /Sort/ }));
    const orders = await optionsOf(user, within(sort).getByLabelText('Row order'));
    expect(orders.map((o) => o.textContent)).toEqual([
      'As stored (day DESC, seq ASC)',
      'Reversed (day ASC, seq DESC)',
    ]);
    await user.click(orders[1]!);
    expect(useQueryStore.getState().builder.orderBy.map((o) => o.direction)).toEqual([
      'asc',
      'desc',
    ]);
    expect(within(sort).getByText(/Only clustering columns sort/)).toBeInTheDocument();

    const group = screen.getByRole('region', { name: 'Count and group' });
    await user.click(within(group).getByRole('button', { name: /Count and group/ }));
    const prefixes = await optionsOf(user, within(group).getByLabelText('Group by'));
    expect(prefixes.map((o) => o.textContent)).toEqual([
      'tenant, bucket',
      'tenant, bucket, day',
      'tenant, bucket, day, seq',
    ]);
  });

  it('pages forward with the page state, without Live', async () => {
    setup();
    const { user } = await renderBuilder();
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Run query' })[0]).toBeEnabled(),
    );
    await user.click(screen.getAllByRole('button', { name: 'Run query' })[0]!);
    const results = await screen.findByRole('region', { name: 'Results' });
    await within(results).findByText('2 rows');
    expect(within(results).queryByLabelText('Live')).not.toBeInTheDocument();
    expect(within(results).getByRole('button', { name: 'First page' })).toBeDisabled();
    await user.click(within(results).getByRole('button', { name: 'Next page' }));
    await within(results).findByText('1 row');
    expect(executed.map((e) => e.pageState)).toEqual([undefined, 'abcd']);
    expect(within(results).getByText('rows 3–3')).toBeInTheDocument();
    expect(within(results).getByRole('button', { name: 'Next page' })).toBeDisabled();
    await user.click(within(results).getByRole('button', { name: 'First page' }));
    await within(results).findByText('2 rows');
    expect(executed).toHaveLength(3);
    expect(executed[2]!.pageState).toBeUndefined();
  });
});

describe('Cassandra draft rules', () => {
  const indexes = OBJECTS.indexes;
  it('refuses a second table and names an unindexed filter', () => {
    const one = chooseCqlTable(emptyState(), 'events');
    const two = {
      ...one,
      tables: [...one.tables, { id: 'x', table: 'events_by_label', alias: 'v', join: null }],
    };
    expect(cqlIssues(two, SCHEMA, indexes)[0]!.message).toMatch(/one table per query/);
    const filtered = updateCql(one, (c) => ({
      ...c,
      where: [{ ...newCqlCondition('note'), value: 'x' }],
    }));
    expect(cqlIssues(filtered, SCHEMA, indexes).map((i) => i.message)).toEqual([
      expect.stringMatching(/^note is not part of the key and not indexed\. Tick ALLOW FILTERING/),
    ]);
    expect(
      cqlIssues(
        updateCql(filtered, (c) => ({ ...c, allowFiltering: true })),
        SCHEMA,
        indexes,
      ),
    ).toEqual([]);
  });

  it('accepts an indexed filter and a token range without ALLOW FILTERING', () => {
    const draft = updateCql(chooseCqlTable(emptyState(), 'events'), (c) => ({
      ...c,
      where: [
        { ...newCqlCondition('score'), operator: 'gte', value: '10' },
        { ...newCqlCondition('@token'), operator: 'gt', value: '0' },
      ],
    }));
    expect(cqlIssues(draft, SCHEMA, indexes)).toEqual([]);
    expect(toSpec(draft).cql?.where).toEqual([
      { column: 'score', operator: 'gte', value: '10' },
      { column: null, operator: 'gt', value: '0' },
    ]);
  });
});
