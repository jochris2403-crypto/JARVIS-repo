import type {
  IdeClientMessage,
  IdeCommand,
  IdeEditor,
  IdeSelection,
  IdeServerMessage,
} from '@jarvis/shared';
import { EditorSelection } from '@codemirror/state';
import { ideInfo, ideSocketUrl } from '@/api/ide';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { editorStates, getActiveView, useFridayStore } from '../friday-store';
import { useClaudeStore } from './claude-store';
import { names } from '@/lib/names';

/**
 * This tab's side of the Claude Code bridge: it tells the server what is open and
 * selected, and does what Claude asks for (open a file, save it, review a change).
 * Running while F.R.I.D.A.Y. is on screen.
 */

let ws: WebSocket | null = null;
let stopped = true;
let retries = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let lastState = '';
let unsubscribe: (() => void) | null = null;
/** Bumped by every start and stop, so a late answer from an earlier start is ignored. */
let generation = 0;

function send(message: IdeClientMessage) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

/** The editors and selection of the repository on screen, as the bridge wants them. */
function snapshot(): Extract<IdeClientMessage, { t: 'state' }> {
  const target = selectFridayTarget(useEdithStore.getState());
  const key = keyOf(target);
  const f = useFridayStore.getState();
  const tabs = key ? (f.tabs[key] ?? []) : [];
  const active = key ? (f.active[key] ?? null) : null;
  const preview = key ? (f.preview[key] ?? null) : null;
  const editors: IdeEditor[] = [];
  for (const id of tabs) {
    const buffer = f.buffers[id];
    if (!buffer) continue;
    editors.push({
      path: buffer.path,
      active: id === active,
      dirty: buffer.dirty,
      preview: id === preview,
      languageId: '',
      lineCount: editorStates.get(id)?.doc.lines ?? 0,
    });
  }
  let selection: IdeSelection | null = null;
  const view = getActiveView();
  const buffer = active ? f.buffers[active] : undefined;
  if (view && buffer && active && editorStates.get(active) === view.state) {
    const { from, to } = view.state.selection.main;
    const doc = view.state.doc;
    const a = doc.lineAt(from);
    const b = doc.lineAt(to);
    selection = {
      path: buffer.path,
      text: doc.sliceString(from, to).slice(0, 200_000),
      start: { line: a.number - 1, character: from - a.from },
      end: { line: b.number - 1, character: to - b.from },
    };
  }
  return {
    t: 'state',
    target: target ? { repoId: target.repoId, worktree: target.worktree ?? null } : null,
    editors,
    selection,
  };
}

function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    const state = snapshot();
    const serialized = JSON.stringify(state);
    if (serialized === lastState) return;
    lastState = serialized;
    send(state);
  }, 100);
}

