import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  gitActionResultSchema,
  gitCommitDetailSchema,
  gitDiffSchema,
  gitJobSchema,
  gitLogSchema,
  gitRefsSchema,
  gitBrowseResultSchema,
  gitRepoSchema,
  gitStatusSchema,
  type GitStatus,
  gitFileListSchema,
  gitSearchResultSchema,
  gitFileContentSchema,
  gitFileSaveResultSchema,
} from '@jarvis/shared';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { git, isolateGit, scratchDir, seededRepo, write } from '../test/git-fixture.js';

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let dirs: string[] = [];
beforeEach(() => {
  ctx = createTestApp();
});
afterEach(async () => {
  await ctx.cleanup();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const track = (dir: string) => {
  dirs.push(dir);
  return dir;
};

async function addRepo(dir: string): Promise<string> {
  const { body } = await request(ctx.app).post('/api/git/repos').send({ path: dir }).expect(201);
  return gitRepoSchema.parse(body).id;
}

async function status(id: string, worktree?: string): Promise<GitStatus> {
  const q = worktree ? `?worktree=${encodeURIComponent(worktree)}` : '';
  const { body } = await request(ctx.app).get(`/api/git/repos/${id}/status${q}`).expect(200);
  return gitStatusSchema.parse(body);
}

const post = (id: string, sub: string, body: object = {}) =>
  request(ctx.app).post(`/api/git/repos/${id}${sub}`).send(body);

const subjects = async (id: string, rev?: string) => {
  const q = rev ? `?rev=${encodeURIComponent(rev)}` : '';
  const { body } = await request(ctx.app).get(`/api/git/repos/${id}/log${q}`).expect(200);
  return gitLogSchema.parse(body).commits.map((c) => c.subject);
};

describe('E.D.I.T.H. repositories', () => {
  it('reports git and the identity', async () => {
    const { body } = await request(ctx.app).get('/api/git/info').expect(200);
    expect(body).toMatchObject({ available: true, userName: 'Tony Stark' });
    expect(body.version).toMatch(/^\d+\.\d+/);
  });

  it('adds a repository by any folder inside it and stores only name and path', async () => {
    const dir = track(seededRepo());
    write(dir, 'src/a.txt', 'a');
    const { body } = await request(ctx.app)
      .post('/api/git/repos')
      .send({ path: path.join(dir, 'src') })
      .expect(201);
    expect(body).toMatchObject({ name: path.basename(dir), path: dir, available: true });
    expect(fs.existsSync(path.join(ctx.dataDir, 'repos.json'))).toBe(true);
    // Adding it twice is refused.
    await request(ctx.app).post('/api/git/repos').send({ path: dir }).expect(409);
    // Removing it from the list leaves the folder alone.
    await request(ctx.app).delete(`/api/git/repos/${body.id}`).expect(200);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
  });

  it('opens a plain folder without running git init; init only when asked', async () => {
    const dir = track(scratchDir());
    const { body } = await request(ctx.app).post('/api/git/repos').send({ path: dir }).expect(201);
    expect(gitRepoSchema.parse(body)).toMatchObject({ path: fs.realpathSync(dir), git: false });
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
    // "New folder" creates the folder, still without git.
    const fresh = path.join(track(scratchDir()), 'new-workspace');
    const created = await request(ctx.app)
      .post('/api/git/repos')
      .send({ path: fresh, create: true })
      .expect(201);
    expect(created.body.git).toBe(false);
    expect(fs.existsSync(path.join(fresh, '.git'))).toBe(false);
    // E.D.I.T.H.'s "New repository" still runs git init.
    const repoDir = track(scratchDir());
    const inited = await request(ctx.app)
      .post('/api/git/repos')
      .send({ path: repoDir, init: true })
      .expect(201);
    expect(inited.body.git).toBe(true);
    expect(fs.existsSync(path.join(repoDir, '.git'))).toBe(true);
  });

  it('a plain folder: files list nested repositories (with their .gitignore), saves work, git is refused', async () => {
    const dir = track(scratchDir());
    write(dir, 'notes.txt', 'needle in the workspace\n');
    write(dir, 'node_modules/x/index.js', 'needle skipped\n');
    const project = path.join(dir, 'Contacts');
    fs.mkdirSync(project);
    git(project, 'init', '-q');
    write(project, '.gitignore', 'build/\n');
    write(project, 'source/App.java', 'class App { /* needle */ }\n');
    write(project, 'build/out.class', 'needle ignored\n');
    write(dir, 'deployment/Contacts/server.xml', '<server/>\n');
    const id = await addRepo(dir);

    const nested = (await request(ctx.app).get(`/api/git/repos/${id}/nested`).expect(200)).body as {
      name: string;
      repoId: string | null;
    }[];
    expect(nested.map((n) => [n.name, n.repoId])).toEqual([['Contacts', null]]);
    const files = gitFileListSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/files`).expect(200)).body,
    );
    expect(files.files).toEqual([
      'Contacts/.gitignore',
      'Contacts/source/App.java',
      'deployment/Contacts/server.xml',
      'notes.txt',
    ]);

    const found = gitSearchResultSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/search?q=needle`).expect(200)).body,
    );
    expect(found.matches.map((m) => m.path).sort()).toEqual([
      'Contacts/source/App.java',
      'notes.txt',
    ]);

    const saved = await request(ctx.app)
      .put(`/api/git/repos/${id}/file`)
      .send({ path: 'Contacts/source/App.java', content: 'class App {}\n' })
      .expect(200);
    expect(gitFileSaveResultSchema.parse(saved.body).status.entries).toEqual([]);
    expect(fs.readFileSync(path.join(project, 'source/App.java'), 'utf8')).toBe('class App {}\n');

    expect((await status(id)).branch).toBeNull();
    const log = await request(ctx.app).get(`/api/git/repos/${id}/log`).expect(400);
    expect(log.body.error.details.reason).toBe('not-a-repo');
    expect(log.body.error.message).toMatch(/Git is not initialised/);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
  });

  it('rejects relative paths and option-like URLs', async () => {
    await request(ctx.app).post('/api/git/repos').send({ path: 'relative/dir' }).expect(400);
    await request(ctx.app)
      .post('/api/git/repos/clone')
      .send({ url: '--upload-pack=touch /tmp/x', path: '/tmp/x' })
      .expect(422);
    await request(ctx.app)
      .post('/api/git/repos/clone')
      .send({ url: 'ext::sh -c touch', path: '/tmp/x' })
      .expect(422);
  });
});

