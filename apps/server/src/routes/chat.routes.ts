import { Router } from 'express';
import { chatConnectInputSchema, type ChatStatus } from '@jarvis/shared';
import type { ChatService } from '../chat/chat.service.js';
import { AppError } from '../errors/app-error.js';
import { parseInput } from '../middleware/validate.js';

const OFF = 'Claude chat is not set up on this server.';

/** `/api/chat`: install the Claude agent and connect an Anthropic account. */
export function createChatRouter(chat: ChatService | undefined): Router {
  const router = Router();
  const need = () => {
    if (!chat) throw new AppError('FORBIDDEN', OFF);
    return chat;
  };
  router.get('/', (_req, res) => {
    const off: ChatStatus = {
      available: false,
      reason: OFF,
      installed: false,
      installing: false,
      installError: null,
      version: null,
      account: { connected: false, source: null, hint: null },
    };
    res.json(chat ? chat.status() : off);
  });
  router.post('/install', (_req, res) => {
    res.status(202).json(need().install());
  });
  router.put('/account', async (req, res) => {
    const { apiKey } = parseInput(chatConnectInputSchema, req.body);
    res.json(await need().connect(apiKey));
  });
  router.delete('/account', (_req, res) => {
    res.json(need().disconnect());
  });
  return router;
}
