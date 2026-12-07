import { File } from 'lucide-react';
import { useNavigate } from 'react-router';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useActiveTabs, useFridayStore } from '../friday-store';
import { shortcutHint, type IdeCommand } from '../shortcuts';
import { runIdeCommand } from './commands';
import { IDE_COMMANDS } from './ide-command-list';
import { useIdeStore } from './ide-store';

const PANELS: IdeCommand[] = ['showOutline', 'showBookmarks', 'showTimeline', 'showTodos'];
const NO_RECENT: string[] = [];

/**
 * Recent files (JetBrains ⌘E): the files opened lately, newest first, with the file you
 * were in just before already selected, so ⌘E then Enter flips between two files.
 */
export function RecentFiles() {
  const open = useIdeStore((s) => s.recentOpen);
  const setOpen = useIdeStore((s) => s.setRecentOpen);
  const { key, active } = useActiveTabs();
  const recent = useIdeStore((s) => (key ? (s.recent[key] ?? NO_RECENT) : NO_RECENT));
  const buffers = useFridayStore((s) => s.buffers);
  const openFile = useFridayStore((s) => s.open);
  const navigate = useNavigate();
  const current = active ? buffers[active]?.path : undefined;
  const files = recent.filter((p) => p !== current);
  const dirty = new Set(
    Object.values(buffers)
      .filter((b) => b.key === key && b.dirty)
      .map((b) => b.path),
  );
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showClose={false} className="top-[14%] max-w-xl overflow-hidden p-0">
        <DialogTitle className="sr-only">Recent files</DialogTitle>
        <DialogDescription className="sr-only">
          Files opened lately, newest first. Type to filter.
        </DialogDescription>
        <Command loop>
          <CommandInput
            placeholder="Recent files — type to filter"
            aria-label="Filter recent files"
          />
          <CommandList>
            <CommandEmpty>No recent files yet.</CommandEmpty>
            <CommandGroup heading="Recent files">
              {files.map((path) => {
                const slash = path.lastIndexOf('/');
                return (
                  <CommandItem
                    key={path}
                    value={path}
                    onSelect={() => choose(() => void openFile(path))}
                  >
                    <File />
                    <span className="shrink-0">{path.slice(slash + 1)}</span>
                    {dirty.has(path) && <span className="size-1.5 rounded-full bg-warning" />}
                    <span className="truncate font-mono text-2xs text-fg-subtle">
                      {slash > 0 ? path.slice(0, slash) : ''}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
            <CommandGroup heading="Panels">
              {PANELS.map((id) => {
                const { label, icon: Icon } = IDE_COMMANDS.find((c) => c.id === id)!;
                return (
                  <CommandItem
                    key={id}
                    value={`panel ${label}`}
                    onSelect={() => choose(() => runIdeCommand(id, (to) => void navigate(to)))}
                  >
                    <Icon /> {label}
                    <Kbd className="ml-auto">{shortcutHint(id)}</Kbd>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
