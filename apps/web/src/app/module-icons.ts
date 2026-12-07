import type { ModuleId } from '@jarvis/shared';
import { CodeXml, Database, DatabaseZap, GitBranch, Send, type LucideIcon } from 'lucide-react';

/**
 * JARVIS works on databases; E.D.I.T.H. is version control; F.R.I.D.A.Y. writes
 * code; H.O.M.E.R. keeps a fast in-memory store; K.A.R.E.N. sends requests.
 */
export const MODULE_ICONS: Record<ModuleId, LucideIcon> = {
  jarvis: Database,
  edith: GitBranch,
  friday: CodeXml,
  homer: DatabaseZap,
  karen: Send,
};
