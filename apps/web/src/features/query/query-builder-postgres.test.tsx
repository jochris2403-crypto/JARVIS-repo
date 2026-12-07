import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useQueryStore } from '@/stores/query-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { DEMO_SCHEMA, installFakeApi } from '@/test/fake-api';
import { chooseOption } from '@/test/choose-option';
import { dialectIssues, operatorLabel } from './engine';
import { addComputed, addTable, emptyState } from './model';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000043';

/*
 * The visual builder on a PostgreSQL connection: the same steps as on MySQL, with the
 * options PostgreSQL cannot run disabled, and its own spellings (ILIKE, STRING_AGG).
 */

function install(serverVersion: string) {
  installFakeApi({
    profiles: [
      {
        id: CONNECTION_ID,
        name: 'Shop PG',
        host: '127.0.0.1',
        port: 5432,
        user: 'app',
        database: 'shop',
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 10000,
        readOnly: false,
        engine: 'postgres',
        hasPassword: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastConnectedAt: '2026-01-01T00:00:00.000Z',
        connected: true,
        serverVersion,
      },
    ],
  });
  // PostgreSQL opens `public` by default; the fake server's demo schema is `shop`.
  useConnectionStore.setState({
    activeId: CONNECTION_ID,
    lastDatabase: { [CONNECTION_ID]: 'shop' },
  });
}

async function renderQueryBuilder() {
  render(
    <MemoryRouter initialEntries={['/query?mode=visual']}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Workshop' });
  return userEvent.setup();
}

const steps = () => screen.getByLabelText('Query steps');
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
});

describe('visual query builder on PostgreSQL', () => {
  it('opens the visual builder, not only the SQL editor', async () => {
    install('PostgreSQL 17.2');
    await renderQueryBuilder();
    expect(screen.getByRole('radiogroup', { name: 'Workshop mode' })).toBeInTheDocument();
    expect(within(steps()).getByLabelText('Add table')).toBeInTheDocument();
  });

  it('spells pattern operators and GROUP_CONCAT the PostgreSQL way', async () => {
    install('PostgreSQL 17.2');
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');

    const filters = screen.getByRole('region', { name: 'Filter rows' });
    await user.click(within(filters).getByRole('button', { name: 'Add filter' }));
    const operators = await optionsOf(user, within(filters).getByLabelText('Condition operator'));
    const labels = operators.map((o) => o.textContent?.trim());
    expect(labels).toContain('ILIKE');
    expect(labels).toContain('~* (regex)');
    expect(labels).not.toContain('REGEXP');
    await user.keyboard('{Escape}');

    const summarize = screen.getByRole('region', { name: 'Summarize' });
    await user.click(within(summarize).getByRole('button', { name: 'Add aggregate' }));
    const functions = await optionsOf(user, within(summarize).getByLabelText('Aggregate function'));
    expect(functions.map((o) => o.textContent?.trim())).toContain('STRING_AGG — join values');
    // PostgreSQL 17 has BIT_XOR.
    const bitXor = functions.find((o) => o.dataset.value === 'BIT_XOR')!;
    expect(bitXor).not.toHaveAttribute('aria-disabled');
  });

  it('disables BIT_XOR before PostgreSQL 14', async () => {
    install('PostgreSQL 13.9');
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    const summarize = screen.getByRole('region', { name: 'Summarize' });
    await user.click(within(summarize).getByRole('button', { name: 'Add aggregate' }));
    const functions = await optionsOf(user, within(summarize).getByLabelText('Aggregate function'));
    const bitXor = functions.find((o) => o.dataset.value === 'BIT_XOR')!;
    expect(bitXor).toHaveAttribute('aria-disabled', 'true');
    expect(bitXor).toHaveTextContent('not available on this server');
  });

  it('disables CAST to unsigned, and blocks a draft that uses it', async () => {
    install('PostgreSQL 17.2');
    const user = await renderQueryBuilder();
    await chooseOption(user, within(steps()).getByLabelText('Add table'), 'customers');
    const advanced = screen.getByRole('region', { name: 'Advanced' });
    await user.click(within(advanced).getByRole('button', { name: /Advanced/ }));
    await chooseOption(user, within(advanced).getByLabelText('Add computed column'), 'cast');
    const types = await optionsOf(user, within(advanced).getByLabelText(/^Type of /));
    const unsigned = types.find((o) => o.dataset.value === 'unsigned')!;
    expect(unsigned).toHaveAttribute('aria-disabled', 'true');
    expect(unsigned).toHaveTextContent('not available in PostgreSQL');
    expect(types.find((o) => o.dataset.value === 'signed')).not.toHaveAttribute('aria-disabled');
    await user.keyboard('{Escape}');

    // A draft that already uses it (say, reopened from MySQL) says why it cannot run.
    useQueryStore.getState().update((b) => ({
      ...b,
      computed: b.computed.map((c) =>
        c.expr.kind === 'cast' ? { ...c, expr: { ...c.expr, as: 'unsigned' } } : c,
      ),
    }));
    expect(
      await screen.findByText(/PostgreSQL has no unsigned integers/, { selector: 'li, p, span' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Run query' })[0]).toBeDisabled(),
    );
  });
});

describe('dialect rules', () => {
  it('keeps MySQL labels and finds nothing to refuse on MySQL', () => {
    expect(operatorLabel('regexp', 'mysql')).toBe('REGEXP');
    expect(operatorLabel('like', 'postgres')).toBe('ILIKE');
    const draft = addComputed(addTable(emptyState(), DEMO_SCHEMA, 'customers'), 'cast');
    const unsigned = {
      ...draft,
      computed: draft.computed.map((c) =>
        c.expr.kind === 'cast' ? { ...c, expr: { ...c.expr, as: 'unsigned' as const } } : c,
      ),
    };
    expect(
      dialectIssues(unsigned, { engine: 'mysql', label: 'MySQL', serverVersion: null }),
    ).toEqual([]);
    expect(
      dialectIssues(unsigned, { engine: 'postgres', label: 'PostgreSQL', serverVersion: null }),
    ).toHaveLength(1);
  });
});
