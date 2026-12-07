import { useNavigate } from 'react-router';
import { CommandGroup, CommandItem } from '@/components/ui/command';
import { Kbd } from '@/components/ui/kbd';
import { shortcutHint } from '../shortcuts';
import { IDE_COMMANDS } from './ide-command-list';

/**
 * The editor-feature commands in the command palette. The command code (and the editor
 * it drives) loads on first use, so the palette stays light in the other modules.
 */
export function IdeCommands({ run }: { run: (action: () => void) => () => void }) {
  const navigate = useNavigate();
  return (
    <CommandGroup heading="Editor">
      {IDE_COMMANDS.map(({ id, label, icon: Icon, keywords }) => (
        <CommandItem
          key={id}
          value={`${label} ${keywords}`}
          onSelect={run(
            () =>
              void import('./commands').then((m) => m.runIdeCommand(id, (to) => void navigate(to))),
          )}
        >
          <Icon /> {label}
          {shortcutHint(id) && <Kbd className="ml-auto">{shortcutHint(id)}</Kbd>}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
