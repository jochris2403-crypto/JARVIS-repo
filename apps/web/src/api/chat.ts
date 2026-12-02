import { API_PREFIX, chatStatusSchema, type ChatStatus } from '@jarvis/shared';
import { apiRequest } from './client';

export const chatStatus = (): Promise<ChatStatus> =>
  apiRequest('/chat', { schema: chatStatusSchema });

export const installChat = (): Promise<ChatStatus> =>
  apiRequest('/chat/install', { method: 'POST', body: {}, schema: chatStatusSchema });

/** Checks the key with Anthropic and keeps it (encrypted) on the server. */
export const connectChat = (apiKey: string): Promise<ChatStatus> =>
  apiRequest('/chat/account', { method: 'PUT', body: { apiKey }, schema: chatStatusSchema });

export const disconnectChat = (): Promise<ChatStatus> =>
  apiRequest('/chat/account', { method: 'DELETE', schema: chatStatusSchema });

/** The WebSocket that carries the chat's conversations. */
export function chatSocketUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/chat/socket`;
}