describe('browsing folders to open', () => {
  it('lists the folders inside one folder, never files, and marks repositories', async () => {
    const root = track(scratchDir());
    fs.mkdirSync(path.join(root, 'plain'));
    fs.mkdirSync(path.join(root, 'Project'));
    git(path.join(root, 'Project'), 'init', '-q');
    fs.mkdirSync(path.join(root, '.hidden'));
    fs.writeFileSync(path.join(root, 'secret.txt'), 'never listed');
    const { body } = await request(ctx.app)
      .get(`/api/git/browse?path=${encodeURIComponent(root)}`)
      .expect(200);
    const result = gitBrowseResultSchema.parse(body);
    expect(result.path).toBe(path.resolve(root));
    expect(result.parent).toBe(path.dirname(path.resolve(root)));
    expect(result.git).toBe(false);
    expect(result.unreadable).toBe(false);
    expect(result.entries.map((e) => [e.name, e.git])).toEqual([
      ['plain', false],
      ['Project', true],
    ]);
    expect(JSON.stringify(body)).not.toContain('secret');

    const shown = await request(ctx.app)
      .get(`/api/git/browse?path=${encodeURIComponent(root)}&hidden=1`)
      .expect(200);
    expect(gitBrowseResultSchema.parse(shown.body).entries.map((e) => e.name)).toContain('.hidden');
  });

  it('starts at home, refuses relative paths and files, and reports an unreadable folder', async () => {
    const home = gitBrowseResultSchema.parse(
      (await request(ctx.app).get('/api/git/browse').expect(200)).body,
    );
    expect(home.path).toBe(home.home);
    await request(ctx.app).get('/api/git/browse?path=relative/dir').expect(400);
    const root = track(scratchDir());
    fs.writeFileSync(path.join(root, 'file.txt'), 'x');
    await request(ctx.app)
      .get(`/api/git/browse?path=${encodeURIComponent(path.join(root, 'file.txt'))}`)
      .expect(404);
    // Normalised: `..` resolves before reading.
    const up = await request(ctx.app)
      .get(`/api/git/browse?path=${encodeURIComponent(`${root}/sub/..`)}`)
      .expect(200);
    expect(gitBrowseResultSchema.parse(up.body).path).toBe(root);

    const locked = path.join(root, 'locked');
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      if (process.getuid?.() === 0) return; // root reads everything
      const { body } = await request(ctx.app)
        .get(`/api/git/browse?path=${encodeURIComponent(locked)}`)
        .expect(200);
      expect(gitBrowseResultSchema.parse(body)).toMatchObject({ unreadable: true, entries: [] });
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });
});

