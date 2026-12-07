import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Markdown } from '../chat/markdown';
import { editorStates, useFridayStore, type Buffer } from '../friday-store';
import { shortcutHint } from '../shortcuts';
import { useIdeStore, type MarkdownView } from './ide-store';

const MODES: { mode: MarkdownView; label: string }[] = [
  { mode: 'code', label: 'Code' },
  { mode: 'split', label: 'Split' },
  { mode: 'preview', label: 'Preview' },
];

export function MarkdownBar({ buffer, view }: { buffer: Buffer; view: MarkdownView }) {
  const setMarkdown = useIdeStore((s) => s.setMarkdown);
  return (
    <div
      role="toolbar"
      aria-label="Markdown view"
      className="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-surface px-2 text-2xs"
    >
      <span className="mr-1 text-fg-subtle">View</span>
      {MODES.map(({ mode, label }) => (
        <Button
          key={mode}
          size="xs"
          variant={view === mode ? 'secondary' : 'ghost'}
          aria-pressed={view === mode}
          onClick={() => setMarkdown(buffer.id, mode)}
        >
          {label}
        </Button>
      ))}
      <span className="ml-auto text-fg-subtle">
        {shortcutHint('markdownPreview')} toggles split
      </span>
    </div>
  );
}

/** The rendered Markdown of the buffer, updated as you type. */
export function MarkdownPreview({ buffer, full }: { buffer: Buffer; full: boolean }) {
  useFridayStore((s) => s.editVersion);
  const text = editorStates.get(buffer.id)?.doc.toString() ?? '';
  return (
    <div
      aria-label="Markdown preview"
      className={cn(
        'min-h-0 overflow-auto bg-bg px-8 py-6 text-sm leading-relaxed text-fg',
        '[&_h1]:border-b [&_h1]:border-border [&_h1]:pb-1.5 [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-base [&_h4]:text-sm',
        full ? 'absolute inset-0' : 'w-1/2 shrink-0 border-l border-border',
      )}
    >
      <div className="mx-auto max-w-3xl">
        <Markdown text={text} headings />
      </div>
    </div>
  );
}
