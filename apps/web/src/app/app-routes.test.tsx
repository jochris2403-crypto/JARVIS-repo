import { moduleNav } from './modules';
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
import { MODULE_HOME } from './modules';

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
    settingsOpen: false,
    settingsThemeDraft: null,
    starkTheme: true,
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
  it('opens on F.R.I.D.A.Y., the first module', async () => {
    renderApp('/');
    await waitFor(
      () => expect(screen.getByText(/Boss, there is nothing to work on yet/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
    const modules = screen.getByRole('navigation', { name: 'Modules' });
    expect(
      within(modules)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      expect.stringMatching(/FRIDAY/),
      expect.stringMatching(/EDITH/),
      expect.stringMatching(/VERONICA/),
      expect.stringMatching(/HOMER/),
      expect.stringMatching(/KAREN/),
    ]);
    expect(within(modules).getByRole('link', { name: /FRIDAY/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('opens V.E.R.O.N.I.C.A. on the Overview workspace', async () => {
    renderApp('/overview');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Workspaces' });
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('switches workspace from the tab bar', async () => {
    const user = userEvent.setup();
    renderApp('/overview');
    const tabs = screen.getByRole('navigation', { name: 'Workspaces' });
    await user.click(within(tabs).getByRole('link', { name: 'Workshop' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Workshop' })).toBeInTheDocument();
  });

  it('switches workspace with Alt+digit', async () => {
    const user = userEvent.setup();
    renderApp('/overview');
    await user.keyboard('{Alt>}[Digit3]{/Alt}');
    expect(screen.getByRole('heading', { level: 1, name: 'Holomap' })).toBeInTheDocument();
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
    renderApp('/overview');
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
    // The theme opens in the Settings preview; only Save applies it.
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    expect(
      within(dialog).getByRole('group', { name: 'Preview of the Light theme' }),
    ).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(screen.queryByPlaceholderText('Search views and commands…')).not.toBeInTheDocument();
  });

  it('changes preferences in the settings dialog, applying a theme only on Save', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    await user.click(within(dialog).getByRole('switch', { name: 'Reduce motion' }));
    // Nothing applies before Save.
    expect(document.documentElement.dataset.reducedMotion).not.toBe('true');
    await user.click(within(dialog).getByRole('radio', { name: 'Ember Midnight' }));
    const preview = within(dialog).getByRole('group', {
      name: 'Preview of the Ember Midnight theme',
    });
    expect(preview).toHaveAttribute('data-theme', 'ember-midnight');
    // The preview can be explored.
    await user.click(within(preview).getByRole('button', { name: 'Preview Git' }));
    await user.click(within(preview).getByRole('tab', { name: 'History' }));
    expect(within(preview).getByText('Add a theme preview')).toBeInTheDocument();
    expect(useUiStore.getState().theme).toBe('dark');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(useUiStore.getState().theme).toBe('ember-midnight');
    expect(document.documentElement.dataset.reducedMotion).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument(),
    );
  });

  it('discards a previewed theme when the dialog closes without saving', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    await user.click(within(dialog).getByRole('radio', { name: 'Arctic' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Stark theme' }));
    await user.click(within(dialog).getByRole('button', { name: 'Close without saving' }));
    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().starkTheme).toBe(true);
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
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Suit-Up', 'Black Box', 'Multiverse', 'Armory']);
    expect(within(tabs).getByRole('link', { name: 'Suit-Up' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(within(modules).getByRole('link', { name: /VERONICA/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
  });

  it('marks a tab current on any of its views', async () => {
    renderApp('/edith/rebase');
    const tabs = await screen.findByRole('navigation', { name: 'EDITH views' });
    expect(within(tabs).getByRole('link', { name: 'Black Box' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Suit-Up' })).not.toHaveAttribute('aria-current');
  });

  it('shows plain names everywhere once the Stark theme is turned off in Settings', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    const toggle = within(dialog).getByRole('switch', { name: 'Stark theme' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(useUiStore.getState().starkTheme).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(useUiStore.getState().starkTheme).toBe(false);
    // The dialog hides the page from the accessibility tree; it is still rendered behind it.
    const modules = screen.getByRole('navigation', { name: 'Modules', hidden: true });
    expect(
      within(modules)
        .getAllByRole('link', { hidden: true })
        .map((l) => l.textContent),
    ).toEqual(['Code', 'Git', 'Database', 'Redis', 'API']);
  });

  it('gives FRIDAY, HOMER and KAREN Stark tab names, and plain ones with the theme off', async () => {
    const tabNames = (module: 'friday' | 'homer' | 'karen', stark: boolean) =>
      moduleNav(module, undefined, stark).map((t) => t.label);
    expect(tabNames('friday', true)).toEqual([
      'Blueprints',
      'Recon',
      'Upgrades',
      'Zoho Services',
      'Field Test',
    ]);
    expect(tabNames('friday', false)).toEqual([
      'Explorer',
      'Search',
      'Extensions',
      'Zoho Services',
      'Run and Debug',
    ]);
    expect(tabNames('homer', true)).toEqual(['Vault', 'Comms', 'Reactor']);
    expect(tabNames('homer', false)).toEqual(['Keys', 'Console', 'Server']);
    expect(tabNames('karen', true)).toEqual(['Uplink', 'Sectors', 'Flight Log']);
    expect(tabNames('karen', false)).toEqual(['Requests', 'Environments', 'History']);
  });

  it('names the tabs plainly with the Stark theme off', async () => {
    useUiStore.setState({ starkTheme: false });
    const { unmount } = renderApp('/overview');
    const tabs = screen.getByRole('navigation', { name: 'Workspaces' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Overview', 'Schema', 'Diagram', 'Query']);
    unmount();
    renderApp('/edith/changes');
    const edith = await screen.findByRole('navigation', { name: 'Git views' });
    expect(
      within(edith)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Changes', 'History', 'Branches', 'Stash']);
    await waitFor(() =>
      expect(screen.getByText(/Open a Git repository to see and work with/)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Peter/)).not.toBeInTheDocument();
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
    expect(within(tabs).getByRole('link', { name: 'Blueprints' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Recon' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Upgrades' })).toBeInTheDocument();
    expect(within(tabs).queryByRole('link', { name: 'Conflicts' })).not.toBeInTheDocument();
  });

  it('lists the F.R.I.D.A.Y. editor shortcuts in settings', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    await user.click(within(dialog).getByRole('button', { name: 'Editor shortcuts' }));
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
    expect(screen.getByRole('link', { name: 'Go to F.R.I.D.A.Y.' })).toHaveAttribute(
      'href',
      MODULE_HOME.friday,
    );
  });
});