describe('status, staging and commits', () => {
  it('lists every file of an untracked folder, not just the folder', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'feature/deep/one.ts', '1\n');
    write(dir, 'feature/two.ts', '2\n');
    const s = await status(id);
    expect(s.entries.filter((e) => e.kind === 'untracked').map((e) => e.path)).toEqual([
      'feature/deep/one.ts',
      'feature/two.ts',
    ]);
  });

  it('groups changes and stages, unstages and discards them', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'README.md', 'line 1\nchanged\nline 3\n');
    write(dir, 'new.txt', 'hello\n');
    let s = await status(id);
    expect(s.branch).toBe('main');
    expect(s.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'README.md', kind: 'tracked', index: '.', worktree: 'M' }),
        expect.objectContaining({ path: 'new.txt', kind: 'untracked' }),
      ]),
    );

    s = gitActionResultSchema.parse(
      (await post(id, '/stage', { paths: ['new.txt'] }).expect(200)).body,
    ).status;
    expect(s.entries.find((e) => e.path === 'new.txt')).toMatchObject({
      kind: 'tracked',
      index: 'A',
    });

    s = gitActionResultSchema.parse(
      (await post(id, '/stage', { all: true }).expect(200)).body,
    ).status;
    expect(s.entries.every((e) => e.index !== '.' && e.worktree === '.')).toBe(true);

    s = gitActionResultSchema.parse(
      (await post(id, '/unstage', { all: true }).expect(200)).body,
    ).status;
    expect(s.entries.find((e) => e.path === 'README.md')).toMatchObject({
      index: '.',
      worktree: 'M',
    });

    s = gitActionResultSchema.parse(
      (await post(id, '/discard', { all: true }).expect(200)).body,
    ).status;
    expect(s.entries).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false);
  });

  it('shows diffs, stages a single hunk from a patch, and commits', async () => {
    const dir = track(scratchDir());
    git(dir, 'init', '-q');
    write(dir, 'f.txt', Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    const id = await addRepo(dir);
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    lines[1] = 'TOP CHANGE';
    lines[18] = 'BOTTOM CHANGE';
    write(dir, 'f.txt', lines.join('\n') + '\n');

    const { body } = await request(ctx.app)
      .get(`/api/git/repos/${id}/diff?source=unstaged&path=f.txt`)
      .expect(200);
    const diff = gitDiffSchema.parse(body);
    expect(diff.files).toHaveLength(1);
    const file = diff.files[0]!;
    expect(file).toMatchObject({
      newPath: 'f.txt',
      status: 'modified',
      additions: 2,
      deletions: 2,
    });
    expect(file.hunks).toHaveLength(2);

    // Stage only the first hunk.
    const hunk = file.hunks[0]!;
    const patch = [
      ...file.headerLines,
      hunk.header,
      ...hunk.lines.map((l) =>
        l.type === 'note'
          ? l.content
          : `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.content}`,
      ),
    ].join('\n');
    await post(id, '/apply-patch', { patch, cached: true, reverse: false }).expect(200);
    const staged = gitDiffSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/diff?source=staged`).expect(200)).body,
    );
    expect(staged.files[0]!.hunks).toHaveLength(1);
    expect(staged.files[0]!.hunks[0]!.lines.some((l) => l.content === 'TOP CHANGE')).toBe(true);

    await post(id, '/commit', { message: 'Top change only' }).expect(200);
    expect(await subjects(id)).toEqual(['Top change only', 'base']);
    const s = await status(id);
    expect(s.entries).toEqual([
      expect.objectContaining({ path: 'f.txt', index: '.', worktree: 'M' }),
    ]);

    // Amend with a new message.
    await post(id, '/commit', { message: 'Top change, amended', amend: true }).expect(200);
    expect(await subjects(id)).toEqual(['Top change, amended', 'base']);
    await post(id, '/commit', { message: '  ' }).expect(400);
  });

  it('diffs an untracked file as all-new', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'brand new.txt', 'a\nb\n');
    const diff = gitDiffSchema.parse(
      (
        await request(ctx.app)
          .get(
            `/api/git/repos/${id}/diff?source=unstaged&path=${encodeURIComponent('brand new.txt')}`,
          )
          .expect(200)
      ).body,
    );
    expect(diff.files[0]).toMatchObject({
      status: 'added',
      additions: 2,
      newPath: 'brand new.txt',
    });
  });

  it('reads commit details with changed files', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'README.md', 'line 1\n');
    write(dir, 'b.txt', 'b\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'Second', '-m', 'With a body');
    const head = git(dir, 'rev-parse', 'HEAD').trim();
    const detail = gitCommitDetailSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/commits/${head}`).expect(200)).body,
    );
    expect(detail.commit).toMatchObject({
      subject: 'Second',
      body: 'With a body',
      authorName: 'Tony Stark',
    });
    expect(detail.commit.refs).toEqual(
      expect.arrayContaining([
        { name: 'HEAD', kind: 'head' },
        { name: 'main', kind: 'branch' },
      ]),
    );
    expect(detail.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'README.md', status: 'M', deletions: 2 }),
        expect.objectContaining({ path: 'b.txt', status: 'A', additions: 1 }),
      ]),
    );
  });

  it('keeps paths inside the working tree', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    await request(ctx.app).get(`/api/git/repos/${id}/file?path=../../etc/passwd`).expect(400);
    await request(ctx.app)
      .put(`/api/git/repos/${id}/file`)
      .send({ path: '.git/config', content: 'x' })
      .expect(400);
    const { body } = await request(ctx.app)
      .get(`/api/git/repos/${id}/file?path=README.md`)
      .expect(200);
    expect(body.content).toContain('line 2');
  });
});

