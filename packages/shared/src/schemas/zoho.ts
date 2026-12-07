import { z } from 'zod';

/**
 * Zoho Services in F.R.I.D.A.Y.: the installed Zoho Services extension (the one VS Code
 * uses) runs in a host process on the server; F.R.I.D.A.Y. draws its views, dialogs and
 * menus. These are the shapes the browser and the server exchange.
 */

/** Where the extension was found. */
export interface ZohoExtensionInfo {
  /** Folder that holds the extension's `package.json` and `out/`. */
  path: string;
  version: string;
  displayName: string;
  /** `vscode`: VS Code's installed copy; `installed`: unpacked from a .vsix by F.R.I.D.A.Y.; `custom`: a folder you chose. */
  source: 'vscode' | 'installed' | 'custom';
}

export type ZohoHostState = 'stopped' | 'starting' | 'running' | 'crashed';

export interface ZohoStatus {
  /** False when this server may not run it (it runs commands, like the terminal). */
  available: boolean;
  reason?: string;
  enabled: boolean;
  extension: ZohoExtensionInfo | null;
  host: ZohoHostState;
  hostError?: string;
  /** Whether the extension finished activating. */
  activated: boolean;
  /** Java tooling (language server + debugger) found for compiling and debugging. */
  java: {
    available: boolean;
    reason?: string;
    home?: string;
    /** The Java language server: importing the projects, then ready (building on change). */
    server?: 'stopped' | 'starting' | 'importing' | 'ready' | 'error';
    message?: string;
    debugger?: boolean;
  };
}

export type DebugKind = 'java' | 'node' | 'chrome';

/** An exception filter a debugger offers ("Caught exceptions", "Uncaught exceptions"). */
export interface DebugExceptionFilter {
  filter: string;
  label: string;
  default?: boolean;
}

/** What a session's debugger can do; the views offer only these. */
export interface DebugCapabilities {
  restartFrame?: boolean;
  setVariable?: boolean;
  conditionalBreakpoints?: boolean;
  hitConditionalBreakpoints?: boolean;
  logPoints?: boolean;
  evaluateForHovers?: boolean;
  exceptionFilters?: DebugExceptionFilter[];
}

/** A debug (or run) session, like one entry of VS Code's call stack view. */
export interface ZohoDebugSession {
  id: string;
  name: string;
  /** Java (Zoho Services) by default. */
  kind?: DebugKind;
  capabilities?: DebugCapabilities;
  state: 'starting' | 'running' | 'stopped' | 'ended';
  /** The thread that stopped, and why (breakpoint, step, exception, pause). */
  threadId?: number;
  reason?: string;
  description?: string;
  noDebug: boolean;
}

/** A breakpoint in a file (1-based line), with what the debugger said about it. */
export interface ZohoBreakpoint {
  line: number;
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  verified?: boolean;
  message?: string;
}

/** The parts of the extension's `package.json` contributions F.R.I.D.A.Y. renders. */
export interface ZohoContributes {
  commands: { command: string; title: string; category?: string; icon?: string }[];
  views: { id: string; name: string }[];
  /** `view/title` and `view/item/context` menus, with their `when` clauses. */
  menus: {
    viewTitle: { command: string; when?: string; group?: string }[];
    viewItemContext: { command: string; when?: string; group?: string }[];
    /** Commands hidden from the palette (`commandPalette` with `when: false`). */
    hiddenInPalette: string[];
  };
  configuration: {
    key: string;
    type: string;
    default: unknown;
    description: string;
    enum?: string[];
  }[];
  /** The extension's activity-bar icon, as SVG markup. */
  iconSvg: string | null;
}

/** One entry of the Zoho Services menu tree. */
export interface ZohoMenuItem {
  id: string;
  label: string;
  tooltip?: string;
  icon?: string;
  /** Whether clicking runs a command. */
  runnable: boolean;
  children: ZohoMenuItem[];
}

/** A node of an extension tree view (the Deployment Viewer). */
export interface ZohoTreeNode {
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  contextValue?: string;
  hasChildren: boolean;
  /** Clicking the node runs its command. */
  runnable: boolean;
  /** File system path, when the node is a file or folder. */
  path?: string;
}

export interface ZohoTreeView {
  id: string;
  label: string;
  searchPlaceholder?: string;
}

export type ZohoFieldType =
  'textfield' | 'passwordfield' | 'list' | 'checkbox' | 'fileexplorer' | 'label';

export interface ZohoFormField {
  id: string;
  label: string;
  type: ZohoFieldType;
  value: string;
  options: { id: string; label: string }[];
  disabled: boolean;
  placeholder: string;
  description: string;
}

export interface ZohoFormAction {
  id: string;
  label: string;
  type: 'submit' | 'cancel' | 'secondary';
}

export interface ZohoForm {
  id: string;
  title: string;
  description: string;
  fields: ZohoFormField[];
  actions: ZohoFormAction[];
  errors: Record<string, string>;
  /** An action is running in the extension. */
  busy: string | null;
}

