import { AlertCircle, AlertTriangle, Info, Trash2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { DebugConsole } from './debug-console';
import { ChannelView } from './channel-view';
import { HierarchyView, ReferencesView } from './java-views';
import { extraTabs, registerOutputTab, useOutputStore, type OutputTab } from './output-store';

registerOutputTab({ id: 'debug', label: 'Debug Console', render: () => <DebugConsole /> });
registerOutputTab({ id: 'references', label: 'References', render: () => <ReferencesView /> });
registerOutputTab({ id: 'hierarchy', label: 'Hierarchy', render: () => <HierarchyView /> });
import { openAbsolute } from './zoho-editor';
import { useZohoStore } from './zoho-store';

/** The Output panel: output channels, problems (and the debug console), like VS Code's. */
export default function OutputPanel() {
  const tab = useOutputStore((s) => s.tab);
  const show = useOutputStore((s) => s.show);
  const problems = useZohoStore((s) =>
    Object.values(s.diagnostics).reduce((n, d) => n + d.length, 0),
  );
  const tabs: { id: OutputTab['kind']; label: string }[] = [
    { id: 'problems', label: problems ? `Problems ${problems}` : 'Problems' },
    { id: 'channel', label: 'Output' },
    ...extraTabs.map((t) => ({ id: t.id, label: t.label })),
  ];
  const extra = extraTabs.find((t) => t.id === tab.kind);
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border px-2">
        {/* In a narrow panel the tabs scroll; the channel picker and Clear stay in reach. */}
        <div
          role="tablist"
          className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab.kind === t.id}
              onClick={() =>
                show(
                  t.id === 'channel'
                    ? { kind: 'channel', channel: lastChannel() }
                    : ({ kind: t.id } as OutputTab),
                )
              }
              className={cn(
                'h-full shrink-0 border-b px-2 text-2xs tracking-wide whitespace-nowrap uppercase',
                tab.kind === t.id
                  ? 'border-accent text-fg'
                  : 'border-transparent text-fg-muted hover:text-fg',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab.kind === 'channel' && <ChannelPicker channel={tab.channel} />}
      </div>
      <div className="min-h-0 flex-1">
        {tab.kind === 'channel' && <ChannelView channel={tab.channel} />}
        {tab.kind === 'problems' && <ProblemsView />}
        {extra?.render()}
      </div>
    </div>
  );
}

const lastChannel = () => {
  const tab = useOutputStore.getState().tab;
  if (tab.kind === 'channel') return tab.channel;
  return Object.keys(useZohoStore.getState().channels)[0] ?? 'Zoho Services';
};

function ChannelPicker({ channel }: { channel: string }) {
  const channels = useZohoStore(
    useShallow((s) => Object.keys(s.channels).filter((c) => c !== 'Debug Console')),
  );
  const show = useOutputStore((s) => s.show);
  const names = channels.includes(channel) ? channels : [channel, ...channels];
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Select
        aria-label="Output channel"
        className="h-5 w-40 text-2xs"
        value={channel}
        onChange={(e) => show({ kind: 'channel', channel: e.target.value })}
      >
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </Select>
      <Tooltip content="Clear the output">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Clear the output"
          onClick={() =>
            useZohoStore.setState((s) => ({ channels: { ...s.channels, [channel]: [] } }))
          }
        >
          <Trash2 />
        </Button>
      </Tooltip>
    </div>
  );
}

const SEVERITY_ICON = {
  error: <AlertCircle className="size-3.5 shrink-0 text-danger" />,
  warning: <AlertTriangle className="size-3.5 shrink-0 text-warning" />,
  info: <Info className="size-3.5 shrink-0 text-accent" />,
  hint: <Info className="size-3.5 shrink-0 text-fg-subtle" />,
};

function ProblemsView() {
  const diagnostics = useZohoStore((s) => s.diagnostics);
  const files = Object.entries(diagnostics).filter(([, items]) => items.length);
  if (!files.length)
    return <p className="px-3 py-2 text-2xs text-fg-subtle">No problems have been found.</p>;
  return (
    <ul className="h-full overflow-auto py-1 text-xs" aria-label="Problems">
      {files.map(([file, items]) => (
        <li key={file}>
          <div className="flex h-6 items-center gap-1.5 px-3 text-fg">
            <span className="truncate font-medium">{file.split(/[\\/]/).pop()}</span>
            <span className="truncate text-2xs text-fg-subtle">{file}</span>
            <span className="ml-auto rounded-full bg-surface-raised px-1.5 text-2xs text-fg-muted">
              {items.length}
            </span>
          </div>
          <ul>
            {items.map((d, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => void openAbsolute(file, d.line, d.column)}
                  className="flex min-h-6 w-full items-start gap-1.5 py-0.5 pr-3 pl-7 text-left hover:bg-surface-hover"
                >
                  {SEVERITY_ICON[d.severity]}
                  <span className="min-w-0 flex-1 break-words text-fg">{d.message}</span>
                  <span className="shrink-0 text-2xs text-fg-subtle">
                    {d.source ? `${d.source} ` : ''}[Ln {d.line + 1}, Col {d.column + 1}]
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
