import type { ModuleId, WorkspaceId } from '@jarvis/shared';
import { useNames } from '@/lib/names';

/** A V.E.R.O.N.I.C.A. tab's name as text, for headings and sentences. */
export function WorkspaceName({ id }: { id: WorkspaceId }) {
  return <>{useNames().workspace(id)}</>;
}

/** A module's name as text, for headings and sentences. */
export function ModuleName({ id }: { id: ModuleId }) {
  return <>{useNames().module(id)}</>;
}

/** "E.D.I.T.H." or "STARK", for sentences about what the module does. */
export function ActorName({ id }: { id: ModuleId }) {
  return <>{useNames().actor(id)}</>;
}
