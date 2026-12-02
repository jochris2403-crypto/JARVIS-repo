import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Isolates git from the machine's configuration for tests: a throwaway global
 * config (default branch `main`, a fixed identity), no system config.
 */
export function isolateGit(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-gitcfg-'));
  const config = path.join(dir, 'gitconfig');
  fs.writeFileSync(
    config,
    '[init]\n\tdefaultBranch = main\n[user]\n\tname = Tony Stark\n\temail = tony@stark.test\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n',
  );
  const saved = {
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
  };
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
}

/** A scratch folder; real path, so it compares equal to what git reports. */
export function scratchDir(prefix = 'stark-repo-'): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: process.env });
}

export function write(dir: string, file: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
}

/** A repository with one commit on `main` containing `README.md`. */
export function seededRepo(): string {
  const dir = scratchDir();
  git(dir, 'init', '-q');
  write(dir, 'README.md', 'line 1\nline 2\nline 3\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Initial commit');
  return dir;
}
