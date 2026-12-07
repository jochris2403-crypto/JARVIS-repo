import { useEffect } from 'react';
import { Navigate } from 'react-router';
import { MODULE_HOME } from '@/app/modules';
import { useUiStore } from '@/stores/ui-store';

/** `/settings` (old links and bookmarks): opens the Settings dialog over the last module. */
export function SettingsPage() {
  const lastModule = useUiStore((s) => s.lastModule);
  useEffect(() => useUiStore.getState().setSettingsOpen(true), []);
  return <Navigate to={MODULE_HOME[lastModule]} replace />;
}
