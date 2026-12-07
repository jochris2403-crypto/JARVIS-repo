import type { QuerySpec } from '@jarvis/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useQueryStore } from '@/stores/query-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { installFakeApi, type FakeApi } from '@/test/fake-api';
import { chooseOption } from '@/test/choose-option';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

/** Starts with an open connection whose default database is `shop`. */
async function renderQueryBuilder() {
  render(
    <MemoryRouter initialEntries={['/query?mode=visual']}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Workshop' });
  return userEvent.setup();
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
  useQueryStore.getState().ensureContext('reset');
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

const steps = () => screen.getByLabelText('Query steps');
const sql = () => screen.getByLabelText('SQL statement');
/** The toolbar's Run button (the empty results panel offers a second one). */
const runButton = () => screen.getAllByRole('button', { name: 'Run query' })[0]!;
const lastSpec = (kind: 'compile' | 'execute'): QuerySpec => {
  const request = api.requests.filter((r) => r.path.endsWith(`/query/${kind}`)).at(-1);
  if (!request) throw new Error(`no ${kind} request was made`);
  const body = request.body as QuerySpec | { query: QuerySpec };
  return 'query' in body ? body.query : body;
};

describe('visual query builder', () => {
  it('builds a joined query, shows server-generated SQL and runs it', async () => {
    const user = await renderQueryBuilder();
    expect(runButton()).toBeDisabled();

    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await waitFor(() => expect(sql()).toHaveTextContent('SELECT * FROM customers LIMIT 100'));

    // The related table is offered and joined on its foreign key automatically.
    await user.click(within(steps()).getByRole('button', { name: 'Add related table orders' }));
    await waitFor(() =>
      expect(sql()).toHaveTextContent('SELECT * FROM customers INNER JOIN orders LIMIT 100'),
    );
    expect(lastSpec('compile').joins).toEqual([
      {
        type: 'inner',
        table: 'orders',
        alias: 'orders',
        on: [
          {
            left: { table: 'customers', column: 'id' },
            operator: 'eq',
            right: { table: 'orders', column: 'customer_id' },
          },
        ],
      },
    ]);
    expect(within(screen.getByLabelText('Join overview')).getByText('INNER')).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Join type for orders'), 'left');
    await user.click(screen.getByRole('checkbox', { name: 'customers.name' }));
    await user.click(screen.getByRole('checkbox', { name: 'orders.total' }));
    await user.type(screen.getByLabelText('Output name for customers.name'), 'Customer');
    await waitFor(() =>
      expect(sql()).toHaveTextContent('SELECT 2 FROM customers LEFT JOIN orders LIMIT 100'),
    );
    expect(lastSpec('compile').select).toEqual([
      { kind: 'column', column: { table: 'customers', column: 'name' }, alias: 'Customer' },
      { kind: 'column', column: { table: 'orders', column: 'total' } },
    ]);

    await user.click(runButton());
    const results = await screen.findByRole('region', { name: 'Results' });
    expect(await within(results).findByText('2 rows')).toBeInTheDocument();
    expect(within(results).getByRole('columnheader', { name: /^name/ })).toBeInTheDocument();
    expect(within(results).getByText('Ada')).toBeInTheDocument();
    expect(within(results).getByText('NULL')).toBeInTheDocument();
    expect(lastSpec('execute').joins[0]!.type).toBe('left');
  });

  it('builds nested AND/OR conditions with every kind of value editor', async () => {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    const filters = screen.getByRole('region', { name: 'Filter rows' });

    await user.click(within(filters).getByRole('button', { name: 'Add filter' }));
    // An incomplete condition blocks the query and says why.
    expect(await screen.findByText('Filter: choose a column.')).toBeInTheDocument();
    expect(runButton()).toBeDisabled();

    await chooseOption(
      user,
      within(filters).getByLabelText('Condition column'),
      'customers.country',
    );
    await user.type(within(filters).getByLabelText('Condition value'), 'IN');
    await waitFor(() =>
      expect(screen.queryByText('Filter: choose a column.')).not.toBeInTheDocument(),
    );

    await user.click(within(filters).getByRole('button', { name: 'Add group' }));
    const group = within(filters).getByRole('group', { name: 'Nested OR group' });
    await chooseOption(user, within(group).getByLabelText('Condition column'), 'customers.name');
    await chooseOption(user, within(group).getByLabelText('Condition operator'), 'IN');
    await user.type(within(group).getByLabelText('Add value to list'), 'Ada{Enter}Grace,');

    await user.click(within(group).getByRole('button', { name: 'Add filter' }));
    const second = within(group).getAllByRole('group', { name: 'Condition' })[1]!;
    await chooseOption(user, within(second).getByLabelText('Condition column'), 'customers.id');
    await chooseOption(user, within(second).getByLabelText('Condition operator'), 'BETWEEN');
    await user.type(within(second).getByLabelText('From value'), '10');
    await user.type(within(second).getByLabelText('To value'), '20');

    await waitFor(() =>
      expect(lastSpec('compile').where).toEqual({
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: { kind: 'column', column: { table: 'customers', column: 'country' } },
            operator: 'eq',
            right: { kind: 'value', value: 'IN' },
          },
          {
            kind: 'group',
            op: 'or',
            items: [
              {
                kind: 'condition',
                left: { kind: 'column', column: { table: 'customers', column: 'name' } },
                operator: 'in',
                values: ['Ada', 'Grace'],
              },
              {
                kind: 'condition',
                left: { kind: 'column', column: { table: 'customers', column: 'id' } },
                operator: 'between',
                range: ['10', '20'],
              },
            ],
          },
        ],
      }),
    );
  });

  it('builds aggregates with grouping, HAVING, sorting and paging', async () => {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await user.click(screen.getByRole('checkbox', { name: 'customers.country' }));

    const summarize = screen.getByRole('region', { name: 'Summarize' });
    await user.click(within(summarize).getByRole('button', { name: 'Add aggregate' }));
    await user.type(within(summarize).getByLabelText('Output name for COUNT(*)'), 'customers');

    // Selecting a plain column next to an aggregate needs GROUP BY; the builder offers it.
    await user.click(
      await within(summarize).findByRole('button', { name: 'Group by selected columns' }),
    );
    expect(
      within(within(summarize).getByRole('list', { name: 'Grouping columns' })).getByText(
        'customers.country',
      ),
    ).toBeInTheDocument();

    await user.click(within(summarize).getByRole('button', { name: 'Add group filter' }));
    await chooseOption(user, within(summarize).getByLabelText('Condition column'), 'COUNT(*)');
    await chooseOption(user, within(summarize).getByLabelText('Condition operator'), 'gte');
    await user.type(within(summarize).getByLabelText('Condition value'), '2');

    const sort = screen.getByRole('region', { name: 'Sort and limit' });
    await user.click(within(sort).getByRole('button', { name: 'Add sort' }));
    await chooseOption(user, within(sort).getByLabelText('Sort column'), 'COUNT(*)');
    await chooseOption(user, within(sort).getByLabelText('Sort direction'), 'desc');
    await user.clear(within(sort).getByLabelText('Limit'));
    await user.type(within(sort).getByLabelText('Limit'), '2');

    const count = { fn: 'COUNT', column: null, distinct: false };
    await waitFor(() =>
      expect(lastSpec('compile')).toMatchObject({
        select: [
          { kind: 'column', column: { table: 'customers', column: 'country' } },
          { kind: 'aggregate', aggregate: count, alias: 'customers' },
        ],
        groupBy: [{ table: 'customers', column: 'country' }],
        having: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: { kind: 'aggregate', aggregate: count },
              operator: 'gte',
              right: { kind: 'value', value: '2' },
            },
          ],
        },
        orderBy: [{ expr: { kind: 'aggregate', aggregate: count }, direction: 'desc' }],
        limit: 2,
        offset: 0,
      }),
    );

    // A full page (2 rows with limit 2) enables paging, which re-runs at the next offset.
    await user.click(runButton());
    await user.click(await screen.findByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(lastSpec('execute').offset).toBe(2));
    expect(within(sort).getByLabelText('Offset')).toHaveValue('2');
  });

  it('adds tables from the sidebar explorer', async () => {
    const user = await renderQueryBuilder();
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    await user.click(await within(sidebar).findByRole('button', { name: 'Add orders to query' }));
    await user.click(within(sidebar).getByRole('button', { name: 'Add customers to query' }));
    const tables = within(steps()).getByRole('list', { name: 'Tables in query' });
    expect(
      within(tables)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([expect.stringContaining('orders'), expect.stringContaining('customers')]);
    await waitFor(() =>
      expect(lastSpec('compile').joins[0]!.on[0]).toMatchObject({
        left: { table: 'orders', column: 'customer_id' },
      }),
    );
  });

  it('shows query errors from MySQL', async () => {
    api.queryError = {
      status: 400,
      code: 'DB_QUERY_FAILED',
      message: "Unknown column 'x' in 'field list'",
    };
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await waitFor(() => expect(runButton()).toBeEnabled());
    await user.click(runButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The query failed');
    expect(alert).toHaveTextContent("Unknown column 'x' in 'field list'");
  });

  it('clears the query after confirmation', async () => {
    const user = await renderQueryBuilder();
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeDisabled();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Clear all' }),
    );
    expect(await screen.findByText('Start with a table')).toBeInTheDocument();
  });
});