describe('raw file bytes', () => {
  it('serves a file with its content type, and refuses paths outside the tree', async () => {
    const dir = track(seededRepo());
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    fs.writeFileSync(path.join(dir, 'logo.png'), png);
    fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 255]));
    const id = await addRepo(dir);

    const res = await request(ctx.app)
      .get(`/api/git/repos/${id}/raw?path=logo.png`)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(Buffer.compare(res.body as Buffer, png)).toBe(0);

    const bin = await request(ctx.app).get(`/api/git/repos/${id}/raw?path=blob.bin`).expect(200);
    expect(bin.headers['content-type']).toBe('application/octet-stream');
    await request(ctx.app).get(`/api/git/repos/${id}/raw?path=../../etc/passwd`).expect(400);
    await request(ctx.app).get(`/api/git/repos/${id}/raw?path=missing.png`).expect(404);
  });
});

describe('branches, merge and conflicts', () => {
  it('creates, switches, renames and deletes branches', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    await post(id, '/branches', { name: 'feature/arc', checkout: true }).expect(200);
    expect((await status(id)).branch).toBe('feature/arc');
    await post(id, '/checkout', { ref: 'main' }).expect(200);
    await post(id, '/branches/rename', { from: 'feature/arc', to: 'feature/reactor' }).expect(200);
    let refs = gitRefsSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/refs`).expect(200)).body,
    );
    expect(refs.branches.map((b) => b.name)).toEqual(['feature/reactor', 'main']);
    expect(refs.branches.find((b) => b.name === 'main')?.head).toBe(true);
    await post(id, '/branches/delete', { name: 'feature/reactor' }).expect(200);
    refs = gitRefsSchema.parse(
      (await request(ctx.app).get(`/api/git/repos/${id}/refs`).expect(200)).body,
    );
    expect(refs.branches.map((b) => b.name)).toEqual(['main']);
    // Bad names never reach git.
    await post(id, '/branches', { name: '-f' }).expect(422);
    await post(id, '/branches', { name: 'a..b' }).expect(422);
  });

  it('stops a conflicting merge, resolves it and continues', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    git(dir, 'switch', '-q', '-c', 'side');
    write(dir, 'README.md', 'line 1\nside\nline 3\n');
    git(dir, 'commit', '-qam', 'Side change');
    git(dir, 'switch', '-q', 'main');
    write(dir, 'README.md', 'line 1\nmain\nline 3\n');
    git(dir, 'commit', '-qam', 'Main change');

    const merged = gitActionResultSchema.parse(
      (await post(id, '/merge', { ref: 'side' }).expect(200)).body,
    );
    expect(merged.stopped).toBe(true);
    expect(merged.status.operation).toBe('merge');
    expect(merged.status.entries).toEqual([
      expect.objectContaining({ path: 'README.md', kind: 'conflict', conflict: 'UU' }),
    ]);

    const versions = (
      await request(ctx.app).get(`/api/git/repos/${id}/conflict?path=README.md`).expect(200)
    ).body;
    expect(versions).toMatchObject({
      ours: 'line 1\nmain\nline 3\n',
      theirs: 'line 1\nside\nline 3\n',
    });
    expect(versions.working).toContain('<<<<<<<');

    await post(id, '/operation', { action: 'continue' }).expect(400);
    await post(id, '/resolve', {
      path: 'README.md',
      strategy: 'content',
      content: 'line 1\nboth\nline 3\n',
    }).expect(200);
    const done = gitActionResultSchema.parse(
      (await post(id, '/operation', { action: 'continue' }).expect(200)).body,
    );
    expect(done.stopped).toBe(false);
    expect(done.status.operation).toBeNull();
    expect((await subjects(id))[0]).toBe("Merge branch 'side'");
  });

  it('aborts a merge', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    git(dir, 'switch', '-q', '-c', 'side');
    write(dir, 'README.md', 'x\n');
    git(dir, 'commit', '-qam', 'Side');
    git(dir, 'switch', '-q', 'main');
    write(dir, 'README.md', 'y\n');
    git(dir, 'commit', '-qam', 'Main');
    await post(id, '/merge', { ref: 'side' }).expect(200);
    const r = gitActionResultSchema.parse(
      (await post(id, '/operation', { action: 'abort' }).expect(200)).body,
    );
    expect(r.status.operation).toBeNull();
    expect(r.status.entries).toEqual([]);
  });

  it('cherry-picks commits onto the current branch', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    git(dir, 'switch', '-q', '-c', 'side');
    write(dir, 'a.txt', 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'Add a');
    write(dir, 'b.txt', 'b\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'Add b');
    const b = git(dir, 'rev-parse', 'HEAD').trim();
    git(dir, 'switch', '-q', 'main');
    const r = gitActionResultSchema.parse(
      (await post(id, '/cherry-pick', { commits: [b] }).expect(200)).body,
    );
    expect(r.stopped).toBe(false);
    expect(await subjects(id)).toEqual(['Add b', 'Initial commit']);
  });

  it('reverts and resets', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'a.txt', 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'Add a');
    await post(id, '/revert', { commits: ['HEAD'] }).expect(200);
    expect((await subjects(id))[0]).toBe('Revert "Add a"');
    await post(id, '/reset', { ref: 'HEAD~2', mode: 'hard' }).expect(200);
    expect(await subjects(id)).toEqual(['Initial commit']);
  });
});

describe('interactive rebase', () => {
  function linearRepo() {
    const dir = track(seededRepo());
    for (const name of ['one', 'two', 'three', 'four']) {
      write(dir, `${name}.txt`, `${name}\n`);
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', `Add ${name}`);
    }
    const shas = git(dir, 'rev-list', '--reverse', 'HEAD~4..HEAD').trim().split('\n');
    return { dir, shas };
  }

  it('reorders, rewords, squashes and drops in one go without an editor', async () => {
    const { dir, shas } = linearRepo();
    const id = await addRepo(dir);
    const [one, two, three, four] = shas as [string, string, string, string];
    const r = gitActionResultSchema.parse(
      (
        await post(id, '/rebase/interactive', {
          base: 'HEAD~4',
          steps: [
            { action: 'pick', hash: three },
            { action: 'reword', hash: one, message: 'One, reworded' },
            { action: 'squash', hash: two, message: 'One and two together' },
            { action: 'drop', hash: four },
          ],
        }).expect(200)
      ).body,
    );
    expect(r.stopped).toBe(false);
    expect(r.status.operation).toBeNull();
    expect(await subjects(id)).toEqual(['One and two together', 'Add three', 'Initial commit']);
    expect(fs.existsSync(path.join(dir, 'four.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.git', 'stark-rebase'))).toBe(false);
  });

  it('works in a folder whose path has spaces, quotes and shell characters', async () => {
    // The todo file and messages are handed to git through shell strings.
    const parent = track(scratchDir());
    const dir = path.join(parent, `Tony's Lab $(touch pwned) "Mark 42"`);
    fs.mkdirSync(dir);
    git(dir, 'init', '-q');
    for (const name of ['base', 'one', 'two']) {
      write(dir, `${name}.txt`, `${name}\n`);
      git(dir, 'add', '.');
      git(dir, 'commit', '-qm', `Add ${name}`);
    }
    const [one, two] = git(dir, 'rev-list', '--reverse', 'HEAD~2..HEAD').trim().split('\n') as [
      string,
      string,
    ];
    const id = await addRepo(dir);
    const r = gitActionResultSchema.parse(
      (
        await post(id, '/rebase/interactive', {
          base: 'HEAD~2',
          steps: [
            { action: 'reword', hash: one, message: "It's reworded" },
            { action: 'squash', hash: two, message: 'Squashed: "one" & two' },
          ],
        }).expect(200)
      ).body,
    );
    expect(r.stopped).toBe(false);
    expect(await subjects(id)).toEqual(['Squashed: "one" & two', 'Add base']);

    // A conflict continued with a custom message goes through GIT_EDITOR.
    git(dir, 'switch', '-q', '-c', 'side');
    write(dir, 'base.txt', 'side\n');
    git(dir, 'commit', '-qam', 'Side');
    git(dir, 'switch', '-q', 'main');
    write(dir, 'base.txt', 'main\n');
    git(dir, 'commit', '-qam', 'Main');
    expect((await post(id, '/merge', { ref: 'side' }).expect(200)).body.stopped).toBe(true);
    await post(id, '/resolve', { path: 'base.txt', strategy: 'ours' }).expect(200);
    await post(id, '/operation', { action: 'continue', message: "Merge side, Tony's way" }).expect(
      200,
    );
    expect((await subjects(id))[0]).toBe("Merge side, Tony's way");
    expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
    expect(fs.existsSync(path.join(parent, 'pwned'))).toBe(false);
  });

  it('stops at an edit step and continues', async () => {
    const { dir, shas } = linearRepo();
    const id = await addRepo(dir);
    const r = gitActionResultSchema.parse(
      (
        await post(id, '/rebase/interactive', {
          base: 'HEAD~4',
          steps: shas.map((hash, i) => ({ action: i === 1 ? 'edit' : 'pick', hash })),
        }).expect(200)
      ).body,
    );
    expect(r.stopped).toBe(true);
    expect(r.status.operation).toBe('rebase');
    expect(r.status.rebase).toMatchObject({
      step: 2,
      total: 4,
      headName: 'main',
      stoppedSubject: 'Add two',
    });
    const done = gitActionResultSchema.parse(
      (await post(id, '/operation', { action: 'continue' }).expect(200)).body,
    );
    expect(done.status.operation).toBeNull();
    expect((await subjects(id)).length).toBe(5);
  });

  it('requires every commit once and refuses a dirty tree', async () => {
    const { dir, shas } = linearRepo();
    const id = await addRepo(dir);
    await post(id, '/rebase/interactive', {
      base: 'HEAD~4',
      steps: shas.slice(0, 3).map((hash) => ({ action: 'pick', hash })),
    }).expect(400);
    await post(id, '/rebase/interactive', {
      base: 'HEAD~4',
      steps: shas.map((hash, i) => ({ action: i === 0 ? 'fixup' : 'pick', hash })),
    }).expect(400);
    write(dir, 'README.md', 'dirty\n');
    const { body } = await post(id, '/rebase/interactive', {
      base: 'HEAD~4',
      steps: shas.map((hash) => ({ action: 'pick', hash })),
    }).expect(400);
    expect(body.error.message).toMatch(/uncommitted changes/);
  });
});

