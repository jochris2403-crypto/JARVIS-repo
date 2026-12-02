import { z } from 'zod';
import type { GitDiffFile } from './git.js';

/**
 * F.R.I.D.A.Y.'s Claude chat: a coding agent (Anthropic's Claude Agent SDK) that the
 * server runs in a repository. Each person connects their own Anthropic API key.
 */
export const CHAT_AGENT_VERSION = '0.3.328';

export const CHAT_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
] as const;
export const DEFAULT_CHAT_MODEL = CHAT_MODELS[0].id;
export const chatModelSchema = z.enum(CHAT_MODELS.map((m) => m.id) as [string, ...string[]]);

export const chatStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  installed: z.boolean(),
  installing: z.boolean(),
  installError: z.string().nullable(),
  version: z.string().nullable(),
  /** The connected Anthropic account (an API key). The key itself never leaves the server. */
  account: z.object({
    connected: z.boolean(),
    /** `saved`: connected here; `env`: ANTHROPIC_API_KEY on the server. */
    source: z.enum(['saved', 'env']).nullable(),
    /** The key's last characters, to recognise it. */
    hint: z.string().nullable(),
  }),
});
export type ChatStatus = z.infer<typeof chatStatusSchema>;

export const chatConnectInputSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(20, 'That does not look like an API key')
    .max(400)
    .regex(/^sk-ant-[A-Za-z0-9_-]+$/, 'Anthropic API keys start with sk-ant-'),
});

const targetSchema = z.object({ repoId: z.uuid(), worktree: z.string().nullable() });
export type ChatTarget = z.infer<typeof targetSchema>;

export const chatClientMessageSchema = z.discriminatedUnion('t', [
  /** Start receiving a conversation (and its history so far). */
  z.object({ t: z.literal('attach'), conversation: z.uuid() }),
  z.object({
    t: z.literal('send'),
    conversation: z.uuid(),
    target: targetSchema,
    model: chatModelSchema,
    text: z.string().trim().min(1).max(200_000),
  }),
  z.object({
    t: z.literal('permission'),
    conversation: z.uuid(),
    id: z.string().max(100),
    allow: z.boolean(),
    /** Don't ask again for this kind of call in this conversation. */
    always: z.boolean().default(false),
  }),
  z.object({ t: z.literal('stop'), conversation: z.uuid() }),
  /** Ends the conversation and forgets it. */
  z.object({ t: z.literal('close'), conversation: z.uuid() }),
]);
export type ChatClientMessage = z.input<typeof chatClientMessageSchema>;

/** One thing that happened in a conversation, in order. */
export type ChatEvent =
  | { kind: 'user'; text: string }
  /** Claude's reply text, streamed: `delta` appends to block `id`. */
  | { kind: 'text'; id: string; delta: string }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'toolResult'; id: string; ok: boolean; output: string }
  | {
      kind: 'permission';
      id: string;
      tool: string;
      title: string;
      input: Record<string, unknown>;
      /** For edits: what the file would become. */
      diff?: GitDiffFile;
      canAlways: boolean;
    }
  | { kind: 'permissionDone'; id: string; allowed: boolean }
  /** The turn finished. */
  | { kind: 'done'; costUsd: number | null; error: string | null }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; model: string; cwd: string };

export type ChatServerMessage =
  | { t: 'event'; conversation: string; event: ChatEvent }
  /** The whole history so far, sent on attach. */
  | { t: 'history'; conversation: string; events: ChatEvent[]; busy: boolean }
  | { t: 'busy'; conversation: string; busy: boolean };
