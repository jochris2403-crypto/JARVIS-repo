import { Check, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ChangeCounts, DiffView } from '../../edith/diff-view';
import { shortcutHint } from '../shortcuts';
import { startClaude } from './claude-actions';
import { decide } from './claude-bridge';
import { useClaudeStore } from './claude-store';
import { names } from '@/lib/names';

/** Terminal header: start Claude Code; the dot shows whether a session is connected. */
export function ClaudeButton() {
  const link = useClaudeStore((s) => s.link);
  const clients = useClaudeStore((s) => s.clients);
  if (link === 'off') return null;
  const connected = clients > 0;
  return (
    <Tooltip
      content={
        connected
          ? `Claude Code is connected (${clients}) — click for another session. ${shortcutHint('mentionClaude')} sends the selection.`
          : `Start Claude Code in a new terminal; it connects to ${names().module('friday')} by itself`
      }
    >
      <Button
        size="xs"
        variant="ghost"
        aria-label={connected ? 'Claude Code connected' : 'Start Claude Code'}
        onClick={() => void startClaude()}
        className="gap-1.5"
      >
        <span className="relative">
          <Sparkles className={cn(connected && 'text-accent')} />
          <span
            aria-hidden
            className={cn(
              'absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-surface',
              connected ? 'bg-success' : 'bg-fg-subtle',
            )}
          />
        </span>
        Claude
      </Button>
    </Tooltip>
  );
}

/** Reviews the changes Claude Code proposes, one at a time. */
export function ClaudeReview() {
  const proposals = useClaudeStore((s) => s.proposals);
  const change = proposals[0];
  return (
    <Dialog
      open={!!change}
      onOpenChange={(open) => {
        if (!open && change) decide(change.id, false);
      }}
    >
      <DialogContent className="top-[6%] flex max-h-[86vh] max-w-5xl flex-col">
        {change && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Sparkles className="size-4 text-accent" />
                Claude proposes {change.isNew ? 'a new file' : 'a change to'}
                <span className="font-mono">{change.path}</span>
                <ChangeCounts additions={change.file.additions} deletions={change.file.deletions} />
              </DialogTitle>
              <DialogDescription>
                Accept and Claude Code writes the file; reject and it is told so and keeps going.
                {proposals.length > 1 && ` ${proposals.length - 1} more waiting.`}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="min-h-0 flex-1 overflow-auto p-0">
              <DiffView file={change.file} />
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => decide(change.id, false)}>
                <X /> Reject
              </Button>
              <Button variant="primary" size="sm" onClick={() => decide(change.id, true)}>
                <Check /> Accept
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
