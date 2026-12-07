import { z } from 'zod';

/**
 * F.R.I.D.A.Y.'s chat: a coding agent CLI the user already has (Claude Code or GitHub
 * Copilot CLI), signed in with their own account, which the server runs in the folder.
 * No API key is asked for or kept.
 */
export const CHAT_AGENTS = [
  {
    id: 'claude',
    label: 'Claude Code',
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    loginCommand: 'claude auth login',
    docs: 'https://docs.claude.com/en/docs/claude-code/setup',
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    installCommand: 'npm install -g @github/copilot',
    loginCommand: 'copilot login',
    docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
  },
] as const;
export type ChatAgentId = (typeof CHAT_AGENTS)[number]['id'];
export const chatAgentIdSchema = z.enum(['claude', 'copilot']);
export const DEFAULT_CHAT_AGENT: ChatAgentId = 'claude';

/** Models offered per agent; `default` lets the CLI use its own setting. */
export const CHAT_MODELS: Record<ChatAgentId, readonly { id: string; label: string }[]> = {
  claude: [
    { id: 'default', label: 'Default model' },
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
  ],
  copilot: [{ id: 'default', label: 'Default model' }],
};
export const DEFAULT_CHAT_MODEL = 'default';
export const chatModelSchema = z.string().regex(/^[\w.:-]{1,80}$/, 'Not a model name');

export const chatAgentStatusSchema = z.object({
  id: chatAgentIdSchema,
  label: z.string(),
  /** Found on the server (on PATH or in a usual install folder). */
  installed: z.boolean(),
  /** The command it runs as, e.g. `claude` or a full path. */
  command: z.string().nullable(),
  version: z.string().nullable(),
  /** null when the CLI has no way to tell without running a prompt. */
  signedIn: z.boolean().nullable(),
  /** How it signed in, e.g. `claude.ai` or `console`; never the account itself. */
  authMethod: z.string().nullable(),
  installCommand: z.string(),
  loginCommand: z.string(),
  docs: z.string(),
});
export type ChatAgentStatus = z.infer<typeof chatAgentStatusSchema>;

export const chatStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  agents: z.array(chatAgentStatusSchema),
});
export type ChatStatus = z.infer<typeof chatStatusSchema>;

/** Paths are relative to the repository / folder; the server makes them absolute. */
const relPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !v.includes('\0'), 'Invalid path');

/** Something from the editor sent along with a message. */
export const chatAttachmentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: relPath,
    /** The editor's text, when it has unsaved changes (the agent reads the file otherwise). */
    content: z.string().max(500_000).optional(),
  }),
  z.object({
    kind: z.literal('selection'),
    path: relPath,
    fromLine: z.number().int().min(1),
    toLine: z.number().int().min(1),
    text: z.string().max(200_000),
    language: z.string().max(40).optional(),
  }),
]);
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;

const targetSchema = z.object({ repoId: z.uuid(), worktree: z.string().nullable() });
export type ChatTarget = z.infer<typeof targetSchema>;

export const chatChangeActionSchema = z.enum(['keep', 'undo']);
export type ChatChangeAction = z.infer<typeof chatChangeActionSchema>;

export const chatClientMessageSchema = z.discriminatedUnion('t', [
  /** Start receiving a conversation (and its history so far). */
  z.object({ t: z.literal('attach'), conversation: z.uuid() }),
  z.object({
    t: z.literal('send'),
    conversation: z.uuid(),
    target: targetSchema,
    agent: chatAgentIdSchema,
    model: chatModelSchema,
    text: z.string().trim().min(1).max(200_000),
    attachments: z.array(chatAttachmentSchema).max(30).default([]),
    /** Let the agent run commands without asking (it may always edit files). */
    allowCommands: z.boolean().default(false),
  }),
  z.object({ t: z.literal('stop'), conversation: z.uuid() }),
  /** Keeps or undoes one change (`hunk`), a whole file (`hunk` null) or everything (`path` null). */
  z.object({
    t: z.literal('change'),
    conversation: z.uuid(),
    action: chatChangeActionSchema,
    path: relPath.nullable(),
    hunk: z.string().max(100).nullable(),
  }),
  /** Ends the conversation and forgets it. */
  z.object({ t: z.literal('close'), conversation: z.uuid() }),
]);
export type ChatClientMessage = z.input<typeof chatClientMessageSchema>;

/** One change in a file: lines taken out and put in (no context lines). */
export interface ChatHunk {
  /** Stable while the change is there, even if lines above it move. */
  id: string;
  /** In the original file; 0 lines means an insertion after line `oldStart`. */
  oldStart: number;
  oldLines: number;
  /** In the file as it is now. */
  newStart: number;
  newLines: number;
  removed: string[];
  added: string[];
}

/** A file the agent changed that is still waiting to be kept or undone. */
export interface ChatChange {
  path: string;
  absPath: string;
  status: 'added' | 'modified' | 'deleted';
  /** Binary or too big to show line by line: kept or undone as a whole. */
  binary: boolean;
  hunks: ChatHunk[];
}

/** One thing that happened in a conversation, in order. */
export type ChatEvent =
  | { kind: 'user'; text: string; attachments?: string[] }
  /** The agent's reply text, streamed: `delta` appends to block `id`. */
  | { kind: 'text'; id: string; delta: string }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }
  | { kind: 'toolResult'; id: string; ok: boolean; output: string }
  /** Tools the agent was not allowed to use in this turn. */
  | { kind: 'denied'; tools: { name: string; detail: string }[] }
  /** The turn finished. */
  | { kind: 'done'; costUsd: number | null; error: string | null }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; agent: ChatAgentId; model: string; cwd: string };

export type ChatServerMessage =
  | { t: 'event'; conversation: string; event: ChatEvent }
  /** The whole history so far, sent on attach. */
  | { t: 'history'; conversation: string; events: ChatEvent[]; busy: boolean }
  | { t: 'busy'; conversation: string; busy: boolean }
  /** The agent's changes still to review, every file each time. */
  | { t: 'changes'; conversation: string; files: ChatChange[] };