describe('stash and worktrees', () => {
  it('stashes and brings changes back', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    write(dir, 'README.md', 'work in progress\n');
    write(dir, 'u.txt', 'untracked\n');
    await post(id, '/stashes', { message: 'WIP', includeUntracked: true }).expect(200);
    expect((await status(id)).entries).toEqual([]);
    const list = (await request(ctx.app).get(`/api/git/repos/${id}/stashes`).expect(200)).body;
    expect(list).toEqual([expect.objectContaining({ index: 0, ref: 'stash@{0}', branch: 'main' })]);
    expect(list[0].message).toContain('WIP');
    const r = gitActionResultSchema.parse(
      (await post(id, '/stashes/apply', { index: 0, pop: true }).expect(200)).body,
    );
    expect(r.status.entries.map((e) => e.path).sort()).toEqual(['README.md', 'u.txt']);
    expect(r.status.stashCount).toBe(0);
    await post(id, '/stashes', {}).expect(200);
    await post(id, '/stashes/drop', { index: 0 }).expect(200);
    await post(id, '/stashes', {}).expect(400);
  });

  it('adds a worktree, works in it, and removes it', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    const wt = path.join(track(scratchDir('stark-wt-')), 'feature');
    const list = (
      await post(id, '/worktrees', { path: wt, branch: 'feature', newBranch: true }).expect(200)
    ).body;
    expect(list).toEqual([
      expect.objectContaining({ path: dir, main: true, branch: 'main' }),
      expect.objectContaining({ path: wt, main: false, branch: 'feature' }),
    ]);
    write(wt, 'wt.txt', 'in worktree\n');
    const s = await status(id, wt);
    expect(s).toMatchObject({ branch: 'feature', isLinkedWorktree: true });
    expect(s.entries.map((e) => e.path)).toEqual(['wt.txt']);
    // Switching the main tree to a branch checked out elsewhere is refused by git.
    const { body } = await post(id, '/checkout', { ref: 'feature' }).expect(400);
    expect(body.error.message).toMatch(/already (checked out|used by worktree)/);
    // A path that is not one of its worktrees is refused.
    await request(ctx.app).get(`/api/git/repos/${id}/status?worktree=/tmp`).expect(404);
    await post(id, '/worktrees/remove', { path: wt }).expect(400);
    await post(id, '/worktrees/remove', { path: wt, force: true }).expect(200);
    expect(fs.existsSync(wt)).toBe(false);
  });
});

