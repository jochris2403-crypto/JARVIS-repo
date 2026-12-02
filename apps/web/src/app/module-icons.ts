import type { ModuleId } from '@jarvis/shared';
import { CodeXml, Database, Glasses, type LucideIcon } from 'lucide-react';

/** JARVIS works on databases; E.D.I.T.H. is, after all, a pair of glasses; F.R.I.D.A.Y. writes code. */
export const MODULE_ICONS: Record<ModuleId, LucideIcon> = {
  jarvis: Database,
  edith: Glasses,
  friday: CodeXml,
};
