import type { DebugLaunch } from '@jarvis/shared';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useDockStore } from '../friday/layout/dock-store';
import { useOutputStore } from '../zoho/output-store';
import { launchDebug } from './debug-client';

/** Starts a session, showing the Debug Console. */
export async function startDebugging(config: DebugLaunch) {
  useOutputStore.getState().show({ kind: 'debug' });
  useDockStore.getState().setOutputOpen(true);
  try {
    await launchDebug(config);
  } catch (error) {
    notify('error', `Could not start ${config.name ?? 'debugging'}`, {
      description: errorMessage(error),
    });
  }
}
