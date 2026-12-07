import type {
  ZohoAlert,
  ZohoBreakpoint,
  ZohoDebugSession,
  ZohoContributes,
  ZohoDiagnostic,
  ZohoForm,
  ZohoInputBox,
  ZohoMenuItem,
  ZohoProgress,
  ZohoQuickPick,
  ZohoServerMessage,
  ZohoStatus,
  ZohoTreeView,
} from '@jarvis/shared';
import { create } from 'zustand';

const MAX_LINES = 3000;

export interface ZohoState {
  connected: boolean;
  status: ZohoStatus | null;
  contributes: ZohoContributes | null;
  menu: ZohoMenuItem[];
  trees: ZohoTreeView[];
  forms: ZohoForm[];
  alerts: ZohoAlert[];
  quickPicks: ZohoQuickPick[];
  inputBoxes: ZohoInputBox[];
  progress: ZohoProgress[];
  channels: Record<string, string[]>;
  diagnostics: Record<string, ZohoDiagnostic[]>;
  settings: Record<string, unknown>;
  debugSessions: ZohoDebugSession[];
  breakpoints: Record<string, ZohoBreakpoint[]>;
  /** Bumped per tree view (and node) when the extension says it changed. */
  treeVersion: Record<string, number>;
  /** Nodes the extension asked to expand, per view. */
  expandRequests: Record<string, string[]>;
  setConnected: (connected: boolean) => void;
  setStatus: (status: ZohoStatus) => void;
  apply: (message: ZohoServerMessage) => void;
  consumeExpand: (view: string, node: string) => void;
}

const nodeKey = (view: string, node: string | null) => `${view}\u0000${node ?? ''}`;
export const treeVersionKey = nodeKey;

export const useZohoStore = create<ZohoState>()((set) => ({
  connected: false,
  status: null,
  contributes: null,
  menu: [],
  trees: [],
  forms: [],
  alerts: [],
  quickPicks: [],
  inputBoxes: [],
  progress: [],
  channels: {},
  diagnostics: {},
  settings: {},
  debugSessions: [],
  breakpoints: {},
  treeVersion: {},
  expandRequests: {},
  setConnected: (connected) => set({ connected }),
  setStatus: (status) => set({ status }),
  consumeExpand: (view, node) =>
    set((s) => ({
      expandRequests: {
        ...s.expandRequests,
        [view]: (s.expandRequests[view] ?? []).filter((n) => n !== node),
      },
    })),
  apply: (m) =>
    set((s) => {
      switch (m.t) {
        case 'snapshot':
          return {
            status: m.snapshot.status,
            contributes: m.snapshot.contributes,
            menu: m.snapshot.menu,
            trees: m.snapshot.trees,
            forms: m.snapshot.forms,
            alerts: m.snapshot.alerts,
            quickPicks: m.snapshot.quickPicks,
            inputBoxes: m.snapshot.inputBoxes,
            progress: m.snapshot.progress,
            channels: m.snapshot.channels,
            diagnostics: m.snapshot.diagnostics,
            settings: m.snapshot.settings,
            debugSessions: m.snapshot.debugSessions ?? [],
            breakpoints: m.snapshot.breakpoints ?? {},
          };
        case 'status':
          return { status: m.status };
        case 'menu':
          return { menu: m.menu };
        case 'trees':
          return { trees: m.trees };
        case 'treeChanged': {
          const key = nodeKey(m.view, m.node);
          return { treeVersion: { ...s.treeVersion, [key]: (s.treeVersion[key] ?? 0) + 1 } };
        }
        case 'treeExpand':
          return {
            expandRequests: {
              ...s.expandRequests,
              [m.view]: [...(s.expandRequests[m.view] ?? []), m.node],
            },
          };
        case 'form': {
          const exists = s.forms.some((f) => f.id === m.form.id);
          return {
            forms: exists
              ? s.forms.map((f) => (f.id === m.form.id ? m.form : f))
              : [...s.forms, m.form],
          };
        }
        case 'formClosed':
          return { forms: s.forms.filter((f) => f.id !== m.id) };
        case 'alert':
          return { alerts: [...s.alerts.filter((a) => a.id !== m.alert.id), m.alert] };
        case 'alertClosed':
          return { alerts: s.alerts.filter((a) => a.id !== m.id) };
        case 'quickPick':
          return { quickPicks: [...s.quickPicks, m.pick] };
        case 'quickPickClosed':
          return { quickPicks: s.quickPicks.filter((p) => p.id !== m.id) };
        case 'inputBox':
          return { inputBoxes: [...s.inputBoxes, m.box] };
        case 'inputBoxClosed':
          return { inputBoxes: s.inputBoxes.filter((b) => b.id !== m.id) };
        case 'progress': {
          const exists = s.progress.some((p) => p.id === m.progress.id);
          return {
            progress: exists
              ? s.progress.map((p) => (p.id === m.progress.id ? m.progress : p))
              : [...s.progress, m.progress],
          };
        }
        case 'progressDone':
          return { progress: s.progress.filter((p) => p.id !== m.id) };
        case 'log': {
          const lines = [...(s.channels[m.channel] ?? []), ...m.lines];
          if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
          return { channels: { ...s.channels, [m.channel]: lines } };
        }
        case 'diagnostics': {
          const next = { ...s.diagnostics };
          if (m.items.length) next[m.path] = m.items;
          else delete next[m.path];
          return { diagnostics: next };
        }
        case 'settings':
          return { settings: m.settings };
        case 'debugSessions':
          return { debugSessions: m.sessions };
        case 'breakpoints':
          return { breakpoints: m.breakpoints };
        default:
          return {};
      }
    }),
}));
