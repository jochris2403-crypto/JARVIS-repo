import { Router } from 'express';
import { terminalCreateInputSchema } from '@jarvis/shared';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { parseInput } from '../middleware/validate.js';
import type { GitService } from '../services/git.service.js';
import type { TerminalService } from '../services/terminal.service.js';

const idSchema = z.uuid();

/** `/api/terminal`: list, open and close shells. Their I/O goes over the socket. */
export function createTerminalRouter(
  terminal: TerminalService | undefined,
  git: GitService,
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(
      terminal?.info() ?? {
        available: false,
        reason: 'The terminal is not set up on this server.',
        maxSessions: 0,
        sessions: [],
      },
    );
  });

  router.post('/sessions', async (req, res) => {
    if (!terminal) throw new AppError('FORBIDDEN', 'The terminal is not set up on this server.');
    const input = parseInput(terminalCreateInputSchema, req.body);
    // The working directory comes from the repository registry, never from the client.
    const ctx = await git.context(input.repoId, input.worktree);
    res
      .status(201)
      .json(
        terminal.create({ repoId: input.repoId, cwd: ctx.cwd, cols: input.cols, rows: input.rows }),
      );
  });

  router.delete('/sessions/:id', (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    if (!terminal?.kill(id)) throw new AppError('NOT_FOUND', 'That terminal is not running');
    res.status(204).end();
  });

  return router;
}
