import type { ZohoStatus } from '@jarvis/shared';
import { setZohoConnection } from './zoho-client';
import { useZohoStore } from './zoho-store';

/** Applies a new status from the server and (dis)connects the socket to match. */
export function applyZohoStatus(status: ZohoStatus) {
  useZohoStore.getState().setStatus(status);
  setZohoConnection(status.available && status.enabled);
}

export function hostLabel(status: ZohoStatus | null): {
  text: string;
  tone: 'ok' | 'busy' | 'bad' | 'off';
} {
  if (!status) return { text: 'Checking…', tone: 'busy' };
  if (!status.available) return { text: 'Unavailable on this server', tone: 'off' };
  if (!status.enabled) return { text: 'Off', tone: 'off' };
  if (!status.extension) return { text: 'Extension not found', tone: 'bad' };
  if (status.host === 'crashed') return { text: 'Stopped with an error', tone: 'bad' };
  if (status.host === 'starting' || (status.host === 'running' && !status.activated))
    return { text: 'Starting…', tone: 'busy' };
  if (status.host === 'running') return { text: 'Running', tone: 'ok' };
  return { text: 'Stopped', tone: 'off' };
}
