import { useNavigate } from 'react-router';
import { fridayViewPath } from '@/app/modules';
import { CommandGroup, CommandItem } from '@/components/ui/command';
import { sendZoho } from './zoho-client';
import { ZohoServicesIcon } from './zoho-icon';
import { useZohoStore } from './zoho-store';

/** The extension's commands in the command palette, as "Zoho Services: <title>" (like VS Code). */
export function ZohoCommands({ run }: { run: (action: () => void) => () => void }) {
  const navigate = useNavigate();
  const contributes = useZohoStore((s) => s.contributes);
  const running = useZohoStore(
    (s) => s.status?.enabled && s.status.host === 'running' && s.connected,
  );
  const hidden = new Set(contributes?.menus.hiddenInPalette ?? []);
  const commands = running
    ? (contributes?.commands ?? []).filter((c) => !hidden.has(c.command))
    : [];
  return (
    <CommandGroup heading="Zoho Services">
      <CommandItem
        value="Zoho Services view open show"
        onSelect={run(() => navigate(fridayViewPath('zoho')))}
      >
        <ZohoServicesIcon /> Zoho Services: Show the view
      </CommandItem>
      {commands.map((c) => (
        <CommandItem
          key={c.command}
          value={`Zoho Services ${c.category ?? ''} ${c.title} ${c.command}`}
          onSelect={run(() => sendZoho({ t: 'command', command: c.command }))}
        >
          <ZohoServicesIcon /> {c.category ? `${c.category}: ` : 'Zoho Services: '}
          {c.title}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
