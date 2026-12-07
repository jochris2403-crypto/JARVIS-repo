import type { Buffer } from '../friday-store';
import { isMarkdownPath } from './commands';
import { useIdeStore, type MarkdownView } from './ide-store';

/** How a Markdown buffer is shown: code, code beside a live preview, or the preview alone. */
export function useMarkdownView(buffer: Buffer | undefined): MarkdownView | null {
  const view = useIdeStore((s) => (buffer ? s.markdown[buffer.id] : undefined));
  if (!buffer || buffer.binary || buffer.status !== 'ready' || !isMarkdownPath(buffer.path)) {
    return null;
  }
  return view ?? 'code';
}
