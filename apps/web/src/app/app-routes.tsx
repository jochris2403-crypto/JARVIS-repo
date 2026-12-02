import { WORKSPACES } from '@jarvis/shared';
import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { AuthGate } from '@/features/auth/auth-gate';
import { EdithPage } from '@/pages/edith-page';
import { FridayPage } from '@/pages/friday-page';
import { NotFoundPage } from '@/pages/not-found-page';
import { SettingsPage } from '@/pages/settings-page';
import { WorkspacePage } from '@/pages/workspace-page';
import { EDITH_BASE_PATH, FRIDAY_BASE_PATH, MODULE_HOME } from './modules';
import { DEFAULT_WORKSPACE, SETTINGS_PATH, workspacePath } from './paths';

/** Route table. Rendered inside a router by `App` (browser) or tests (memory). */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AuthGate />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to={workspacePath(DEFAULT_WORKSPACE)} replace />} />
          {WORKSPACES.map(({ id }) => (
            <Route key={id} path={workspacePath(id)} element={<WorkspacePage id={id} />} />
          ))}
          <Route path={EDITH_BASE_PATH} element={<Navigate to={MODULE_HOME.edith} replace />} />
          <Route path={`${EDITH_BASE_PATH}/:view`} element={<EdithPage />} />
          <Route path={FRIDAY_BASE_PATH} element={<Navigate to={MODULE_HOME.friday} replace />} />
          <Route path={`${FRIDAY_BASE_PATH}/:view`} element={<FridayPage />} />
          <Route path={SETTINGS_PATH} element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
