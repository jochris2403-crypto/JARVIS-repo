import { ideInfo } from '@/api/ide';
import { notify } from '@/lib/notify';
import { shellQuote } from '../terminal/terminal-links';
import {
  activeTerminalId,
  openNewTerminal,
  runInTerminal,
  useTerminalStore,
} from '../terminal/terminal-store';

/** Opens a new terminal tab running Claude Code; it connects to F.R.I.D.A.Y. by itself. */
export async function startClaude(): Promise<void> {
  const info = await ideInfo().catch(() => null);
  if (!info?.claudeCommand) {
    notify('warning', 'Claude Code is not installed on this machine', {
      description:
        'Install it with: curl -fsSL https://claude.ai/install.sh | bash — then press Claude again.',
    });
    return;
  }
  await openNewTerminal();
  const id = activeTerminalId();
  if (!id) return;
  useTerminalStore.getState().rename(id, 'Claude');
  await runInTerminal(info.claudeCommand === 'claude' ? 'claude' : shellQuote(info.claudeCommand));
}
