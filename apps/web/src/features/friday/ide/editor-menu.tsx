import { MessageSquarePlus, MoreHorizontal, TextSelect } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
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
import { Tooltip } from '@/components/ui/tooltip';
import type { IdeCommand } from '../shortcuts';
import { shortcutHint } from '../shortcuts';
import { runIdeCommand } from './commands';
import { IDE_COMMANDS } from './ide-command-list';
import { useIdeStore, type IdeToggle } from './ide-store';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import { addFileToChat, addSelectionToChat } from '../chat/chat-context';

const TOGGLES: { toggle: IdeToggle; command: IdeCommand }[] = [
  { toggle: 'gitGutter', command: 'toggleGitGutter' },
  { toggle: 'blame', command: 'toggleBlame' },
  { toggle: 'breadcrumbs', command: 'toggleBreadcrumbs' },
  { toggle: 'stickyScroll', command: 'toggleStickyScroll' },
];

const ACTIONS: IdeCommand[] = ['compareHead', 'compareWith', 'compareClipboard'];
const JAVA: IdeCommand[] = [
  'javaDeclaration',
  'javaImplementation',
  'javaTypeDeclaration',
  'javaReferences',
  'javaCallHierarchy',
  'javaTypeHierarchy',
  'javaRename',
  'javaQuickFix',
  'javaOrganizeImports',
];
const VIEW: IdeCommand[] = ['markdownPreview', 'toggleZen', 'recentFiles', 'reopenTab'];

const info = (id: IdeCommand) => IDE_COMMANDS.find((c) => c.id === id)!;

/** The "⋯" menu at the end of the tab bar: editor features, comparisons and views. */
export function EditorMenu() {
  const navigate = useNavigate();
  const toggles = useIdeStore((s) => s.toggles);
  const javaFile = useFridayStore((s) => {
    const key = keyOf(selectFridayTarget(useEdithStore.getState()));
    const id = key ? s.active[key] : null;
    return !!id && !!s.buffers[id]?.path.endsWith('.java');
  });
  const run = (id: IdeCommand) => runIdeCommand(id, (to) => void navigate(to));
  const item = (id: IdeCommand) => {
    const { label, icon: Icon } = info(id);
    return (
      <DropdownMenuItem key={id} onSelect={() => run(id)}>
        <Icon /> {label}
        {shortcutHint(id) && <DropdownMenuShortcut>{shortcutHint(id)}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <Tooltip content="Editor features">
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Editor features"
            className="mx-1 my-auto"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Chat</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => addFileToChat()}>
          <MessageSquarePlus /> Add this file to the chat
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => addSelectionToChat()}>
          <TextSelect /> Add the selection to the chat
          {shortcutHint('addToChat') && (
            <DropdownMenuShortcut>{shortcutHint('addToChat')}</DropdownMenuShortcut>
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Show</DropdownMenuLabel>
        {TOGGLES.map(({ toggle, command }) => (
          <DropdownMenuCheckboxItem
            key={toggle}
            checked={toggles[toggle]}
            onSelect={(e) => {
              e.preventDefault();
              run(command);
            }}
          >
            {info(command)
              .label.replace(/^Toggle /, '')
              .replace(/^./, (c) => c.toUpperCase())}
            {shortcutHint(command) && (
              <DropdownMenuShortcut className="pr-4">{shortcutHint(command)}</DropdownMenuShortcut>
            )}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        {javaFile && (
          <>
            <DropdownMenuLabel>Java</DropdownMenuLabel>
            {JAVA.map(item)}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuLabel>Compare</DropdownMenuLabel>
        {ACTIONS.map(item)}
        <DropdownMenuSeparator />
        {VIEW.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
