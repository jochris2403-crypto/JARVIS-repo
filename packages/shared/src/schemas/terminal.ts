import { z } from 'zod';

/* F.R.I.D.A.Y.'s integrated terminal: shells run on the server machine, in a repository. */

export const terminalSessionSchema = z.object({
  id: z.string(),
  repoId: z.string(),
  /** Working directory the shell started in (the repository or one of its worktrees). */
  cwd: z.string(),
  /** Shell executable, e.g. `/bin/zsh`. */
  shell: z.string(),
  /** Foreground process name: the shell itself when idle, `npm`, `git`… while busy. */
  process: z.string(),
  busy: z.boolean(),
  createdAt: z.string(),
  /** Set once the shell has exited. */
  exitCode: z.number().nullable(),
  /** A task's name: the session runs that command instead of a shell. */
  title: z.string().optional(),
});
export type TerminalSession = z.infer<typeof terminalSessionSchema>;

export const terminalInfoSchema = z.object({
  available: z.boolean(),
  /** Why the terminal is off (not installed, disabled, or the server is exposed). */
  reason: z.string().optional(),
  shell: z.string().optional(),
  maxSessions: z.number(),
  sessions: z.array(terminalSessionSchema),
});
export type TerminalInfo = z.infer<typeof terminalInfoSchema>;

export const terminalCreateInputSchema = z.strictObject({
  repoId: z.uuid(),
  worktree: z.string().min(1).max(4096).optional(),
  cols: z.number().int().min(2).max(1000).default(80),
  rows: z.number().int().min(2).max(500).default(24),
});
export type TerminalCreateInput = z.input<typeof terminalCreateInputSchema>;

/** Browser → server frames on the terminal socket. */
export const terminalClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('in'), d: z.string().max(1_000_000) }),
  z.object({
    t: z.literal('resize'),
    cols: z.number().int().min(2).max(1000),
    rows: z.number().int().min(2).max(500),
  }),
]);
export type TerminalClientMessage = z.infer<typeof terminalClientMessageSchema>;

/** Server → browser frames on the terminal socket. */
export type TerminalServerMessage =
  /** Output kept from before this socket attached (after a reload), and the size it was written at. */
  | { t: 'replay'; d: string; cols: number; rows: number }
  | { t: 'out'; d: string }
  /** The foreground process changed. */
  | { t: 'state'; process: string; busy: boolean }
  /** A command returned to the prompt after `ms` milliseconds. */
  | { t: 'done'; process: string; ms: number }
  | { t: 'exit'; code: number };
