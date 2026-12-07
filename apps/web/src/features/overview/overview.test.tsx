import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes } from '@/app/app-routes';
import { useConnectionStore } from '@/stores/connection-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { installFakeApi, type FakeApi } from '@/test/fake-api';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
let api: FakeApi;

beforeEach(() => {
  useUiStore.setState({ sidebarCollapsed: false, sidebarSections: DEFAULT_SIDEBAR_SECTIONS });
  useConnectionStore.getState().reset();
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

function renderOverview() {
  render(
    <MemoryRouter initialEntries={['/overview']}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

describe('database overview dashboard', () => {
  it('shows server metadata and figures from the schema', async () => {
    renderOverview();
    const server = await screen.findByRole('region', { name: 'Server' });
    expect(await within(server).findByText(/MySQL Community Server/)).toBeInTheDocument();
    expect(within(server).getByText('2h 0m')).toBeInTheDocument();
    expect(within(server).getByText('3 open of 151 allowed')).toBeInTheDocument();
    expect(within(server).getByText('14,400 · 2.0/s average')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Largest tables' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /most connected tables/ })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Recent query activity' })).toBeInTheDocument();
    expect(
      api.requests.some(
        (r) => r.path === '/connections/' + CONNECTION_ID + '/databases/shop/overview',
      ),
    ).toBe(true);
  });

  it('says what the account may not read instead of inventing it', async () => {
    api.library.overview = {
      ...api.library.overview,
      status: [],
      server: { ...api.library.overview.server, uptimeSeconds: null },
      unavailable: ['status'],
      eventCount: null,
    };
    renderOverview();
    const server = await screen.findByRole('region', { name: 'Server' });
    expect(await within(server).findByText(/may not read server status/)).toBeInTheDocument();
    expect(within(server).queryByText('Uptime')).not.toBeInTheDocument();
  });
});
