import { lazy, Suspense } from 'react';
import { MODULE_ICONS } from '@/app/module-icons';
import { Spinner } from '@/components/ui/spinner';
import { useNames } from '@/lib/names';
import type { DockPanel } from '../layout/dock-layout';
import { MODULE_PANELS, useDockStore, type ModulePanelId } from '../layout/dock-store';
import { OpenModule } from './open-module';

// Each panel's code loads only once it is added: off by default costs nothing.
const CONTENT = {
  edith: lazy(() => import('./edith-mini')),
  jarvis: lazy(() => import('./veronica-mini')),
  homer: lazy(() => import('./homer-mini')),
  karen: lazy(() => import('./karen-mini')),
} satisfies Record<ModulePanelId, unknown>;

/** The module panels added to F.R.I.D.A.Y., ready for the dock layout. */
export function useModulePanels(): Partial<Record<ModulePanelId, DockPanel>> {
  const modules = useDockStore((s) => s.modules);
  const setModuleOpen = useDockStore((s) => s.setModuleOpen);
  const n = useNames();
  const panels: Partial<Record<ModulePanelId, DockPanel>> = {};
  for (const id of MODULE_PANELS) {
    if (!modules[id]) continue;
    const Content = CONTENT[id];
    const name = n.module(id);
    panels[id] = {
      title: name,
      icon: MODULE_ICONS[id],
      actions: <OpenModule id={id} name={name} />,
      onClose: () => setModuleOpen(id, false),
      content: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner className="size-4" />
            </div>
          }
        >
          <Content />
        </Suspense>
      ),
    };
  }
  return panels;
}
