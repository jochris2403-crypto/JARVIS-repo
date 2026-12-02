import { API_PREFIX, ideInfoSchema, type IdeInfo } from '@jarvis/shared';
import { apiRequest } from './client';

export const ideInfo = (): Promise<IdeInfo> => apiRequest('/ide', { schema: ideInfoSchema });

/** The WebSocket that links this tab to the Claude Code bridge. */
export function ideSocketUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/ide/socket`;
}
