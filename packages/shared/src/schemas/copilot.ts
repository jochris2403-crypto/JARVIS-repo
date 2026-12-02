import { z } from 'zod';

/** GitHub Copilot, run by the server through GitHub's Copilot language server. */
export const COPILOT_SERVER_VERSION = '1.573.0';

export const copilotStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  installed: z.boolean(),
  installing: z.boolean(),
  installError: z.string().nullable(),
  version: z.string().nullable(),
  running: z.boolean(),
  /** Copilot's own status: OK, MaybeOK, NotSignedIn, NotAuthorized; unknown until checked. */
  auth: z.enum(['unknown', 'OK', 'MaybeOK', 'NotSignedIn', 'NotAuthorized']),
  user: z.string().nullable(),
  /** A device-code sign-in waiting for the user. */
  signIn: z.object({ userCode: z.string(), verificationUri: z.string() }).nullable(),
  /** The latest message from Copilot (quota, errors). */
  message: z.string().nullable(),
});
export type CopilotStatus = z.infer<typeof copilotStatusSchema>;

const position = z.object({ line: z.number().int().min(0), character: z.number().int().min(0) });

export const copilotCompletionInputSchema = z.object({
  repoId: z.uuid(),
  worktree: z.string().optional(),
  path: z.string().min(1).max(4096),
  text: z.string().max(5_000_000),
  /** Increases with every edit of the buffer. */
  version: z.number().int().min(0),
  position,
  tabSize: z.number().int().min(1).max(16).default(4),
  insertSpaces: z.boolean().default(true),
  /** True when the user asked for a suggestion (Alt+\); false while typing. */
  invoked: z.boolean().default(false),
});
export type CopilotCompletionInput = z.input<typeof copilotCompletionInputSchema>;

export const copilotCompletionSchema = z.object({
  items: z.array(
    z.object({
      insertText: z.string(),
      range: z.object({ start: position, end: position }),
      /** Identifies the suggestion when it is shown or accepted. */
      uuid: z.string().nullable(),
    }),
  ),
});
export type CopilotCompletion = z.infer<typeof copilotCompletionSchema>;

export const copilotEventInputSchema = z.object({
  uuid: z.string().min(1).max(200),
  event: z.enum(['shown', 'accepted']),
});
