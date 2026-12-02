import { z } from 'zod';
import type { GitDiffFile } from './git.js';

/**
 * F.R.I.D.A.Y.'s link to Claude Code: the browser reports what is open and selected,
 * and carries out what Claude asks for (open a file, review a diff, save).
 */
const positionSchema = z.object({
  line: z.number().int().min(0),
  character: z.number().int().min(0),
});

const targetSchema = z.object({ repoId: z.uuid(), worktree: z.string().nullable() });
export type IdeTarget = z.infer<typeof targetSchema>;

export const ideEditorSchema = z.object({
  /** Relative to the target's root. */
  path: z.string().min(1).max(4096),
  active: z.boolean(),
  dirty: z.boolean(),
  preview: z.boolean(),
  languageId: z.string().max(64),
  lineCount: z.number().int().min(0),
});
export type IdeEditor = z.infer<typeof ideEditorSchema>;

export const ideSelectionSchema = z.object({
  path: z.string().min(1).max(4096),
  text: z.string().max(200_000),
  start: positionSchema,
  end: positionSchema,
});
export type IdeSelection = z.infer<typeof ideSelectionSchema>;

export const ideClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('state'),
    target: targetSchema.nullable(),
    editors: z.array(ideEditorSchema).max(500),
    selection: ideSelectionSchema.nullable(),
  }),
  z.object({
    t: z.literal('reply'),
    id: z.number().int(),
    ok: z.boolean(),
    message: z.string().max(2000).optional(),
  }),
  z.object({ t: z.literal('decide'), id: z.number().int(), accept: z.boolean() }),
  z.object({
    t: z.literal('mention'),
    path: z.string().min(1).max(4096),
    lineStart: z.number().int().min(0).optional(),
    lineEnd: z.number().int().min(0).optional(),
  }),
]);
export type IdeClientMessage = z.infer<typeof ideClientMessageSchema>;

/** What the browser is asked to do. Paths are relative to `target`'s root. */
export type IdeCommand =
  | {
      kind: 'open';
      target: IdeTarget;
      path: string;
      /** 1-based. */
      line?: number;
      endLine?: number;
      startText?: string;
      endText?: string;
      preview: boolean;
      focus: boolean;
    }
  | { kind: 'save'; target: IdeTarget; path: string };

export type IdeServerMessage =
  /** How many Claude Code sessions are connected. */
  | { t: 'clients'; count: number; port: number | null }
  | { t: 'call'; id: number; command: IdeCommand }
  /** Claude proposes an edit; answer with `decide`. */
  | {
      t: 'diff';
      id: number;
      title: string;
      target: IdeTarget;
      path: string;
      isNew: boolean;
      file: GitDiffFile;
      contents: string;
    }
  | { t: 'diffClosed'; id: number };

export const ideInfoSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  port: z.number().nullable(),
  clients: z.number(),
  /** How to start Claude Code in a terminal; null when it is not installed. */
  claudeCommand: z.string().nullable(),
});
export type IdeInfo = z.infer<typeof ideInfoSchema>;