describe('live mode', () => {
  async function runCustomers() {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    await waitFor(() => expect(runButton()).toBeEnabled());
    await user.click(runButton());
    const results = await screen.findByRole('region', { name: 'Results' });
    await within(results).findByText('2 rows');
    return { user, results };
  }

  it('re-runs the query on an interval and highlights what changed', async () => {
    const { user, results } = await runCustomers();
    const executions = () => api.requests.filter((r) => r.path.endsWith('/query/execute')).length;
    expect(executions()).toBe(1);

    await user.click(within(results).getByRole('switch', { name: 'Live' }));
    useQueryStore.getState().setLiveInterval(1000);
    // Someone changes the data: Ada is renamed and a third row appears.
    api.queryResult = {
      ...api.queryResult,
      rows: [
        [1, 'Ada Lovelace'],
        [2, null],
        [3, 'Cy'],
      ],
      rowCount: 3,
    };
    expect(
      await within(results).findByText('Ada Lovelace', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(results).getByText('Ada Lovelace').closest('td')).toHaveAttribute(
      'data-changed',
      'true',
    );
    expect(results).toHaveTextContent('1 cell changed, 1 new');
    // Polls quietly: the rows stay on screen, no "Running query…" in between.
    expect(within(results).queryByText('Running query…')).toBeNull();
    expect(executions()).toBeGreaterThanOrEqual(2);
    // Matched by primary key, so the unchanged NULL row is not flagged.
    expect(within(results).getByText('NULL').closest('td')).not.toHaveAttribute('data-changed');
  });

  it('turns itself off and says why when a poll fails', async () => {
    const { user, results } = await runCustomers();
    await user.click(within(results).getByRole('switch', { name: 'Live' }));
    useQueryStore.getState().setLiveInterval(1000);
    api.queryError = {
      status: 409,
      code: 'NOT_CONNECTED',
      message: 'This connection is not open.',
    };
    await waitFor(
      () => expect(within(results).getByRole('switch', { name: 'Live' })).not.toBeChecked(),
      {
        timeout: 3000,
      },
    );
    expect(useNotificationStore.getState().items[0]).toMatchObject({
      title: 'Live updates stopped',
    });
    // The last good result stays.
    expect(within(results).getByText('Ada')).toBeInTheDocument();
  });

  it('stops polling when you leave the Workshop', async () => {
    const { user, results } = await runCustomers();
    await user.click(within(results).getByRole('switch', { name: 'Live' }));
    useQueryStore.getState().setLiveInterval(1000);
    await user.keyboard('{Alt>}[Digit1]{/Alt}'); // Overview
    const before = api.requests.filter((r) => r.path.endsWith('/query/execute')).length;
    await new Promise((r) => setTimeout(r, 1500));
    expect(api.requests.filter((r) => r.path.endsWith('/query/execute')).length).toBe(before);
    expect(useQueryStore.getState().live.enabled).toBe(true); // resumes on return
  });
});

describe('advanced SQL', () => {
  const openAdvanced = async (user: Awaited<ReturnType<typeof renderQueryBuilder>>) => {
    const advanced = screen.getByRole('region', { name: 'Advanced' });
    // Collapsed until used, so the basic builder stays short.
    await user.click(within(advanced).getByRole('button', { name: /Advanced/ }));
    return advanced;
  };

  it('adds a computed column, filters on it and sorts by it', async () => {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    const advanced = await openAdvanced(user);

    await chooseOption(user, within(advanced).getByLabelText('Add computed column'), 'function');
    expect(
      await screen.findByText('Computed column “computed_1”: choose text (argument 1 of CONCAT).'),
    ).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Function of computed_1'), 'UPPER');
    await chooseOption(
      user,
      screen.getByLabelText('text (argument 1) of computed_1'),
      'customers.name',
    );
    await user.clear(screen.getByLabelText('Name of computed column 1'));
    await user.type(screen.getByLabelText('Name of computed column 1'), 'shout');
    await waitFor(() =>
      expect(lastSpec('compile').select).toEqual([
        {
          kind: 'expression',
          alias: 'shout',
          expr: {
            kind: 'function',
            fn: 'UPPER',
            args: [{ kind: 'column', column: { table: 'customers', column: 'name' } }],
          },
        },
      ]),
    );

    // Computed columns are offered as filter operands and sort keys.
    const filters = screen.getByRole('region', { name: 'Filter rows' });
    await user.click(within(filters).getByRole('button', { name: 'Add filter' }));
    await chooseOption(user, within(filters).getByLabelText('Condition column'), 'shout');
    await user.type(within(filters).getByLabelText('Condition value'), 'ADA');
    await user.click(screen.getByRole('button', { name: 'Add sort' }));
    await chooseOption(user, screen.getByLabelText('Sort column'), 'shout');
    await waitFor(() =>
      expect(lastSpec('compile').orderBy).toEqual([
        { expr: { kind: 'output', name: 'shout' }, direction: 'asc' },
      ]),
    );
    expect(lastSpec('compile').where!.items[0]).toMatchObject({
      kind: 'condition',
      left: { kind: 'expression', expr: { kind: 'function', fn: 'UPPER' } },
      right: { kind: 'value', value: 'ADA' },
    });
    expect(runButton()).toBeEnabled();
  });

  it('edits a correlated NOT EXISTS subquery in its own view', async () => {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    const filters = screen.getByRole('region', { name: 'Filter rows' });
    await user.click(within(filters).getByRole('button', { name: 'Add filter' }));
    await chooseOption(user, within(filters).getByLabelText('Condition operator'), 'notExists');
    expect(
      await screen.findByText('Filter: choose the subquery’s table (Edit subquery).'),
    ).toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: 'Edit subquery' }));
    expect(screen.getByLabelText('Query path')).toHaveTextContent('Main query');
    expect(screen.getByLabelText('Query path')).toHaveTextContent('NOT EXISTS subquery');
    // Sort and limit belong to the main query only.
    expect(screen.queryByRole('region', { name: 'Sort and limit' })).not.toBeInTheDocument();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'orders');
    const link = screen.getByRole('region', { name: 'Link to the outer query' });
    await user.click(
      within(link).getByRole('button', { name: 'orders.customer_id = customers.id' }),
    );
    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(screen.queryByLabelText('Query path')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Filter rows' })).getByText(
        'from orders · linked by 1 column',
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(lastSpec('compile').where!.items[0]).toEqual({
        kind: 'exists',
        not: true,
        subquery: expect.objectContaining({
          from: { table: 'orders', alias: 'orders' },
          correlate: [
            {
              inner: { table: 'orders', column: 'customer_id' },
              outer: { table: 'customers', column: 'id' },
            },
          ],
        }),
      }),
    );
  });

  it('builds a WITH query, reads it as a table and explains UNION mismatches', async () => {
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    let advanced = await openAdvanced(user);

    await user.click(within(advanced).getByRole('button', { name: 'Add WITH query' }));
    await user.click(
      within(screen.getByRole('group', { name: 'WITH query cte_1' })).getByRole('button', {
        name: 'Edit',
      }),
    );
    expect(screen.getByLabelText('Query path')).toHaveTextContent('WITH cte_1');
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'orders');
    await user.click(screen.getByRole('checkbox', { name: 'orders.customer_id' }));
    await user.click(screen.getByRole('button', { name: 'Main query' }));

    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'cte_1');
    // No foreign key links a WITH query, so the join columns are chosen by hand.
    expect(
      await screen.findByText('Choose the columns that join cte_1 to the query.'),
    ).toBeInTheDocument();
    await chooseOption(
      user,
      screen.getByLabelText('Join column from earlier table (cte_1, condition 1)'),
      'customers.id',
    );
    await chooseOption(
      user,
      screen.getByLabelText('Join column of cte_1 (condition 1)'),
      'customer_id',
    );
    await waitFor(() => {
      const spec = lastSpec('compile');
      expect(spec.with).toEqual([
        expect.objectContaining({
          name: 'cte_1',
          query: expect.objectContaining({
            from: { table: 'orders', alias: 'orders' },
            select: [{ kind: 'column', column: { table: 'orders', column: 'customer_id' } }],
          }),
        }),
      ]);
      expect(spec.joins[0]).toMatchObject({ table: 'cte_1', alias: 'cte_1' });
    });

    advanced = screen.getByRole('region', { name: 'Advanced' });
    await user.click(within(advanced).getByRole('button', { name: 'Add UNION query' }));
    await user.click(
      within(screen.getByRole('group', { name: 'UNION query 2' })).getByRole('button', {
        name: 'Edit',
      }),
    );
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'orders');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    // customers (3) + cte_1 (1) columns against orders (3).
    expect(
      await screen.findByText(
        'UNION query 2 returns 3 columns but the main query returns 4. Every part of a UNION must return the same number of columns.',
      ),
    ).toBeInTheDocument();
    expect(runButton()).toBeDisabled();
  });
});
