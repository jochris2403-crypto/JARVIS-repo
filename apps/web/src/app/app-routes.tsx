import { WORKSPACES } from '@jarvis/shared';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { AuthGate } from '@/features/auth/auth-gate';
import { EdithPage } from '@/pages/edith-page';
import { FridayPage } from '@/pages/friday-page';
import { HomerPage } from '@/pages/homer-page';
import { KarenPage } from '@/pages/karen-page';
import { NotFoundPage } from '@/pages/not-found-page';
import { SettingsPage } from '@/pages/settings-page';
import { WorkspacePage } from '@/pages/workspace-page';
import {
  EDITH_BASE_PATH,
  FRIDAY_BASE_PATH,
  HOMER_BASE_PATH,
  KAREN_BASE_PATH,
  MODULE_HOME,
} from './modules';
import { legacyWorkspaceRedirect, SETTINGS_PATH, workspacePath } from './paths';

/** Tabs merged away keep their old links working: `/data`, `/structure`, `/manage`. */
const LEGACY_PATHS = ['/data', '/structure', '/manage'] as const;

function LegacyRedirect() {
  const { pathname, search } = useLocation();
  return <Navigate to={legacyWorkspaceRedirect(pathname, search)} replace />;
}

/** Route table. Rendered inside a router by `App` (browser) or tests (memory). */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AuthGate />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to={MODULE_HOME.friday} replace />} />
          {WORKSPACES.map(({ id }) => (
            <Route key={id} path={workspacePath(id)} element={<WorkspacePage id={id} />} />
          ))}
          {LEGACY_PATHS.map((path) => (
            <Route key={path} path={path} element={<LegacyRedirect />} />
          ))}
          <Route path={EDITH_BASE_PATH} element={<Navigate to={MODULE_HOME.edith} replace />} />
          <Route path={`${EDITH_BASE_PATH}/:view`} element={<EdithPage />} />
          <Route path={FRIDAY_BASE_PATH} element={<Navigate to={MODULE_HOME.friday} replace />} />
          <Route path={`${FRIDAY_BASE_PATH}/:view`} element={<FridayPage />} />
          <Route path={HOMER_BASE_PATH} element={<Navigate to={MODULE_HOME.homer} replace />} />
          <Route path={`${HOMER_BASE_PATH}/:view`} element={<HomerPage />} />
          <Route path={KAREN_BASE_PATH} element={<Navigate to={MODULE_HOME.karen} replace />} />
          <Route path={`${KAREN_BASE_PATH}/:view`} element={<KarenPage />} />
          <Route path={SETTINGS_PATH} element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