export interface ZohoAlert {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'warning' | 'error' | 'success';
  actions: ZohoFormAction[];
  /** Modal (a dialog) or a notification with buttons. */
  modal: boolean;
}

export interface ZohoQuickPick {
  id: string;
  placeholder: string;
  items: { label: string; description?: string; detail?: string }[];
  matchOnDescription: boolean;
}

export interface ZohoInputBox {
  id: string;
  prompt: string;
  placeholder: string;
  value: string;
  password: boolean;
}

export interface ZohoProgress {
  id: string;
  message: string;
  /** `notification`: a toast-like spinner; `status`: a status-bar entry. */
  kind: 'notification' | 'status';
}

export interface ZohoDiagnostic {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  message: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  source?: string;
  code?: string;
}

/** Everything the browser needs to draw Zoho Services, sent when it attaches. */
export interface ZohoSnapshot {
  status: ZohoStatus;
  contributes: ZohoContributes | null;
  menu: ZohoMenuItem[];
  trees: ZohoTreeView[];
  forms: ZohoForm[];
  alerts: ZohoAlert[];
  quickPicks: ZohoQuickPick[];
  inputBoxes: ZohoInputBox[];
  progress: ZohoProgress[];
  /** Output channels and their recent lines. */
  channels: Record<string, string[]>;
  /** Diagnostics by absolute file path. */
  diagnostics: Record<string, ZohoDiagnostic[]>;
  settings: Record<string, unknown>;
  debugSessions: ZohoDebugSession[];
  /** Breakpoints by absolute file path. */
  breakpoints: Record<string, ZohoBreakpoint[]>;
}

export type ZohoServerMessage =
  | { t: 'snapshot'; snapshot: ZohoSnapshot }
  | { t: 'status'; status: ZohoStatus }
  | { t: 'menu'; menu: ZohoMenuItem[] }
  | { t: 'trees'; trees: ZohoTreeView[] }
  | { t: 'treeChanged'; view: string; node: string | null }
  | { t: 'treeExpand'; view: string; node: string }
  | { t: 'treeChildren'; req: string; nodes: ZohoTreeNode[]; error?: string }
  | { t: 'notify'; level: 'info' | 'warning' | 'error' | 'success'; message: string }
  | { t: 'progress'; progress: ZohoProgress }
  | { t: 'progressDone'; id: string }
  | { t: 'form'; form: ZohoForm }
  | { t: 'formClosed'; id: string }
  | { t: 'alert'; alert: ZohoAlert }
  | { t: 'alertClosed'; id: string }
  | { t: 'quickPick'; pick: ZohoQuickPick }
  | { t: 'quickPickClosed'; id: string }
  | { t: 'inputBox'; box: ZohoInputBox }
  | { t: 'inputBoxClosed'; id: string }
  | { t: 'log'; channel: string; lines: string[] }
  | { t: 'showChannel'; channel: string }
  | { t: 'diagnostics'; path: string; items: ZohoDiagnostic[] }
  | { t: 'openFile'; path: string; line?: number; column?: number }
  | { t: 'openTerminal'; repoId: string | null; session: string; name: string; focus: boolean }
  | { t: 'revealView' }
  | { t: 'settings'; settings: Record<string, unknown> }
  | { t: 'debugSessions'; sessions: ZohoDebugSession[] }
  | { t: 'debugOutput'; session: string; category: string; text: string }
  | { t: 'debugReply'; req: string; body?: unknown; error?: string }
  | { t: 'javaReply'; req: string; body?: unknown; error?: string }
  | { t: 'breakpoints'; breakpoints: Record<string, ZohoBreakpoint[]> };

const id = z.string().min(1).max(500);

