import { Router } from 'express';
import {
  gitPathSchema,
  gitRevSchema,
  type FridayBlame,
  type FridayRevisionFile,
} from '@jarvis/shared';
import { z } from 'zod';
import { runGit } from '../git/runner.js';
import { requireGit } from '../services/git.service.js';
import { parseInput } from '../middleware/validate.js';
import type { GitService } from '../services/git.service.js';
import { parseBlamePorcelain } from './friday-git.js';

const MAX_BYTES = 5 * 1024 * 1024;
const idSchema = z.uuid();
const showQuery = z.object({
  path: gitPathSchema,
  rev: gitRevSchema.optional(),
  worktree: z.string().min(1).max(4096).optional(),
});
const blameQuery = z.object({
  path: gitPathSchema,
  worktree: z.string().min(1).max(4096).optional(),
});

/**
 * F.R.I.D.A.Y.'s read-only git helpers for the editor: a file as it is in a revision
 * (the git gutter compares with HEAD; Compare with a branch or commit) and blame.
 * Mounted at `/api/friday`; repositories are E.D.I.T.H.'s.
 */
export function createFridayGitRouter(service: GitService): Router {
  const router = Router();

  router.get('/:repoId/show', async (req, res) => {
    const query = parseInput(showQuery, req.query);
    const ctx = await service.context(parseInput(idSchema, req.params.repoId), query.worktree);
    requireGit(ctx);
    const rev = query.rev ?? 'HEAD';
    // `rev:./path` is relative to the working tree's root (the cwd), whatever the path.
    const result = await runGit(['show', `${rev}:./${query.path.replace(/^\/+/, '')}`], {
      cwd: ctx.cwd,
      okCodes: [0, 128],
      maxOutputBytes: MAX_BYTES,
    });
    const found = result.code === 0;
    const binary = found && result.stdout.includes('\0');
    const body: FridayRevisionFile = {
      path: query.path,
      rev,
      content: found && !binary ? result.stdout : null,
      binary,
    };
    res.json(body);
  });

  router.get('/:repoId/blame', async (req, res) => {
    const query = parseInput(blameQuery, req.query);
    const ctx = await service.context(parseInput(idSchema, req.params.repoId), query.worktree);
    requireGit(ctx);
    // Untracked files and paths git does not know: an empty blame, not an error.
    const result = await runGit(['blame', '--porcelain', '--', query.path], {
      cwd: ctx.cwd,
      okCodes: [0, 128],
      maxOutputBytes: MAX_BYTES * 4,
    });
    const body: FridayBlame = {
      path: query.path,
      lines: result.code === 0 ? parseBlamePorcelain(result.stdout) : [],
    };
    res.json(body);
  });

  return router;
}
