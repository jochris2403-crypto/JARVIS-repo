import {
  Bell,
  Check,
  Database,
  FileCode2,
  GitBranch,
  KeyRound,
  Play,
  Search,
  Send,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getTheme, type ThemeId } from '@/lib/themes';
import { cn } from '@/lib/utils';

type MockModule = 'data' | 'git' | 'code' | 'keys' | 'api';

const MOCK_MODULES: readonly { id: MockModule; label: string; icon: LucideIcon; tabs: string[] }[] =
  [
    { id: 'code', label: 'Code', icon: FileCode2, tabs: ['Editor', 'Search'] },
    { id: 'git', label: 'Git', icon: GitBranch, tabs: ['Changes', 'History'] },
    { id: 'data', label: 'Databases', icon: Database, tabs: ['Tables', 'SQL', 'Overview'] },
    { id: 'keys', label: 'Redis', icon: KeyRound, tabs: ['Keys', 'Console'] },
    { id: 'api', label: 'APIs', icon: Send, tabs: ['Request'] },
  ];

/**
 * A small, self-contained mock-up of the app drawn in `theme`, for trying a theme
 * before saving it. Its modules and tabs switch between pretend views; nothing in it
 * touches real data. The theme's colours apply to this element and its children only.
 */
export function ThemePreview({ theme }: { theme: ThemeId }) {
  const [module, setModule] = useState<MockModule>('code');
  const [tabs, setTabs] = useState<Record<MockModule, string>>({
    data: 'Tables',
    git: 'Changes',
    code: 'Editor',
    keys: 'Keys',
    api: 'Request',
  });
  const current = MOCK_MODULES.find((m) => m.id === module)!;
  const tab = tabs[module];
  const mode = getTheme(theme).mode === 'light' ? 'light' : 'dark';

  return (
    <div
      data-theme={theme}
      data-mode={mode}
      role="group"
      aria-label={`Preview of the ${getTheme(theme).label} theme`}
      className="flex h-[22rem] overflow-hidden rounded-lg border border-border bg-bg text-fg shadow-overlay [color-scheme:inherit]"
    >
      <nav
        aria-label="Preview modules"
        className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2"
      >
        {MOCK_MODULES.map((m) => (
          <button
            key={m.id}
            type="button"
            title={m.label}
            aria-label={`Preview ${m.label}`}
            aria-pressed={m.id === module}
            onClick={() => setModule(m.id)}
            className={cn(
              'flex size-8 items-center justify-center rounded-md transition-colors [&_svg]:size-4',
              m.id === module
                ? 'bg-accent-muted text-accent'
                : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
          >
            <m.icon />
          </button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-xs">
          <span className="font-semibold">{current.label}</span>
          <span className="rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-2xs text-fg-muted">
            {module === 'git' ? 'main' : module === 'data' ? 'stark_demo' : 'local'}
          </span>
          <div className="ml-auto flex items-center gap-1.5 rounded-md border border-border bg-surface-raised px-2 py-0.5 text-2xs text-fg-subtle">
            <Search className="size-3" /> Search…
          </div>
          <Bell className="size-3.5 text-fg-muted" />
        </header>
        <div
          role="tablist"
          aria-label="Preview tabs"
          className="flex h-8 shrink-0 items-end gap-3 border-b border-border px-3 text-xs"
        >
          {current.tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={t === tab}
              onClick={() => setTabs((s) => ({ ...s, [module]: t }))}
              className={cn(
                'border-b-2 pb-1.5 transition-colors',
                t === tab
                  ? 'border-accent text-fg'
                  : 'border-transparent text-fg-muted hover:text-fg',
              )}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3 text-xs">
          <MockView module={module} tab={tab} />
        </div>
        <footer className="flex h-6 shrink-0 items-center gap-2 border-t border-border bg-surface px-3 text-2xs text-fg-subtle">
          <span className="size-1.5 rounded-full bg-success" /> Connected
          <span className="ml-auto">Preview</span>
        </footer>
      </div>
    </div>
  );
}

function MockView({ module, tab }: { module: MockModule; tab: string }) {
  if (module === 'data' && tab === 'Tables') return <MockTable />;
  if (module === 'data' && tab === 'SQL')
    return (
      <div className="flex flex-col gap-2">
        <MockCode
          lines={[
            [kw('SELECT'), ' name, alias ', kw('FROM'), ' heroes'],
            [kw('WHERE'), ' joined_on > ', str("'2010-01-01'")],
            [kw('ORDER BY'), ' name ', kw('LIMIT'), ' ', num('50'), ';'],
          ]}
        />
        <MockButtons primary="Run" icon={Play} />
        <MockTable compact />
      </div>
    );
  if (module === 'data')
    return (
      <div className="grid grid-cols-3 gap-2">
        <MockStat label="Tables" value="24" />
        <MockStat label="Rows" value="1.2 M" />
        <MockStat label="Size" value="318 MB" tone="warning" />
        <div className="col-span-3 rounded-md border border-border bg-surface p-2">
          <p className="mb-2 text-2xs font-medium text-fg-muted">Largest tables</p>
          {[80, 55, 30, 18].map((w, i) => (
            <div key={i} className="mb-1.5 flex items-center gap-2">
              <span className="w-16 truncate text-fg-muted">
                {['orders', 'events', 'heroes', 'suits'][i]}
              </span>
              <div className="h-2 rounded-full bg-accent" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
      </div>
    );
  if (module === 'git' && tab === 'Changes')
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          {[
            ['M', 'src/app.ts', 'text-warning'],
            ['A', 'src/theme.ts', 'text-success'],
            ['D', 'old/legacy.ts', 'text-danger'],
          ].map(([code, path, tone]) => (
            <div
              key={path}
              className="flex items-center gap-2 rounded-sm px-1.5 py-0.5 hover:bg-surface-hover"
            >
              <span className={cn('w-3 font-mono font-semibold', tone)}>{code}</span>
              <span className="font-mono">{path}</span>
            </div>
          ))}
        </div>
        <div className="overflow-hidden rounded-md border border-border font-mono text-2xs">
          <div className="bg-surface px-2 py-0.5 text-fg-subtle">@@ -12,3 +12,4 @@</div>
          <div className="px-2 py-0.5 text-fg-muted"> const theme = load();</div>
          <div className="bg-danger-muted px-2 py-0.5 text-danger">- apply(theme);</div>
          <div className="bg-success-muted px-2 py-0.5 text-success">+ preview(theme);</div>
          <div className="bg-success-muted px-2 py-0.5 text-success">
            + if (saved) apply(theme);
          </div>
        </div>
        <MockButtons primary="Commit" icon={Check} />
      </div>
    );
  if (module === 'git')
    return (
      <ol className="flex flex-col gap-1.5">
        {['Rename the palettes', 'Add a theme preview', 'Merge branch main', 'First commit'].map(
          (m, i) => (
            <li key={m} className="flex items-center gap-2">
              <span
                className={cn(
                  'size-2.5 rounded-full border-2',
                  i === 2 ? 'border-warning' : 'border-accent',
                )}
              />
              <span className={i === 0 ? 'text-fg' : 'text-fg-muted'}>{m}</span>
              <span className="ml-auto font-mono text-2xs text-fg-subtle">
                {['a1f3', '9c2e', '77b0', '0d4a'][i]}
              </span>
            </li>
          ),
        )}
      </ol>
    );
  if (module === 'code' && tab === 'Editor')
    return (
      <MockCode
        numbered
        lines={[
          [kw('export function'), ' greet(name: ', ty('string'), ') {'],
          ['  ', com('// Say hello')],
          ['  ', kw('return'), ' ', str('`Hello, ${name}`'), ';'],
          ['}'],
          [''],
          [kw('const'), ' count = ', num('42'), ';'],
        ]}
      />
    );
  if (module === 'code')
    return (
      <div className="flex flex-col gap-2">
        {['app.ts', 'theme.ts'].map((file) => (
          <div key={file} className="overflow-hidden rounded-md border border-border">
            <div className="flex items-center gap-1.5 bg-surface-raised px-2 py-1 font-medium">
              <FileCode2 className="size-3 text-accent" /> {file}
            </div>
            <div className="px-2 py-1 font-mono text-2xs text-fg-muted">
              12 const{' '}
              <mark className="rounded-sm bg-warning-muted text-fg ring-1 ring-warning/50">
                theme
              </mark>{' '}
              = load();
            </div>
          </div>
        ))}
      </div>
    );
  if (module === 'keys' && tab === 'Keys')
    return (
      <div className="flex flex-col gap-1">
        {[
          ['HASH', 'user:1'],
          ['STRING', 'app:name'],
          ['LIST', 'queue:jobs'],
          ['ZSET', 'leaderboard'],
        ].map(([type, key], i) => (
          <div
            key={key}
            className={cn(
              'flex items-center gap-2 rounded-sm px-1.5 py-1',
              i === 0 ? 'bg-accent-muted' : 'hover:bg-surface-hover',
            )}
          >
            <span className="rounded-sm bg-surface-active px-1 text-2xs font-semibold text-fg-muted">
              {type}
            </span>
            <span className="font-mono">{key}</span>
          </div>
        ))}
      </div>
    );
  if (module === 'keys')
    return (
      <div className="rounded-md border border-border bg-surface p-2 font-mono text-2xs">
        <p className="text-fg-muted">&gt; HGETALL user:1</p>
        <p>1) &quot;name&quot;</p>
        <p>2) &quot;Tony&quot;</p>
        <p className="text-danger">(error) WRONGTYPE Operation against a key</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5">
        <span className="rounded-md bg-success-muted px-1.5 py-1 font-semibold text-success">
          GET
        </span>
        <div className="flex-1 rounded-md border border-border bg-surface-raised px-2 py-1 font-mono text-fg-muted">
          https://api.example.com/heroes
        </div>
        <MockButtons primary="Send" icon={Send} compact />
      </div>
      <div className="rounded-md border border-border bg-surface p-2 font-mono text-2xs">
        <span className="text-success">200 OK</span> <span className="text-fg-subtle">· 84 ms</span>
        <pre className="mt-1 text-fg-muted">
          {'{\n  '}
          <span className="text-accent">&quot;name&quot;</span>
          {': '}
          <span className="text-success">&quot;Tony&quot;</span>
          {'\n}'}
        </pre>
      </div>
    </div>
  );
}

function MockTable({ compact = false }: { compact?: boolean }) {
  const rows = [
    ['1', 'Tony Stark', 'Iron Man'],
    ['2', 'Peter Parker', 'Spider-Man'],
    ['3', 'Natasha Romanoff', 'Black Widow'],
  ];
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <table className="w-full text-left">
        <thead className="bg-surface text-2xs text-fg-muted">
          <tr>
            {['id', 'name', 'alias'].map((h) => (
              <th key={h} className="border-b border-border px-2 py-1 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(compact ? rows.slice(0, 2) : rows).map((r, i) => (
            <tr
              key={r[0]}
              className={cn('border-b border-border last:border-0', i === 1 && 'bg-accent-muted')}
            >
              {r.map((c, j) => (
                <td key={j} className={cn('px-2 py-1', j === 0 && 'font-mono text-fg-muted')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!compact && (
        <div className="flex items-center gap-2 border-t border-border bg-surface px-2 py-1.5">
          <MockButtons primary="Save changes" icon={Check} compact danger="Delete" />
        </div>
      )}
    </div>
  );
}

function MockButtons({
  primary,
  icon: Icon,
  compact = false,
  danger,
}: {
  primary: string;
  icon: LucideIcon;
  compact?: boolean;
  danger?: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-md bg-accent font-medium text-accent-fg',
          compact ? 'px-2 py-0.5' : 'px-2.5 py-1',
        )}
      >
        <Icon className="size-3" /> {primary}
      </span>
      {!compact && (
        <span className="rounded-md border border-border-strong bg-surface-raised px-2.5 py-1 text-fg-muted">
          Cancel
        </span>
      )}
      {danger && (
        <span className="rounded-md bg-danger-muted px-2 py-0.5 font-medium text-danger">
          {danger}
        </span>
      )}
    </div>
  );
}

function MockStat({ label, value, tone }: { label: string; value: string; tone?: 'warning' }) {
  return (
    <div className="rounded-md border border-border bg-surface p-2">
      <p className="text-2xs text-fg-subtle">{label}</p>
      <p className={cn('text-sm font-semibold', tone === 'warning' && 'text-warning')}>{value}</p>
    </div>
  );
}

type Token = string | { text: string; className: string };
const kw = (text: string): Token => ({ text, className: 'text-accent' });
const str = (text: string): Token => ({ text, className: 'text-success' });
const num = (text: string): Token => ({ text, className: 'text-warning' });
const ty = (text: string): Token => ({ text, className: 'text-accent-strong' });
const com = (text: string): Token => ({ text, className: 'text-fg-subtle italic' });

function MockCode({ lines, numbered = false }: { lines: Token[][]; numbered?: boolean }) {
  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface font-mono text-2xs">
      {lines.map((line, i) => (
        <div
          key={i}
          className={cn('flex gap-3 px-2 py-px', i === 2 && numbered && 'bg-surface-active')}
        >
          {numbered && <span className="w-4 text-right text-fg-subtle">{i + 1}</span>}
          <span className="whitespace-pre">
            {line.map((t, j): ReactNode =>
              typeof t === 'string' ? (
                t
              ) : (
                <span key={j} className={t.className}>
                  {t.text}
                </span>
              ),
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
