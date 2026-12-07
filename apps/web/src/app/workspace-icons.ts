import type { WorkspaceId } from '@jarvis/shared';
import { DraftingCompass, Gauge, Network, Wrench, type LucideIcon } from 'lucide-react';

export const WORKSPACE_ICONS: Record<WorkspaceId, LucideIcon> = {
  overview: Gauge,
  schema: DraftingCompass,
  relationships: Network,
  query: Wrench,
};
