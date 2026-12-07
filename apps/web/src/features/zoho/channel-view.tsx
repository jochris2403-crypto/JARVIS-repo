import { useEffect, useLayoutEffect, useRef } from 'react';
import { useZohoStore } from './zoho-store';

/** An output channel's lines, kept scrolled to the end while you are at the end. */
export function ChannelView({ channel }: { channel: string }) {
  const lines = useZohoStore((s) => s.channels[channel]);
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  useEffect(() => {
    stick.current = true;
  }, [channel]);
  return (
    <pre
      ref={ref}
      aria-label={`${channel} output`}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="h-full overflow-auto px-3 py-1.5 font-mono text-[11px] leading-[1.45] whitespace-pre-wrap text-fg-muted"
    >
      {lines?.length ? lines.join('\n') : <span className="text-fg-subtle">Nothing here yet.</span>}
    </pre>
  );
}
