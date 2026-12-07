import {
  Bell,
  Eraser,
  Minus,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Type,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import * as gitApi from '@/api/git';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import { shortcutHint } from '../shortcuts';
import { ClaudeButton } from '../claude/claude-ui';
import { GIT_PROTOCOLS, suggestProtocols, type Protocol } from './protocols';
import { controllerOf } from './terminal-io';
import {
  activeTerminalId,
  openNewTerminal,
  runInTerminal,
  useTerminalStore,
} from './terminal-store';

const NONE: Protocol[] = [];

const SOURCE_LABEL: Record<Protocol['source'], string> = {
  npm: 'Scripts',
  maven: 'Maven',
  gradle: 'Gradle',
  make: 'Make',
  git: 'Git',
  custom: 'Yours',
};

/** Buttons in the terminal panel's header. Kept free of xterm so the header loads instantly. */
export function TerminalActions() {
  const available = useTerminalStore((s) => s.info?.available ?? true);
  if (!available) return null;
  return (
    <>
      <Tooltip content="New terminal" shortcut={[shortcutHint('newTerminal')]}>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="New terminal"
          onClick={() => void openNewTerminal()}
        >
          <Plus />
        </Button>
      </Tooltip>
      <ClaudeButton />
      <ProtocolsMenu />
      <MoreMenu />
    </>
  );
}

function ProtocolsMenu() {
  const repoId = useEdithStore((s) => s.fridayRepoId);
  const saved = useTerminalStore((s) => (repoId ? s.protocols[repoId] : undefined)) ?? NONE;
  const removeProtocol = useTerminalStore((s) => s.removeProtocol);
  const [suggested, setSuggested] = useState<Protocol[]>([]);
  const [saving, setSaving] = useState(false);

  // Read the repository's build files when the menu opens.
  const load = async () => {
    const target = selectFridayTarget(useEdithStore.getState());
    if (!target) return;
    await useFridayStore.getState().loadFiles();
    const files = new Set(
      (useFridayStore.getState().files?.list ?? []).filter((f) => !f.includes('/')),
    );
    let scripts: Record<string, string> | null = null;
    if (files.has('package.json')) {
      try {
        const file = await gitApi.fetchFile(target, 'package.json');
        const parsed = JSON.parse(file.content ?? '{}') as { scripts?: Record<string, string> };
        scripts = parsed.scripts ?? null;
      } catch {
        scripts = null;
      }
    }
    setSuggested(suggestProtocols(files, scripts));
  };

  const groups = [...suggested, ...GIT_PROTOCOLS].reduce<Record<string, Protocol[]>>((acc, p) => {
    (acc[SOURCE_LABEL[p.source]] ??= []).push(p);
    return acc;
  }, {});

  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && void load()}>
        <Tooltip content="Protocols: one-click commands">
          <DropdownMenuTrigger asChild>
            <Button size="icon-xs" variant="ghost" aria-label="Protocols">
              <Zap />
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="max-h-[min(30rem,70vh)] w-72 overflow-y-auto">
          {saved.length > 0 && (
            <>
              <DropdownMenuLabel>Your protocols</DropdownMenuLabel>
              {saved.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => void runInTerminal(p.command)}>
                  <Zap className="text-warning" />
                  <span className="min-w-0 flex-1 truncate">
                    {p.name}
                    <span className="ml-2 font-mono text-2xs text-fg-subtle">{p.command}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Delete protocol ${p.name}`}
                    className="rounded p-0.5 text-fg-subtle hover:bg-surface-active hover:text-danger"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (repoId) removeProtocol(repoId, p.id);
                    }}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </>
          )}
          {Object.entries(groups).map(([label, list]) => (
            <div key={label}>
              <DropdownMenuLabel>{label}</DropdownMenuLabel>
              {list.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => void runInTerminal(p.command)}>
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="max-w-[55%] truncate font-mono text-2xs text-fg-subtle">
                    {p.command}
                  </span>
                </DropdownMenuItem>
              ))}
            </div>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setSaving(true)} disabled={!repoId}>
            <Plus /> Save a protocol…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {saving && repoId && <SaveProtocolDialog repoId={repoId} onClose={() => setSaving(false)} />}
    </>
  );
}

function SaveProtocolDialog({ repoId, onClose }: { repoId: string; onClose: () => void }) {
  const saveProtocol = useTerminalStore((s) => s.saveProtocol);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const valid = name.trim() && command.trim();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex flex-col gap-3 p-4">
        <DialogTitle className="text-sm font-semibold">Save a protocol</DialogTitle>
        <DialogDescription className="text-xs text-fg-muted">
          A command you run often in this repository, one click away in the ⚡ menu.
        </DialogDescription>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            saveProtocol(repoId, { name: name.trim(), command: command.trim() });
            onClose();
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Name
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="House Party Protocol"
              maxLength={60}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-muted">
            Command
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="npm run build && npm test"
              className="font-mono"
              maxLength={2000}
            />
          </label>
          <div className="mt-1 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!valid}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoreMenu() {
  const fontSize = useTerminalStore((s) => s.fontSize);
  const setFontSize = useTerminalStore((s) => s.setFontSize);
  const bootBanner = useTerminalStore((s) => s.bootBanner);
  const setBootBanner = useTerminalStore((s) => s.setBootBanner);
  const notifyAfter = useTerminalStore((s) => s.notifyAfterSeconds);
  const setNotifyAfter = useTerminalStore((s) => s.setNotifyAfter);
  const close = useTerminalStore((s) => s.close);
  const active = () => controllerOf(activeTerminalId());
  return (
    <DropdownMenu>
      <Tooltip content="Terminal options">
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label="Terminal options">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem onSelect={() => active()?.openFind()}>
          <Search /> Find in output
          <DropdownMenuShortcut>{shortcutHint('terminalFind')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => active()?.clear()}>
          <Eraser /> Clear
          <DropdownMenuShortcut>{shortcutHint('terminalClear')}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-2">
          <Type className="size-3.5" /> Text size
          <span className="ml-auto flex items-center gap-1">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Smaller text"
              onClick={() => setFontSize(fontSize - 1)}
            >
              <Minus />
            </Button>
            <span className="w-6 text-center font-mono text-xs text-fg" aria-live="polite">
              {fontSize}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Larger text"
              onClick={() => setFontSize(fontSize + 1)}
            >
              <Plus />
            </Button>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={bootBanner}
          onCheckedChange={(v) => setBootBanner(Boolean(v))}
          onSelect={(e) => e.preventDefault()}
        >
          <Sparkles /> Greeting in new terminals
        </DropdownMenuCheckboxItem>
        <DropdownMenuLabel className="flex items-center gap-2 font-normal">
          <Bell className="size-3.5" />
          <span className="text-xs text-fg-muted">Tell me when commands longer than</span>
          <Input
            type="number"
            aria-label="Seconds before a finished command notifies"
            min={1}
            max={3600}
            value={notifyAfter}
            onChange={(e) => setNotifyAfter(Number(e.target.value) || 10)}
            onKeyDown={(e) => e.stopPropagation()}
            className="h-6 w-14 text-right text-xs"
          />
          <span className="text-xs text-fg-muted">s finish</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-danger focus:text-danger"
          onSelect={() => {
            const ids = Object.values(useTerminalStore.getState().tabs).flat();
            for (const id of ids) void close(id);
          }}
        >
          <Trash2 /> Close every terminal
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