describe('remotes and network jobs', () => {
  it('clones, pushes, fetches and pulls through jobs', async () => {
    const origin = track(scratchDir('stark-origin-'));
    git(origin, 'init', '-q', '--bare');
    const seed = track(seededRepo());
    git(seed, 'remote', 'add', 'origin', origin);
    git(seed, 'push', '-q', 'origin', 'main');

    // Clone through the API.
    const target = path.join(track(scratchDir('stark-clone-')), 'copy');
    const started = gitJobSchema.parse(
      (
        await request(ctx.app)
          .post('/api/git/repos/clone')
          .send({ url: origin, path: target })
          .expect(202)
      ).body,
    );
    const job = await ctx.services.gitService.jobs.settle(started.id);
    expect(job).toMatchObject({ status: 'succeeded', kind: 'clone' });
    expect(job.repo?.path).toBe(fs.realpathSync(target));
    const id = job.repo!.id;
    const polled = (await request(ctx.app).get(`/api/git/jobs/${started.id}`).expect(200)).body;
    expect(polled.status).toBe('succeeded');

    // Commit and push from the clone.
    write(target, 'pushed.txt', 'p\n');
    await post(id, '/stage', { all: true }).expect(200);
    await post(id, '/commit', { message: 'Pushed from STARK' }).expect(200);
    expect((await status(id)).ahead).toBe(1);
    const push = gitJobSchema.parse((await post(id, '/push', {}).expect(202)).body);
    expect((await ctx.services.gitService.jobs.settle(push.id)).status).toBe('succeeded');
    expect(git(origin, 'log', '-1', '--format=%s', 'main').trim()).toBe('Pushed from STARK');

    // Someone else pushes; fetch shows we are behind, pull brings it in.
    git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
    write(seed, 'other.txt', 'o\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '-qm', 'From elsewhere');
    git(seed, 'push', '-q', 'origin', 'main');
    const fetch = gitJobSchema.parse((await post(id, '/fetch', {}).expect(202)).body);
    expect((await ctx.services.gitService.jobs.settle(fetch.id)).status).toBe('succeeded');
    expect((await status(id)).behind).toBe(1);
    const pull = gitJobSchema.parse(
      (await post(id, '/pull', { mode: 'ff-only' }).expect(202)).body,
    );
    expect((await ctx.services.gitService.jobs.settle(pull.id)).status).toBe('succeeded');
    expect((await subjects(id))[0]).toBe('From elsewhere');

    // Remotes are listed; a new branch is pushed with an upstream.
    const remotes = (await request(ctx.app).get(`/api/git/repos/${id}/remotes`).expect(200)).body;
    expect(remotes).toEqual([{ name: 'origin', fetchUrl: origin, pushUrl: origin }]);
    await post(id, '/branches', { name: 'topic', checkout: true }).expect(200);
    const push2 = gitJobSchema.parse(
      (await post(id, '/push', { setUpstream: true }).expect(202)).body,
    );
    expect((await ctx.services.gitService.jobs.settle(push2.id)).status).toBe('succeeded');
    expect((await status(id)).upstream).toBe('origin/topic');
  });

  it('reports a failed network job with git’s message', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    git(dir, 'remote', 'add', 'origin', path.join(dir, 'does-not-exist'));
    const job = gitJobSchema.parse(
      (await post(id, '/fetch', { remote: 'origin' }).expect(202)).body,
    );
    const done = await ctx.services.gitService.jobs.settle(job.id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/does not appear to be a git repository|does-not-exist/);
  });
});

