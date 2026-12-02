import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AppRoutes } from '@/app/app-routes';
import { getTheme } from '@/lib/themes';
import { useUiStore } from '@/stores/ui-store';
import '@/styles/index.css';

// Apply the saved interface scale and theme before first paint so the UI does not flash.
{
  const { uiScale, theme } = useUiStore.getState();
  const root = document.documentElement;
  root.style.setProperty('--ui-scale', String(uiScale));
  if (theme !== 'system') {
    root.dataset.theme = theme;
    root.dataset.mode = getTheme(theme).mode;
  }
}

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  </StrictMode>,
);
