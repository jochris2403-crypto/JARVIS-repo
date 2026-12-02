import { type LucideIcon, PanelBottom, PanelLeft, PanelRight } from 'lucide-react';
import type { DockZone } from './dock-store';

export const ZONE_LABEL: Record<DockZone, string> = {
  left: 'Left',
  right: 'Right',
  bottom: 'Bottom',
};

export const ZONE_ICON: Record<DockZone, LucideIcon> = {
  left: PanelLeft,
  right: PanelRight,
  bottom: PanelBottom,
};
