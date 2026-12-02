import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { installFakeApi } from '@/test/fake-api';
import { AppRoutes } from './app-routes';

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useUiStore.setState({
    theme: 'dark',
    reducedMotion: false,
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
  installFakeApi();
});

describe('application shell', () => {
  it('opens on the Overview workspace', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Workspaces' });
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('switches workspace from the tab bar', async () => {
    const user = userEvent.setup();
    renderApp('/');
    const tabs = screen.getByRole('navigation', { name: 'Workspaces' });
    await user.click(within(tabs).getByRole('link', { name: 'Query Builder' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Query Builder' })).toBeInTheDocument();
  });

  it('switches workspace with Alt+digit', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.keyboard('{Alt>}[Digit3]{/Alt}');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Relationship Designer' }),
    ).toBeInTheDocument();
  });

  it('reports live server status from /api/health', async () => {
    renderApp('/overview');
    expect(await screen.findByText('Server online')).toBeInTheDocument();
    expect(screen.getByText('Node 24.0.0')).toBeInTheDocument();
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
  });

  it('shows an offline state and notifies when the server is unreachable', async () => {
    installFakeApi({ online: false });
    renderApp('/overview');
    expect(await screen.findByText('Server offline')).toBeInTheDocument();
    expect(screen.getByText('The web app cannot reach the STARK API.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notifications (1 unread)' })).toBeInTheDocument();
  });

  it('collapses and expands the sidebar', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toHaveAttribute(
      'data-collapsed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Saved queries' }));
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toHaveAttribute(
      'data-collapsed',
      'false',
    );
    expect(screen.getByText('No saved queries')).toBeInTheDocument();
  });

  it('runs commands from the command palette', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByPlaceholderText('Search views and commands…');
    await user.type(input, 'theme light');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(screen.queryByPlaceholderText('Search views and commands…')).not.toBeInTheDocument();
  });

  it('changes preferences on the settings page', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    await user.click(screen.getByRole('switch', { name: 'Reduce motion' }));
    expect(document.documentElement.dataset.reducedMotion).toBe('true');
    await user.click(screen.getByRole('radio', { name: 'System' }));
    expect(useUiStore.getState().theme).toBe('system');
  });

  it('switches to the E.D.I.T.H. module and back', async () => {
    const user = userEvent.setup();
    renderApp('/overview');
    const modules = screen.getByRole('navigation', { name: 'Modules' });
    await user.click(within(modules).getByRole('link', { name: /EDITH/ }));
    await waitFor(
      () => expect(screen.getByText(/Peter, meet your new glasses/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
    const tabs = screen.getByRole('navigation', { name: 'EDITH views' });
    expect(within(tabs).getByRole('link', { name: 'Changes' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Interactive Rebase' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Reset' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Conflicts' })).toBeInTheDocument();
    await user.click(within(modules).getByRole('link', { name: /JARVIS/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
  });

  it('redirects /edith to its Changes view', async () => {
    renderApp('/edith');
    await waitFor(
      () => expect(screen.getByText(/Peter, meet your new glasses/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  it('opens the F.R.I.D.A.Y. IDE from the module switcher', async () => {
    const user = userEvent.setup();
    renderApp('/overview');
    const modules = screen.getByRole('navigation', { name: 'Modules' });
    await user.click(within(modules).getByRole('link', { name: /FRIDAY/ }));
    await waitFor(
      () => expect(screen.getByText(/Boss, there is nothing to work on yet/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
    const tabs = screen.getByRole('navigation', { name: 'FRIDAY views' });
    expect(within(tabs).getByRole('link', { name: 'Explorer' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Search' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Extensions' })).toBeInTheDocument();
    expect(within(tabs).queryByRole('link', { name: 'Conflicts' })).not.toBeInTheDocument();
  });

  it('lists the F.R.I.D.A.Y. editor shortcuts in settings', () => {
    renderApp('/settings');
    const files = screen.getByRole('region', { name: 'Files shortcuts' });
    expect(within(files).getByText('Open file by name')).toBeInTheDocument();
    const search = screen.getByRole('region', { name: 'Search shortcuts' });
    expect(within(search).getByText('Search in all files')).toBeInTheDocument();
    expect(within(search).getByText('Find in file')).toBeInTheDocument();
    const navigation = screen.getByRole('region', { name: 'Navigation shortcuts' });
    expect(within(navigation).getByText('Go to method / class in file')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Conflicts shortcuts' })).toBeInTheDocument();
  });

  it('renders a not-found page for unknown routes', () => {
    renderApp('/nope');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toHaveAttribute(
      'href',
      '/overview',
    );
  });
});
