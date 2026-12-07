import { Router, type Request } from 'express';
import {
  gitBranchCreateInputSchema,
  gitBrowseQuerySchema,
  gitBranchDeleteInputSchema,
  gitBranchRenameInputSchema,
  gitCheckoutInputSchema,
  gitCherryPickInputSchema,
  gitCloneInputSchema,
  gitCommitInputSchema,
  gitDiffQuerySchema,
  gitFetchInputSchema,
  gitFileDeleteInputSchema,
  gitFileRenameInputSchema,
  gitFileWriteInputSchema,
  gitSearchQuerySchema,
  gitIdentityInputSchema,
  gitLogQuerySchema,
  gitMergeInputSchema,
  gitNameInputSchema,
  gitOperationControlInputSchema,
  gitPatchInputSchema,
  gitPathSchema,
  gitPathsInputSchema,
  gitPullInputSchema,
  gitPushInputSchema,
  gitRebaseInputSchema,
  gitRefNameSchema,
  gitRemoteInputSchema,
  gitRemoteUpdateInputSchema,
  gitRepoAddInputSchema,
  gitRepoUpdateInputSchema,
  gitResetInputSchema,
  gitResolveInputSchema,
  gitRevertInputSchema,
  gitRevSchema,
  gitSimpleRebaseInputSchema,
  gitStashApplyInputSchema,
  gitStashBranchInputSchema,
  gitStashIndexInputSchema,
  gitStashPushInputSchema,
  gitTagCreateInputSchema,
  gitUpstreamInputSchema,
  gitWorktreeAddInputSchema,
  gitWorktreeLockInputSchema,
  gitWorktreeRemoveInputSchema,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { GitService } from '../services/git.service.js';

const idSchema = z.uuid();
const worktreeQuerySchema = z.object({ worktree: z.string().min(1).max(4096).optional() });
const pathQuerySchema = z.object({ path: gitPathSchema });
const pushTagSchema = z.strictObject({
  remote: gitRefNameSchema,
  tag: gitRefNameSchema,
  delete: z.boolean().default(false),
});

const RAW_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

/** Content type for a previewed file; anything unknown is plain bytes. */
export function rawContentType(file: string): string {
  const ext = /\.([^./]+)$/.exec(file)?.[1]?.toLowerCase() ?? '';
  return RAW_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * E.D.I.T.H. routes. Every repository route accepts `?worktree=<path>` to act
 * on one of the repository's linked worktrees instead of its main one.
 */
export function createGitRouter(service: GitService): Router {
  const router = Router();

  const ctx = (req: Request) =>
    service.context(
      parseInput(idSchema, req.params.repoId),
      parseInput(worktreeQuerySchema, req.query).worktree,
    );

  router.get('/info', async (_req, res) => {
    res.json(await service.info());
  });

  router.get('/browse', (req, res) => {
    const query = parseInput(gitBrowseQuerySchema, req.query);
    res.json(service.browse(query.path, query.hidden === '1'));
  });

  // Repositories
  router.get('/repos', (_req, res) => {
    res.json(service.listRepos());
  });
  router.post('/repos', async (req, res) => {
    res.status(201).json(await service.addRepo(parseInput(gitRepoAddInputSchema, req.body)));
  });
  router.post('/repos/clone', (req, res) => {
    res.status(202).json(service.clone(parseInput(gitCloneInputSchema, req.body)));
  });
  router.patch('/repos/:repoId', (req, res) => {
    const { name } = parseInput(gitRepoUpdateInputSchema, req.body);
    res.json(service.renameRepo(parseInput(idSchema, req.params.repoId), name));
  });
  router.get('/repos/:repoId/nested', (req, res) => {
    res.json(service.nestedRepos(parseInput(idSchema, req.params.repoId)));
  });
  router.delete('/repos/:repoId', (req, res) => {
    service.removeRepo(parseInput(idSchema, req.params.repoId));
    res.json({ deleted: true });
  });

  // Jobs (clone, fetch, pull, push)
  router.get('/jobs/:jobId', (req, res) => {
    res.json(service.jobs.get(parseInput(idSchema, req.params.jobId)));
  });
  router.post('/jobs/:jobId/cancel', (req, res) => {
    res.json(service.jobs.cancel(parseInput(idSchema, req.params.jobId)));
  });

  const r = (sub: string) => `/repos/:repoId${sub}`;

  // Status, index, files
  router.get(r('/status'), async (req, res) => {
    res.json(await service.status(await ctx(req)));
  });
  router.post(r('/stage'), async (req, res) => {
    res.json(await service.stage(await ctx(req), parseInput(gitPathsInputSchema, req.body)));
  });
  router.post(r('/unstage'), async (req, res) => {
    res.json(await service.unstage(await ctx(req), parseInput(gitPathsInputSchema, req.body)));
  });
  router.post(r('/discard'), async (req, res) => {
    res.json(await service.discard(await ctx(req), parseInput(gitPathsInputSchema, req.body)));
  });
  router.post(r('/apply-patch'), async (req, res) => {
    res.json(await service.applyPatch(await ctx(req), parseInput(gitPatchInputSchema, req.body)));
  });
  router.get(r('/diff'), async (req, res) => {
    res.json(await service.diff(await ctx(req), parseInput(gitDiffQuerySchema, req.query)));
  });
  router.get(r('/file'), async (req, res) => {
    res.json(service.readFile(await ctx(req), parseInput(pathQuerySchema, req.query).path));
  });
  // The bytes of a file, for the IDE's image, PDF, audio and video viewers.
  router.get(r('/raw'), async (req, res) => {
    const file = parseInput(pathQuerySchema, req.query).path;
    const { full, size } = service.rawFile(await ctx(req), file);
    res.setHeader('Content-Type', rawContentType(file));
    res.setHeader('Content-Length', String(size));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Opened directly, an SVG or HTML file must not run scripts with the app's cookies.
    // (Chrome refuses to show a PDF in a sandboxed document, and its viewer runs no page script.)
    if (!file.toLowerCase().endsWith('.pdf')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; sandbox",
      );
    }
    res.sendFile(full, { dotfiles: 'allow' });
  });
  router.get(r('/files'), async (req, res) => {
    res.json(await service.listFiles(await ctx(req)));
  });
  router.post(r('/files/rename'), async (req, res) => {
    res.json(
      await service.renameFile(await ctx(req), parseInput(gitFileRenameInputSchema, req.body)),
    );
  });
  router.post(r('/files/delete'), async (req, res) => {
    res.json(
      await service.deleteFile(await ctx(req), parseInput(gitFileDeleteInputSchema, req.body)),
    );
  });
  router.get(r('/search'), async (req, res) => {
    res.json(await service.search(await ctx(req), parseInput(gitSearchQuerySchema, req.query)));
  });
  router.put(r('/file'), async (req, res) => {
    res.json(
      await service.writeFile(await ctx(req), parseInput(gitFileWriteInputSchema, req.body)),
    );
  });

  // Commits
  router.post(r('/commit'), async (req, res) => {
    res.json(await service.commit(await ctx(req), parseInput(gitCommitInputSchema, req.body)));
  });
  router.get(r('/log'), async (req, res) => {
    res.json(await service.log(await ctx(req), parseInput(gitLogQuerySchema, req.query)));
  });
  router.get(r('/commits/:rev'), async (req, res) => {
    res.json(await service.commitDetail(await ctx(req), parseInput(gitRevSchema, req.params.rev)));
  });
  router.get(r('/identity'), async (req, res) => {
    res.json(await service.identity(await ctx(req)));
  });
  router.put(r('/identity'), async (req, res) => {
    res.json(
      await service.setIdentity(await ctx(req), parseInput(gitIdentityInputSchema, req.body)),
    );
  });

  // Branches and tags
  router.get(r('/refs'), async (req, res) => {
    res.json(await service.refs(await ctx(req)));
  });
  router.post(r('/branches'), async (req, res) => {
    res.json(
      await service.createBranch(await ctx(req), parseInput(gitBranchCreateInputSchema, req.body)),
    );
  });
  router.post(r('/branches/rename'), async (req, res) => {
    res.json(
      await service.renameBranch(await ctx(req), parseInput(gitBranchRenameInputSchema, req.body)),
    );
  });
  router.post(r('/branches/delete'), async (req, res) => {
    res.json(
      await service.deleteBranch(await ctx(req), parseInput(gitBranchDeleteInputSchema, req.body)),
    );
  });
  router.post(r('/branches/upstream'), async (req, res) => {
    res.json(
      await service.setUpstream(await ctx(req), parseInput(gitUpstreamInputSchema, req.body)),
    );
  });
  router.post(r('/checkout'), async (req, res) => {
    res.json(await service.checkout(await ctx(req), parseInput(gitCheckoutInputSchema, req.body)));
  });
  router.post(r('/merge'), async (req, res) => {
    res.json(await service.merge(await ctx(req), parseInput(gitMergeInputSchema, req.body)));
  });
  router.post(r('/tags'), async (req, res) => {
    res.json(
      await service.createTag(await ctx(req), parseInput(gitTagCreateInputSchema, req.body)),
    );
  });
  router.post(r('/tags/delete'), async (req, res) => {
    res.json(
      await service.deleteTag(await ctx(req), parseInput(gitNameInputSchema, req.body).name),
    );
  });
  router.post(r('/tags/push'), async (req, res) => {
    const input = parseInput(pushTagSchema, req.body);
    res.status(202).json(service.pushTag(await ctx(req), input.remote, input.tag, input.delete));
  });

  // Remotes and network
  router.get(r('/remotes'), async (req, res) => {
    res.json(await service.remotes(await ctx(req)));
  });
  router.post(r('/remotes'), async (req, res) => {
    res.json(await service.addRemote(await ctx(req), parseInput(gitRemoteInputSchema, req.body)));
  });
  router.patch(r('/remotes'), async (req, res) => {
    res.json(
      await service.updateRemote(await ctx(req), parseInput(gitRemoteUpdateInputSchema, req.body)),
    );
  });
  router.post(r('/remotes/delete'), async (req, res) => {
    res.json(
      await service.removeRemote(await ctx(req), parseInput(gitNameInputSchema, req.body).name),
    );
  });
  router.post(r('/fetch'), async (req, res) => {
    res.status(202).json(service.fetch(await ctx(req), parseInput(gitFetchInputSchema, req.body)));
  });
  router.post(r('/pull'), async (req, res) => {
    res.status(202).json(service.pull(await ctx(req), parseInput(gitPullInputSchema, req.body)));
  });
  router.post(r('/push'), async (req, res) => {
    res
      .status(202)
      .json(await service.push(await ctx(req), parseInput(gitPushInputSchema, req.body)));
  });

  // Worktrees
  router.get(r('/worktrees'), async (req, res) => {
    res.json(await service.worktrees(await ctx(req)));
  });
  router.post(r('/worktrees'), async (req, res) => {
    res.json(
      await service.addWorktree(await ctx(req), parseInput(gitWorktreeAddInputSchema, req.body)),
    );
  });
  router.post(r('/worktrees/remove'), async (req, res) => {
    res.json(
      await service.removeWorktree(
        await ctx(req),
        parseInput(gitWorktreeRemoveInputSchema, req.body),
      ),
    );
  });
  router.post(r('/worktrees/lock'), async (req, res) => {
    res.json(
      await service.lockWorktree(await ctx(req), parseInput(gitWorktreeLockInputSchema, req.body)),
    );
  });
  router.post(r('/worktrees/prune'), async (req, res) => {
    res.json(await service.pruneWorktrees(await ctx(req)));
  });

  // Stash
  router.get(r('/stashes'), async (req, res) => {
    res.json(await service.stashes(await ctx(req)));
  });
  router.post(r('/stashes'), async (req, res) => {
    res.json(
      await service.stashPush(await ctx(req), parseInput(gitStashPushInputSchema, req.body)),
    );
  });
  router.post(r('/stashes/apply'), async (req, res) => {
    res.json(
      await service.stashApply(await ctx(req), parseInput(gitStashApplyInputSchema, req.body)),
    );
  });
  router.post(r('/stashes/drop'), async (req, res) => {
    res.json(
      await service.stashDrop(await ctx(req), parseInput(gitStashIndexInputSchema, req.body).index),
    );
  });
  router.post(r('/stashes/clear'), async (req, res) => {
    res.json(await service.stashClear(await ctx(req)));
  });
  router.post(r('/stashes/branch'), async (req, res) => {
    res.json(
      await service.stashBranch(await ctx(req), parseInput(gitStashBranchInputSchema, req.body)),
    );
  });

  // History rewriting and operations in progress
  router.post(r('/cherry-pick'), async (req, res) => {
    res.json(
      await service.cherryPick(await ctx(req), parseInput(gitCherryPickInputSchema, req.body)),
    );
  });
  router.post(r('/revert'), async (req, res) => {
    res.json(await service.revert(await ctx(req), parseInput(gitRevertInputSchema, req.body)));
  });
  router.post(r('/reset'), async (req, res) => {
    res.json(await service.reset(await ctx(req), parseInput(gitResetInputSchema, req.body)));
  });
  router.post(r('/rebase'), async (req, res) => {
    res.json(
      await service.rebase(await ctx(req), parseInput(gitSimpleRebaseInputSchema, req.body)),
    );
  });
  router.post(r('/rebase/interactive'), async (req, res) => {
    res.json(
      await service.interactiveRebase(await ctx(req), parseInput(gitRebaseInputSchema, req.body)),
    );
  });
  router.post(r('/operation'), async (req, res) => {
    res.json(
      await service.controlOperation(
        await ctx(req),
        parseInput(gitOperationControlInputSchema, req.body),
      ),
    );
  });
  router.get(r('/conflict'), async (req, res) => {
    res.json(
      await service.conflictVersions(await ctx(req), parseInput(pathQuerySchema, req.query).path),
    );
  });
  router.post(r('/resolve'), async (req, res) => {
    res.json(await service.resolve(await ctx(req), parseInput(gitResolveInputSchema, req.body)));
  });

  return router;
}
