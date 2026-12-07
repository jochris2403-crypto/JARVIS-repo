import { Router } from 'express';
import type { ChatStatus } from '@jarvis/shared';
import type { ChatService } from '../chat/chat.service.js';

const OFF = 'The chat is not set up on this server.';

/** `/api/chat`: which coding agent CLIs are installed and signed in (`?refresh=1` asks again). */
export function createChatRouter(chat: ChatService | undefined): Router {
  const router = Router();
  router.get('/', async (req, res) => {
    const off: ChatStatus = { available: false, reason: OFF, agents: [] };
    res.json(chat ? await chat.status(req.query.refresh === '1') : off);
  });
  return router;
}
