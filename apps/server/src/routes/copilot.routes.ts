import { Router } from 'express';
import { copilotCompletionInputSchema, copilotEventInputSchema } from '@jarvis/shared';
import type { CopilotService } from '../copilot/copilot.service.js';
import { AppError } from '../errors/app-error.js';
import { parseInput } from '../middleware/validate.js';
import type { GitService } from '../services/git.service.js';

const OFF = 'Copilot is not set up on this server.';

/** `/api/copilot`: install, sign in to and ask GitHub Copilot. */
export function createCopilotRouter(copilot: CopilotService | undefined, git: GitService): Router {
  const router = Router();
  const need = () => {
    if (!copilot) throw new AppError('FORBIDDEN', OFF);
    return copilot;
  };

  router.get('/', async (req, res) => {
    if (!copilot) {
      res.json({
        available: false,
        reason: OFF,
        installed: false,
        installing: false,
        installError: null,
        version: null,
        running: false,
        auth: 'unknown',
        user: null,
        signIn: null,
        message: null,
      });
      return;
    }
    res.json(req.query.check === '1' ? await copilot.check() : copilot.status());
  });
  router.post('/install', (_req, res) => {
    res.status(202).json(need().install());
  });
  router.post('/sign-in', async (_req, res) => {
    res.json(await need().startSignIn());
  });
  router.post('/sign-out', async (_req, res) => {
    res.json(await need().signOut());
  });
  router.post('/complete', async (req, res) => {
    const input = parseInput(copilotCompletionInputSchema, req.body);
    // The file's root comes from the repository registry, never from the client.
    const ctx = await git.context(input.repoId, input.worktree);
    const rel = input.path.replace(/\\/g, '/');
    if (rel.startsWith('/') || rel.split('/').some((part) => part === '..' || part === '.git')) {
      throw new AppError('BAD_REQUEST', 'Invalid path');
    }
    res.json(
      await need().complete({
        root: ctx.cwd,
        path: rel,
        text: input.text,
        version: input.version,
        position: input.position,
        tabSize: input.tabSize,
        insertSpaces: input.insertSpaces,
        invoked: input.invoked,
      }),
    );
  });
  router.post('/event', async (req, res) => {
    const input = parseInput(copilotEventInputSchema, req.body);
    await need().event(input.uuid, input.event);
    res.status(204).end();
  });
  return router;
}