/** Waits until the editor on screen shows `path` of the active repository. */
async function viewShowing(path: string) {
  for (let i = 0; i < 60; i++) {
    const key = keyOf(selectFridayTarget(useEdithStore.getState()));
    const f = useFridayStore.getState();
    const id = key ? f.active[key] : null;
    const view = getActiveView();
    if (id && f.buffers[id]?.path === path && f.buffers[id]?.status === 'ready' && view) {
      if (editorStates.get(id) === view.state) return view;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

async function run(command: IdeCommand): Promise<string | null> {
  const edith = useEdithStore.getState();
  if (edith.fridayRepoId !== command.target.repoId)
    edith.selectFor('friday', command.target.repoId);
  const worktree = useEdithStore.getState().worktreeByRepo[command.target.repoId] ?? null;
  if (worktree !== command.target.worktree)
    useEdithStore.getState().selectWorktree(command.target.worktree);

  const friday = useFridayStore.getState();
  if (command.kind === 'save') {
    const key = keyOf(selectFridayTarget(useEdithStore.getState()));
    const id = Object.values(friday.buffers).find(
      (b) => b.key === key && b.path === command.path,
    )?.id;
    if (!id) return 'Document not open';
    return (await useFridayStore.getState().save(id)) ? null : 'The save failed';
  }

  await friday.open(
    command.path,
    command.line ? { line: command.line, focus: command.focus } : undefined,
    { preview: command.preview },
  );
  if (command.endLine || command.startText) {
    const view = await viewShowing(command.path);
    if (view) {
      const doc = view.state.doc;
      let range: { from: number; to: number } | null = null;
      if (command.startText) {
        const at = doc.toString().indexOf(command.startText);
        if (at >= 0) {
          const endAt = command.endText ? doc.toString().indexOf(command.endText, at) : -1;
          range = {
            from: at,
            to: endAt >= 0 ? endAt + command.endText!.length : at + command.startText.length,
          };
        }
      } else if (command.line && command.endLine) {
        const first = doc.line(Math.min(command.line, doc.lines));
        const last = doc.line(Math.min(command.endLine, doc.lines));
        range = { from: first.from, to: last.to };
      }
      if (range) {
        view.dispatch({
          selection: EditorSelection.range(range.from, range.to),
          scrollIntoView: true,
        });
        if (command.focus) view.focus();
      }
    }
  }
  return null;
}

function handle(message: IdeServerMessage) {
  const store = useClaudeStore.getState();
  switch (message.t) {
    case 'clients': {
      const before = store.clients;
      store.setClients(message.count);
      if (message.count > before) {
        notify('success', 'Claude Code connected', {
          description: `It sees the file and selection you have open in ${names().module('friday')}.`,
        });
        // Tell the new session what is open right away.
        lastState = '';
        schedulePush();
      }
      return;
    }
    case 'call':
      void run(message.command).then(
        (error) =>
          send({
            t: 'reply',
            id: message.id,
            ok: error === null,
            ...(error ? { message: error } : {}),
          }),
        (error: unknown) => send({ t: 'reply', id: message.id, ok: false, message: String(error) }),
      );
      return;
    case 'diff':
      store.propose({
        id: message.id,
        title: message.title,
        target: message.target,
        path: message.path,
        isNew: message.isNew,
        file: message.file,
        contents: message.contents,
      });
      return;
    case 'diffClosed':
      store.dismiss(message.id);
  }
}

function connect() {
  if (stopped) return;
  useClaudeStore.getState().setLink('connecting');
  const socket = new WebSocket(ideSocketUrl());
  ws = socket;
  socket.onopen = () => {
    retries = 0;
    useClaudeStore.getState().setLink('open');
    lastState = '';
    schedulePush();
  };
  socket.onmessage = (event) => {
    try {
      handle(JSON.parse(String(event.data)) as IdeServerMessage);
    } catch {
      // Ignore a malformed message.
    }
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    useClaudeStore.setState({ link: 'off', clients: 0, proposals: [] });
    if (stopped) return;
    retryTimer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** retries++));
  };
}

/** Starts the bridge (when the server offers it); returns a function that stops it. */
export function startClaudeBridge(): () => void {
  stopped = false;
  const mine = ++generation;
  void ideInfo()
    .then((info) => {
      if (!info.available || stopped || mine !== generation) return;
      unsubscribe?.();
      const a = useFridayStore.subscribe(schedulePush);
      const b = useEdithStore.subscribe(schedulePush);
      unsubscribe = () => {
        a();
        b();
      };
      connect();
    })
    .catch(() => {});
  return () => {
    if (mine !== generation) return;
    generation++;
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(pushTimer);
    unsubscribe?.();
    unsubscribe = null;
    ws?.close();
    ws = null;
    useClaudeStore.setState({ link: 'off', clients: 0, proposals: [] });
  };
}

/** Answers a proposed change. Claude writes the file itself once it is accepted. */
export function decide(id: number, accept: boolean) {
  send({ t: 'decide', id, accept });
  useClaudeStore.getState().dismiss(id);
}

/** Sends the selection (or the current line) to Claude as an @-mention. */
export function mentionSelection(): boolean {
  if (useClaudeStore.getState().clients === 0) {
    notify('info', 'No Claude Code session is connected', {
      description: 'Start one with the Claude button in the terminal.',
    });
    return false;
  }
  const state = snapshot();
  if (!state.selection) return false;
  const { start, end, path } = state.selection;
  // A selection ending at the start of a line does not include that line.
  const lineEnd = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
  send({ t: 'mention', path, lineStart: start.line, lineEnd });
  notify('success', `Sent ${path.split('/').pop()}:${start.line + 1}-${lineEnd + 1} to Claude`);
  return true;
}
