import {
  copilotCompletionSchema,
  copilotStatusSchema,
  type CopilotCompletion,
  type CopilotCompletionInput,
  type CopilotStatus,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

export const copilotStatus = (check = false): Promise<CopilotStatus> =>
  apiRequest(`/copilot${check ? '?check=1' : ''}`, { schema: copilotStatusSchema });

export const installCopilot = (): Promise<CopilotStatus> =>
  apiRequest('/copilot/install', { method: 'POST', body: {}, schema: copilotStatusSchema });

export const copilotSignIn = (): Promise<CopilotStatus> =>
  apiRequest('/copilot/sign-in', { method: 'POST', body: {}, schema: copilotStatusSchema });

export const copilotSignOut = (): Promise<CopilotStatus> =>
  apiRequest('/copilot/sign-out', { method: 'POST', body: {}, schema: copilotStatusSchema });

export const copilotComplete = (
  input: CopilotCompletionInput,
  signal?: AbortSignal,
): Promise<CopilotCompletion> =>
  apiRequest('/copilot/complete', {
    method: 'POST',
    body: input,
    schema: copilotCompletionSchema,
    ...(signal ? { signal } : {}),
  });

export const copilotEvent = (uuid: string, event: 'shown' | 'accepted'): Promise<unknown> =>
  apiRequest('/copilot/event', { method: 'POST', body: { uuid, event }, schema: z.unknown() });
