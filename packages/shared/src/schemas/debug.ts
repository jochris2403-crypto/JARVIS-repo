import { z } from 'zod';
import type { DebugKind, ZohoBreakpoint, ZohoDebugSession } from './zoho.js';

/*
 * F.R.I.D.A.Y.'s debugger, for every language: breakpoints (kept by the server for all
 * sessions), and the JavaScript sessions it runs itself (Node.js, Chrome). Java sessions
 * come from Zoho Services' Java tooling and share the same breakpoints and views.
 */

/** A debug session of any kind: one entry of the Call Stack. */
export type DebugSessionInfo = ZohoDebugSession;
export type DebugBreakpoint = ZohoBreakpoint;

export interface DebugSnapshot {
  sessions: DebugSessionInfo[];
  /** Breakpoints by absolute file path. */
  breakpoints: Record<string, DebugBreakpoint[]>;
  /** The exception filters turned on, by kind of debugger. */
  exceptionFilters: Partial<Record<DebugKind, string[]>>;
}

export type DebugServerMessage =
  | { t: 'snapshot'; snapshot: DebugSnapshot }
  | { t: 'sessions'; sessions: DebugSessionInfo[] }
  | { t: 'breakpoints'; breakpoints: Record<string, DebugBreakpoint[]> }
  | { t: 'exceptionFilters'; exceptionFilters: Partial<Record<DebugKind, string[]>> }
  | { t: 'output'; session: string; category: string; text: string }
  | { t: 'reply'; req: string; body?: unknown; error?: string }
  | { t: 'notify'; level: 'info' | 'warning' | 'error' | 'success'; message: string };

const breakpointSchema = z.object({
  line: z.number().int().min(1),
  enabled: z.boolean(),
  condition: z.string().max(5000).optional(),
  hitCondition: z.string().max(200).optional(),
  logMessage: z.string().max(5000).optional(),
});

export const debugLaunchSchema = z.union([
  z.object({
    type: z.literal('node'),
    request: z.literal('launch'),
    name: z.string().max(200).optional(),
    /** The script (absolute path): .js, .mjs, .cjs, or .ts with erasable types. */
    program: z.string().min(1).max(4000),
    args: z.array(z.string().max(10_000)).max(200).optional(),
    cwd: z.string().max(4000).optional(),
    runtimeArgs: z.array(z.string().max(1000)).max(50).optional(),
    stopOnEntry: z.boolean().optional(),
    env: z.record(z.string(), z.string().max(10_000)).optional(),
  }),
  z.object({
    type: z.literal('node'),
    request: z.literal('attach'),
    name: z.string().max(200).optional(),
    port: z.number().int().min(1).max(65535),
    host: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal('chrome'),
    request: z.literal('launch'),
    name: z.string().max(200).optional(),
    url: z.string().url().max(4000),
    /** The folder the page's scripts come from: `<url path>` maps to `<webRoot>/<path>`. */
    webRoot: z.string().max(4000).optional(),
  }),
]);
export type DebugLaunch = z.infer<typeof debugLaunchSchema>;

export const debugClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('setBreakpoints'),
    path: z.string().min(1).max(4000),
    breakpoints: z.array(breakpointSchema).max(1000),
  }),
  z.object({
    t: z.literal('exceptionFilters'),
    kind: z.enum(['java', 'node', 'chrome']),
    filters: z.array(z.string().max(200)).max(20),
  }),
  z.object({
    t: z.literal('launch'),
    req: z.string().max(100),
    config: debugLaunchSchema,
  }),
  z.object({
    t: z.literal('request'),
    req: z.string().max(100),
    session: z.string().max(100),
    command: z.string().max(100),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({
    t: z.literal('action'),
    session: z.string().max(100),
    action: z.enum([
      'continue',
      'next',
      'stepIn',
      'stepOut',
      'pause',
      'stop',
      'restart',
      'hotCodeReplace',
    ]),
    threadId: z.number().int().optional(),
  }),
]);
export type DebugClientMessage = z.input<typeof debugClientMessageSchema>;