export const zohoClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('command'),
    command: id,
    /** Run against a tree node (context menus pass the node to the command). */
    node: z.object({ view: id, id: z.string().max(4000) }).optional(),
  }),
  z.object({ t: z.literal('menuInvoke'), id: z.string().max(1000) }),
  z.object({ t: z.literal('treeChildren'), req: id, view: id, parent: z.string().max(4000) }),
  z.object({ t: z.literal('treeInvoke'), view: id, id: z.string().max(4000) }),
  z.object({
    t: z.literal('treeToggle'),
    view: id,
    id: z.string().max(4000),
    expanded: z.boolean(),
  }),
  z.object({ t: z.literal('treeSearch'), view: id, text: z.string().max(500) }),
  z.object({
    t: z.literal('formAction'),
    id,
    action: id,
    values: z.record(z.string(), z.string().max(100_000)),
  }),
  z.object({ t: z.literal('formDismiss'), id }),
  z.object({ t: z.literal('alertAnswer'), id, action: z.string().max(500).nullable() }),
  z.object({ t: z.literal('quickPickAnswer'), id, index: z.number().int().min(0).nullable() }),
  z.object({ t: z.literal('inputBoxAnswer'), id, value: z.string().max(100_000).nullable() }),
  z.object({
    t: z.literal('editor'),
    event: z.enum(['open', 'save', 'active']),
    path: z.string().max(4000).nullable(),
    languageId: z.string().max(100).optional(),
  }),
  /** The folder selected in F.R.I.D.A.Y. (a repository or worktree): where new projects are cloned. */
  z.object({ t: z.literal('workspace'), folder: z.string().max(4000).nullable() }),
  /** A Java file open in the editor: JDT LS checks the editor's text as you type. */
  z.object({
    t: z.literal('javaDocument'),
    event: z.enum(['open', 'change', 'save', 'close']),
    path: z.string().min(1).max(4000),
    text: z.string().max(3_500_000).optional(),
  }),
  /** Java navigation (Open Declaration, References, Call Hierarchy…), answered by JDT LS. */
  z.object({
    t: z.literal('javaRequest'),
    req: id,
    method: z.string().min(1).max(100),
    params: z.unknown(),
  }),
  /** Debug adapter requests the call stack, variables and debug console make. */
  z.object({
    t: z.literal('debugRequest'),
    req: id,
    session: id,
    command: z.enum([
      'threads',
      'stackTrace',
      'scopes',
      'variables',
      'evaluate',
      'setVariable',
      'source',
      'restartFrame',
      'stark/runToLine',
      'stark/saveSource',
    ]),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({
    t: z.literal('debugAction'),
    session: id,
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
  z.object({
    t: z.literal('setBreakpoints'),
    path: z.string().min(1).max(4000),
    breakpoints: z
      .array(
        z.object({
          line: z.number().int().min(1),
          enabled: z.boolean(),
          condition: z.string().max(2000).optional(),
          hitCondition: z.string().max(200).optional(),
          logMessage: z.string().max(2000).optional(),
        }),
      )
      .max(1000),
  }),
]);
export type ZohoClientMessage = z.input<typeof zohoClientMessageSchema>;

export const zohoSetupSchema = z.object({
  enabled: z.boolean().optional(),
  /** A folder holding an unpacked extension, or null to find it automatically. */
  extensionPath: z.string().trim().max(4000).nullable().optional(),
});
export type ZohoSetupInput = z.infer<typeof zohoSetupSchema>;

export const zohoSettingsUpdateSchema = z.object({
  key: z.string().min(1).max(300),
  value: z.unknown(),
});

/**
 * A Zoho project's database login, as `.zcode/zohoprojectconf.json` keeps it: what the
 * extension's "Switch Database" form edits and the pre-launch replacer copies into the
 * deployment's configuration.properties. The password itself is never sent to the browser.
 */
export const zohoDbConfigSchema = z.object({
  /** The project folder (the one holding `.zcode`). */
  project: z.string(),
  name: z.string(),
  dbType: z.string(),
  host: z.string(),
  user: z.string(),
  schema: z.string(),
  databaseName: z.string(),
  hasPassword: z.boolean(),
});
export type ZohoDbConfig = z.infer<typeof zohoDbConfigSchema>;

const noSpaces = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(300)
    .refine((v) => !/\s/.test(v), `${label} cannot contain spaces.`);

export const zohoDbConfigUpdateSchema = z.object({
  project: z.string().min(1).max(4000),
  host: noSpaces('Host name'),
  user: noSpaces('Username'),
  schema: noSpaces('Schema name'),
  /** Omitted: keep the saved password. An empty string clears it. */
  password: z.string().max(1000).optional(),
});
export type ZohoDbConfigUpdate = z.infer<typeof zohoDbConfigUpdateSchema>;

// ── Uninstalling a project ──────────────────────────────────────────────────

/** A Zoho project found on this machine (open in STARK or in a folder Zoho Services uses). */
export interface ZohoProjectInfo {
  path: string;
  name: string;
  deployPath: string | null;
  /** Some process (the deployment's server, a build) is running from it. */
  running: boolean;
}

export type ZohoCleanupKind =
  'process' | 'deployment' | 'extensionData' | 'registry' | 'breakpoints' | 'source' | 'heapDump';

/**
 * One thing an uninstall (or the leftovers clean-up) can remove. Folders and files go to
 * the Trash; `registry` and `breakpoints` are STARK's own records; `process` is stopped.
 */
export interface ZohoCleanupItem {
  id: string;
  kind: ZohoCleanupKind;
  label: string;
  detail?: string;
  path?: string;
  /** Selected at first. */
  checked: boolean;
  /** Something the user should know before choosing it (uncommitted changes…). */
  warning?: string;
}

export interface ZohoUninstallPlan {
  project: string;
  name: string;
  items: ZohoCleanupItem[];
  /** What stays, and why (the database schema, folders other projects use). */
  kept: string[];
}

export interface ZohoCleanupResult {
  done: { id: string; label: string }[];
  failed: { id: string; label: string; error: string }[];
}

export const zohoUninstallSchema = z.object({
  project: z.string().min(1).max(4000),
  items: z.array(z.string().max(5000)).max(500),
});

export const zohoCleanupSchema = z.object({
  items: z.array(z.string().max(5000)).max(2000),
});
