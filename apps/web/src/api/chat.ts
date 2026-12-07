import { API_PREFIX, chatStatusSchema, type ChatStatus } from '@jarvis/shared';
import { apiRequest } from './client';

/** Which coding agent CLIs the server has, and whether they are signed in. */
export const chatStatus = (refresh = false): Promise<ChatStatus> =>
  apiRequest(`/chat${refresh ? '?refresh=1' : ''}`, { schema: chatStatusSchema });

/** The WebSocket that carries the chat's conversations. */
export function chatSocketUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/chat/socket`;
}