describe('empty repositories', () => {
  it('handles a repository without commits', async () => {
    const dir = track(scratchDir());
    git(dir, 'init', '-q');
    const id = await addRepo(dir);
    write(dir, 'first.txt', '1\n');
    let s = await status(id);
    expect(s).toMatchObject({ head: null, branch: 'main' });
    expect(await subjects(id)).toEqual([]);
    await post(id, '/stage', { all: true }).expect(200);
    s = gitActionResultSchema.parse(
      (await post(id, '/unstage', { all: true }).expect(200)).body,
    ).status;
    expect(s.entries).toEqual([expect.objectContaining({ kind: 'untracked' })]);
    await post(id, '/stage', { paths: ['first.txt'] }).expect(200);
    await post(id, '/commit', { message: 'First' }).expect(200);
    expect(await subjects(id)).toEqual(['First']);
  });
});

describe('files and search (F.R.I.D.A.Y.)', () => {
  const get = (id: string, sub: string) => request(ctx.app).get(`/api/git/repos/${id}${sub}`);

  it('lists tracked and untracked files, without ignored or deleted ones', async () => {
    const dir = track(seededRepo());
    write(dir, 'src/app.ts', 'export {};\n');
    write(dir, '.gitignore', 'dist/\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'More files');
    write(dir, 'notes/new file.md', '# hi\n');
    write(dir, 'dist/bundle.js', 'x\n');
    fs.rmSync(path.join(dir, 'README.md'));
    const id = await addRepo(dir);
    const list = gitFileListSchema.parse((await get(id, '/files').expect(200)).body);
    expect(list).toEqual({
      files: ['.gitignore', 'notes/new file.md', 'src/app.ts'],
      truncated: false,
    });
  });

  it('returns the lines around each match when asked for context', async () => {
    const dir = track(seededRepo());
    write(dir, 'a.txt', 'one\ntwo\nTARGET\nfour\nTARGET\nsix\nseven\n');
    const id = await addRepo(dir);
    const r = gitSearchResultSchema.parse(
      (await get(id, '/search?q=TARGET&context=1').expect(200)).body,
    );
    expect(r.matches.map((m) => [m.line, m.before, m.text, m.after])).toEqual([
      [3, ['two'], 'TARGET', ['four']],
      [5, ['four'], 'TARGET', ['six']],
    ]);
    const plain = gitSearchResultSchema.parse((await get(id, '/search?q=TARGET').expect(200)).body);
    expect(plain.matches[0]).toMatchObject({ before: [], after: [] });
  });

  it('searches literally by default, with case, word, regex and include options', async () => {
    const dir = track(seededRepo());
    write(dir, 'src/a.ts', 'const Thor = 1;\n// thunder and thor\n');
    write(dir, 'src/b.md', 'Thor (god)\nthorough\n');
    write(dir, 'café.txt', 'déjà vu thor\n');
    const id = await addRepo(dir);
    const search = async (params: Record<string, string>) =>
      gitSearchResultSchema.parse(
        (await get(id, `/search?${new URLSearchParams(params)}`).expect(200)).body,
      );

    const all = await search({ q: 'thor' });
    expect(all.matches.map((m) => `${m.path}:${m.line}:${m.column}`)).toEqual([
      'café.txt:1:9',
      'src/a.ts:1:7',
      'src/a.ts:2:16',
      'src/b.md:1:1',
      'src/b.md:2:1',
    ]);
    expect(all.fileCount).toBe(3);
    expect((await search({ q: 'Thor', case: '1' })).matches).toHaveLength(2);
    expect((await search({ q: 'thor', word: '1' })).matches).toHaveLength(4);
    expect((await search({ q: 'Thor (', case: '1' })).matches.map((m) => m.path)).toEqual([
      'src/b.md',
    ]);
    expect(
      (await search({ q: 'th(or|und)er', regex: '1' })).matches.map((m) => `${m.line}:${m.column}`),
    ).toEqual(['2:4']);
    expect((await search({ q: 'thor', include: '*.md' })).matches.map((m) => m.path)).toEqual([
      'src/b.md',
      'src/b.md',
    ]);
    // A pattern that looks like an option is still a pattern.
    expect((await search({ q: '--version' })).matches).toEqual([]);
    expect((await search({ q: 'nothing here' })).matches).toEqual([]);
    await get(id, `/search?${new URLSearchParams({ q: 'a(', regex: '1' })}`).expect(400);
  });

  it('saves with a hash check, so outside changes are never overwritten', async () => {
    const dir = track(seededRepo());
    const id = await addRepo(dir);
    const file = gitFileContentSchema.parse(
      (await get(id, '/file?path=README.md').expect(200)).body,
    );
    expect(file.hash).toMatch(/^[0-9a-f]{40}$/);
    const put = (body: object) => request(ctx.app).put(`/api/git/repos/${id}/file`).send(body);

    const saved = gitFileSaveResultSchema.parse(
      (await put({ path: 'README.md', content: 'edited\r\n', expectedHash: file.hash }).expect(200))
        .body,
    );
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('edited\r\n');
    expect(saved.status.entries).toEqual([expect.objectContaining({ path: 'README.md' })]);

    // Someone else changes the file; the old hash no longer matches.
    write(dir, 'README.md', 'changed elsewhere\n');
    const stale = await put({
      path: 'README.md',
      content: 'mine',
      expectedHash: saved.hash,
    }).expect(409);
    expect(stale.body.error.message).toMatch(/changed on disk/);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('changed elsewhere\n');

    // expectedHash null creates only new files.
    await put({ path: 'docs/new.md', content: 'new\n', expectedHash: null }).expect(200);
    await put({ path: 'docs/new.md', content: 'again\n', expectedHash: null }).expect(409);
  });

  it('marks invalid UTF-8 and refuses links that leave the working tree', async () => {
    const dir = track(seededRepo());
    const outside = track(scratchDir());
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'link.txt'));
    fs.writeFileSync(path.join(dir, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    const id = await addRepo(dir);
    const latin = gitFileContentSchema.parse(
      (await get(id, '/file?path=latin1.txt').expect(200)).body,
    );
    expect(latin.utf8).toBe(false);
    await get(id, '/file?path=link.txt').expect(400);
    await request(ctx.app)
      .put(`/api/git/repos/${id}/file`)
      .send({ path: 'link.txt', content: 'pwned' })
      .expect(400);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret\n');
  });

  it('renames and deletes files inside the tree only', async () => {
    const dir = track(seededRepo());
    write(dir, 'a.txt', 'a\n');
    const id = await addRepo(dir);
    await post(id, '/files/rename', { from: 'a.txt', to: 'sub/b.txt' }).expect(200);
    expect(fs.existsSync(path.join(dir, 'sub/b.txt'))).toBe(true);
    await post(id, '/files/rename', { from: 'sub/b.txt', to: 'README.md' }).expect(409);
    await post(id, '/files/rename', { from: 'sub/b.txt', to: '../escape.txt' }).expect(400);
    await post(id, '/files/delete', { path: 'sub' }).expect(400);
    await post(id, '/files/delete', { path: 'sub/b.txt' }).expect(200);
    expect(fs.existsSync(path.join(dir, 'sub/b.txt'))).toBe(false);
    await post(id, '/files/delete', { path: '.git/config' }).expect(400);
  });
});
