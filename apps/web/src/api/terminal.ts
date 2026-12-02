import {
  API_PREFIX,
  terminalInfoSchema,
  terminalSessionSchema,
  type TerminalInfo,
  type TerminalSession,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';
import type { RepoTarget } from './git';

export const terminalInfo = (): Promise<TerminalInfo> =>
  apiRequest('/terminal', { schema: terminalInfoSchema });

export const createTerminal = (
  target: RepoTarget,
  size: { cols: number; rows: number },
): Promise<TerminalSession> =>
  apiRequest('/terminal/sessions', {
    method: 'POST',
    body: {
      repoId: target.repoId,
      ...(target.worktree ? { worktree: target.worktree } : {}),
      ...size,
    },
    schema: terminalSessionSchema,
  });

export const closeTerminal = (id: string): Promise<unknown> =>
  apiRequest(`/terminal/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    schema: z.unknown(),
  });

/** The WebSocket that carries a session's input and output. */
export function terminalSocketUrl(id: string): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/terminal/sessions/${encodeURIComponent(id)}/socket`;
}
