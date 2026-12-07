import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectionProfile,
  CqlKeyspaceObjects,
  DatabaseSchema,
  ManagedKeyspace,
} from '@jarvis/shared';
import { AppRoutes } from '@/app/app-routes';
import { objectActions } from '@/features/explorer/use-object-actions';
import { useConnectionStore } from '@/stores/connection-store';
import { useNotificationStore } from '@/stores/notification-store';
import { useSystemStore } from '@/stores/system-store';
import { DEFAULT_SIDEBAR_SECTIONS, useUiStore } from '@/stores/ui-store';
import { chooseOption } from '@/test/choose-option';
import { installFakeApi } from '@/test/fake-api';

/*
 * Keyspace management (top-bar picker) and Schematics on a Cassandra connection. The shared
 * fake API serves connections; this file adds the keyspace endpoints and a
 * schematic manage preview/apply (the real CQL is covered by the server tests).
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000077';

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: CONNECTION_ID,
    name: 'Cluster',
    host: '127.0.0.1',
    port: 9042,
    user: 'cassandra',
    database: 'stark_demo',
    ssl: { enabled: false, rejectUnauthorized: true },
    connectTimeoutMs: 10000,
    readOnly: false,
    engine: 'cassandra',
    localDataCenter: 'datacenter1',
    hasPassword: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastConnectedAt: '2026-01-01T00:00:00.000Z',
    connected: true,
    serverVersion: 'Cassandra 5.0.9',
    ...overrides,
  } as ConnectionProfile;
}

const keyspace = (name: string, overrides: Partial<ManagedKeyspace> = {}): ManagedKeyspace => ({
  name,
  replication: { strategy: 'SimpleStrategy', replicationFactor: 1, dataCenters: {} },
  durableWrites: true,
  system: false,
  tables: 0,
  views: 0,
  types: 0,
  functions: 0,
  aggregates: 0,
  ...overrides,
});

const OBJECTS: CqlKeyspaceObjects = {
  keyspace: 'stark_demo',
  system: false,
  tables: [
    {
      name: 'readings',
      comment: 'Suit telemetry',
      columns: [
        { name: 'suit', type: 'text', kind: 'partition_key', position: 0, order: null },
        { name: 'ts', type: 'timestamp', kind: 'clustering', position: 0, order: 'DESC' },
        { name: 'owner', type: 'text', kind: 'static', position: -1, order: null },
        { name: 'power', type: 'int', kind: 'regular', position: -1, order: null },
        { name: 'tags', type: 'set<text>', kind: 'regular', position: -1, order: null },
      ],
      defaultTimeToLive: 0,
      gcGraceSeconds: 864000,
      compaction: 'SizeTieredCompactionStrategy',
      compression: true,
    },
  ],
  views: [],
  indexes: [
    {
      name: 'readings_power_idx',
      table: 'readings',
      column: 'power',
      target: 'value',
      className: null,
    },
  ],
  types: [{ name: 'address', fields: [{ name: 'street', type: 'text' }] }],
  functions: [],
  aggregates: [],
};

// Schematics finds the table in the introspected schema, then edits it from OBJECTS.
const SCHEMA: DatabaseSchema = {
  database: 'stark_demo',
  tables: [
    {
      name: 'readings',
      type: 'table',
      engine: null,
      rowEstimate: null,
      dataBytes: null,
      indexBytes: null,
      collation: null,
      comment: 'Suit telemetry',
      createdAt: null,
      updatedAt: null,
      autoIncrement: null,
      columns: [],
      primaryKey: [],
      indexes: [],
      foreignKeys: [],
      checks: [],
    },
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '2026-01-01T00:00:00.000Z',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Fake {
  keyspaces: ManagedKeyspace[];
  applied: { action: string; [key: string]: unknown }[];
  previews: { action: string; [key: string]: unknown }[];
}
let fake: Fake;

const TYPED = new Set(['dropKeyspace', 'dropCqlTable', 'truncateCqlTable']);

function setup(overrides: Partial<ConnectionProfile> = {}) {
  installFakeApi({ profiles: [profile(overrides)] });
  fake = {
    keyspaces: [
      keyspace('stark_demo', { tables: 1, types: 1 }),
      keyspace('system_schema', {
        system: true,
        replication: { strategy: 'LocalStrategy', replicationFactor: null, dataCenters: {} },
      }),
    ],
    applied: [],
    previews: [],
  };
  const base = globalThis.fetch;
  const prefix = `/api/connections/${CONNECTION_ID}`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const rest = url.startsWith(prefix) ? url.slice(prefix.length) : null;
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
      if (rest === '/databases')
        return json({
          databases: fake.keyspaces.map((k) => ({
            name: k.name,
            charset: null,
            collation: null,
            system: k.system,
          })),
        });
      if (rest === '/databases/stark_demo/schema') return json(SCHEMA);
      if (rest === '/manage/keyspaces')
        return json({
          keyspaces: fake.keyspaces,
          cluster: {
            releaseVersion: '5.0.9',
            dataCenters: [{ name: 'datacenter1', nodes: 1 }],
            materializedViewsEnabled: false,
            userDefinedFunctionsEnabled: false,
            saiAvailable: true,
          },
        });
      if (rest === '/manage/keyspaces/stark_demo/objects') return json(OBJECTS);
      if (rest === '/manage/preview' || rest === '/manage/apply') {
        if (profile(overrides).readOnly)
          return json({ error: { code: 'READ_ONLY', message: 'read-only' } }, 403);
        const op = body.operation as { action: string; [key: string]: unknown };
        const name = String(op.name ?? op.table ?? '');
        const typed = TYPED.has(op.action) ? name : null;
        const database = String(op.database ?? op.name);
        const statements = [`${op.action.toUpperCase()} "${name}"`];
        if (rest === '/manage/preview') {
          fake.previews.push(op);
          return json({
            action: op.action,
            statements,
            risk: typed ? 'destructive' : 'safe',
            summary: `Would ${op.action} ${name}.`,
            consequences: typed ? ['Deletes everything.'] : [],
            typedConfirmation: typed,
            database,
          });
        }
        if (typed && body.confirmText !== typed)
          return json({ error: { code: 'CONFIRMATION_REQUIRED', message: 'Type it' } }, 428);
        fake.applied.push(op);
        if (op.action === 'createKeyspace') fake.keyspaces = [...fake.keyspaces, keyspace(name)];
        if (op.action === 'dropKeyspace')
          fake.keyspaces = fake.keyspaces.filter((k) => k.name !== name);
        return json({
          action: op.action,
          statements,
          database,
          name,
          warningCount: 0,
          durationMs: 2,
        });
      }
      return base(input, init);
    }),
  );
  useConnectionStore.setState({ activeId: CONNECTION_ID });
}

function LocationProbe() {
  const current = useLocation();
  return <output data-testid="location">{`${current.pathname}${current.search}`}</output>;
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const dialog = () => screen.getByRole('dialog');
const keyspaceList = () => screen.findByRole('list', { name: 'Keyspace list' });

/** Opens the keyspace manager from the top-bar keyspace picker. */
async function openKeyspaces(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: /^(Active keyspace|Select a keyspace)/ }),
  );
  await user.click(await screen.findByRole('button', { name: 'Manage keyspaces…' }));
  return keyspaceList();
}

beforeEach(() => {
  useUiStore.setState({
    sidebarCollapsed: false,
    sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
    commandPaletteOpen: false,
  });
  useNotificationStore.setState({ items: [] });
  useSystemStore.setState({
    apiStatus: 'checking',
    health: null,
    latencyMs: null,
    lastCheckedAt: null,
    lastError: null,
  });
  useConnectionStore.getState().reset();
});

describe('Cassandra keyspace management', () => {
  it('lists keyspaces with replication and the objects of the active one', async () => {
    setup();
    const user = renderAt('/schema');
    const list = await openKeyspaces(user);
    const demo = await within(list).findByRole('button', { name: 'Use keyspace stark_demo' });
    expect(demo).toHaveTextContent('1 table · 1 type');
    expect(demo).toHaveTextContent('SimpleStrategy · RF 1');
    expect(within(list).queryByText('system_schema')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Show system keyspaces/ }));
    expect(within(list).getByText('system_schema')).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Drop keyspace system_schema' })).toBeNull();
    await user.keyboard('{Escape}');

    const objects = await screen.findByRole('table', { name: 'Keyspace objects' });
    expect(within(objects).getByRole('row', { name: /readings_power_idx/ })).toHaveTextContent(
      'on readings (power)',
    );
    expect(within(objects).getByRole('row', { name: /address/ })).toHaveTextContent('street text');
  });

  it('creates a keyspace with a replication factor per data centre and warns about RF > nodes', async () => {
    setup();
    const user = renderAt('/schema');
    await openKeyspaces(user);
    await user.click(await screen.findByRole('button', { name: 'New keyspace' }));
    const d = dialog();
    await user.type(within(d).getByLabelText('Name'), 'analytics');
    await chooseOption(
      user,
      within(d).getByRole('combobox', { name: 'Replication strategy' }),
      'NetworkTopologyStrategy',
    );
    const rf = within(d).getByLabelText('Replicas in datacenter1');
    await user.clear(rf);
    await user.type(rf, '3');
    expect(within(d).getByText(/More replicas than the 1 node here/)).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fake.applied).toHaveLength(1));
    expect(fake.applied[0]).toEqual({
      action: 'createKeyspace',
      name: 'analytics',
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { datacenter1: 3 } },
      durableWrites: true,
      ifNotExists: false,
    });
    // The new keyspace is in the store (the top-bar picker) and becomes active.
    await waitFor(() =>
      expect(useConnectionStore.getState().databases.map((d) => d.name)).toContain('analytics'),
    );
    await waitFor(() => expect(useConnectionStore.getState().activeDatabase).toBe('analytics'));
  });

  it('alters a keyspace', async () => {
    setup();
    const user = renderAt('/schema');
    await openKeyspaces(user);
    await user.click(await screen.findByRole('button', { name: 'Alter keyspace stark_demo' }));
    const d = dialog();
    await user.click(within(d).getByRole('checkbox', { name: /Durable writes/ }));
    await user.click(within(d).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(fake.applied).toEqual([
        {
          action: 'alterKeyspace',
          name: 'stark_demo',
          replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
          durableWrites: false,
        },
      ]),
    );
  });

  it('drops the active keyspace only after its name is typed, then falls back', async () => {
    setup({ database: undefined });
    useConnectionStore.setState({ lastDatabase: { [CONNECTION_ID]: 'stark_demo' } });
    const user = renderAt('/schema');
    await screen.findByRole('table', { name: 'Keyspace objects' });
    await openKeyspaces(user);
    await user.click(await screen.findByRole('button', { name: 'Drop keyspace stark_demo' }));
    const apply = await within(dialog()).findByRole('button', { name: /Apply/ });
    expect(apply).toBeDisabled();
    await user.type(within(dialog()).getByLabelText('Type stark_demo to confirm'), 'stark_demo');
    await user.click(apply);
    await waitFor(() => expect(useConnectionStore.getState().activeDatabase).toBeNull());
    expect(fake.applied).toEqual([{ action: 'dropKeyspace', name: 'stark_demo' }]);
    expect((await screen.findAllByText('Select a keyspace')).length).toBeGreaterThan(0);
  });

  it('creates an index with a collection target and a user-defined type', async () => {
    setup();
    const user = renderAt('/schema');
    await screen.findByRole('table', { name: 'Keyspace objects' });
    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Secondary index…' }));
    await chooseOption(user, within(dialog()).getByRole('combobox', { name: 'Column' }), 'tags');
    await chooseOption(user, within(dialog()).getByRole('combobox', { name: 'Index kind' }), 'sai');
    await user.click(within(dialog()).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fake.applied).toHaveLength(1));
    expect(fake.applied[0]).toMatchObject({
      action: 'createIndex',
      database: 'stark_demo',
      table: 'readings',
      column: 'tags',
      target: 'values',
      using: 'sai',
      name: null,
    });

    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'User-defined type…' }));
    const d = dialog();
    await user.type(within(d).getByLabelText('Name'), 'point');
    await user.type(within(d).getByLabelText('Field 1 name'), 'home');
    const type = within(d).getByLabelText('Field 1 type');
    await user.clear(type);
    await user.type(type, 'address');
    expect(within(d).getByText(/must be frozen/)).toBeInTheDocument();
    expect(within(d).getByRole('button', { name: 'Review CQL' })).toBeDisabled();
    await user.clear(type);
    await user.type(type, 'frozen<address>');
    await user.click(within(d).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fake.applied).toHaveLength(2));
    expect(fake.applied[1]).toMatchObject({
      action: 'createType',
      name: 'point',
      fields: [{ name: 'home', type: 'frozen<address>' }],
    });
  });

  it('warns up front that materialized views are disabled', async () => {
    setup();
    const user = renderAt('/schema');
    await screen.findByRole('table', { name: 'Keyspace objects' });
    await user.click(screen.getByRole('button', { name: /Create/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Materialized view…' }));
    expect(
      within(dialog()).getByText(/Materialized views are disabled on this server/),
    ).toBeInTheDocument();
  });

  it('offers no changes on a read-only connection', async () => {
    setup({ readOnly: true });
    const user = renderAt('/schema');
    await screen.findByRole('table', { name: 'Keyspace objects' });
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
    await openKeyspaces(user);
    expect(screen.queryByRole('button', { name: 'New keyspace' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Drop keyspace/ })).toBeNull();
  });
});

describe('Cassandra table structure', () => {
  it('shows columns with their key roles, and drops a regular column', async () => {
    setup();
    const user = renderAt('/schema?object=table:readings');
    const columns = await screen.findByRole('table', { name: 'Columns' });
    expect(within(columns).getByRole('row', { name: /suit/ })).toHaveTextContent('Partition key 1');
    expect(within(columns).getByRole('row', { name: /^ts/ })).toHaveTextContent(
      'Clustering 1 · DESC',
    );
    expect(within(columns).getByRole('row', { name: /owner/ })).toHaveTextContent('Static');
    expect(within(columns).getByRole('row', { name: /power/ })).toHaveTextContent('Indexed');
    // Key columns can be renamed, not dropped; regular ones the other way round.
    expect(within(columns).queryByRole('button', { name: 'Drop suit' })).toBeNull();
    expect(within(columns).getByRole('button', { name: 'Rename suit' })).toBeInTheDocument();
    expect(within(columns).queryByRole('button', { name: 'Rename tags' })).toBeNull();
    await user.click(within(columns).getByRole('button', { name: 'Drop tags' }));
    expect(await within(dialog()).findByLabelText('CQL to run')).toHaveTextContent(
      'DROPCQLCOLUMNS "readings"',
    );
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(fake.applied).toEqual([
        { action: 'dropCqlColumns', database: 'stark_demo', table: 'readings', columns: ['tags'] },
      ]),
    );
  });

  it('designs a table with a composite partition key and clustering order', async () => {
    setup();
    const user = renderAt('/schema?action=create');
    const d = await screen.findByRole('dialog');
    await user.type(within(d).getByLabelText('Name'), 'events');
    const name1 = within(d).getByLabelText('Column 1 name');
    await user.clear(name1);
    await user.type(name1, 'tenant');
    const type1 = within(d).getByLabelText('Column 1 type');
    await user.clear(type1);
    await user.type(type1, 'text');
    await user.type(within(d).getByLabelText('Column 2 name'), 'day');
    await user.clear(within(d).getByLabelText('Column 2 type'));
    await user.type(within(d).getByLabelText('Column 2 type'), 'date');
    await chooseOption(
      user,
      within(d).getByRole('combobox', { name: 'Column 2 role' }),
      'partition',
    );
    await user.click(within(d).getByRole('button', { name: 'Add column' }));
    await user.type(within(d).getByLabelText('Column 3 name'), 'at');
    await user.clear(within(d).getByLabelText('Column 3 type'));
    await user.type(within(d).getByLabelText('Column 3 type'), 'timeuuid');
    await chooseOption(
      user,
      within(d).getByRole('combobox', { name: 'Column 3 role' }),
      'clusteringDesc',
    );
    await user.click(within(d).getByRole('button', { name: 'Add column' }));
    await user.type(within(d).getByLabelText('Column 4 name'), 'data');
    await user.clear(within(d).getByLabelText('Column 4 type'));
    await user.type(within(d).getByLabelText('Column 4 type'), 'list<int>');
    await chooseOption(
      user,
      within(d).getByRole('combobox', { name: 'Column 4 role' }),
      'partition',
    );
    // A collection cannot be a key column until it is frozen.
    expect(within(d).getByText(/non-frozen collection/)).toBeInTheDocument();
    await chooseOption(user, within(d).getByRole('combobox', { name: 'Column 4 role' }), 'regular');
    expect(within(d).getByText('PRIMARY KEY ((tenant, day), at DESC)')).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fake.applied).toHaveLength(1));
    expect(fake.applied[0]).toMatchObject({
      action: 'createCqlTable',
      database: 'stark_demo',
      name: 'events',
      partitionKey: ['tenant', 'day'],
      clustering: [{ column: 'at', order: 'DESC' }],
      columns: [
        { name: 'tenant', type: 'text', static: false },
        { name: 'day', type: 'date', static: false },
        { name: 'at', type: 'timeuuid', static: false },
        { name: 'data', type: 'list<int>', static: false },
      ],
    });
  });

  it('truncates from the URL with the table name typed', async () => {
    setup();
    const user = renderAt('/schema?object=table:readings&action=truncate');
    const apply = await within(await screen.findByRole('dialog')).findByRole('button', {
      name: /Apply/,
    });
    expect(apply).toBeDisabled();
    await user.type(within(dialog()).getByLabelText('Type readings to confirm'), 'readings');
    await user.click(apply);
    await waitFor(() =>
      expect(fake.applied).toEqual([
        { action: 'truncateCqlTable', database: 'stark_demo', table: 'readings' },
      ]),
    );
  });

  it('changes table options', async () => {
    setup();
    const user = renderAt('/schema?object=table:readings');
    await screen.findByRole('table', { name: 'Columns' });
    await user.click(screen.getByRole('button', { name: 'Options' }));
    const d = dialog();
    const gc = within(d).getByLabelText('gc_grace_seconds');
    await user.clear(gc);
    await user.type(gc, '3600');
    await user.click(within(d).getByRole('button', { name: 'Review CQL' }));
    await user.click(await within(dialog()).findByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fake.applied).toHaveLength(1));
    expect(fake.applied[0]).toMatchObject({
      action: 'alterCqlTableOptions',
      table: 'readings',
      options: { gcGraceSeconds: 3600, compression: true, comment: 'Suit telemetry' },
    });
  });
});

describe('object actions on Cassandra tables', () => {
  const withProfile = (overrides: Partial<ConnectionProfile> = {}) =>
    useConnectionStore.setState({ profiles: [profile(overrides)], activeId: CONNECTION_ID });

  it('open the truncate and drop dialogs in Schematics (no rename in CQL)', () => {
    withProfile();
    const navigate = vi.fn();
    const actions = objectActions({ kind: 'table', name: 'readings' }, navigate);
    const ids = actions.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(['open', 'truncate', 'drop']));
    expect(ids).not.toContain('rename');
    actions.find((a) => a.id === 'drop')!.run();
    expect(navigate).toHaveBeenCalledWith('/schema?object=table%3Areadings&action=drop');
    actions.find((a) => a.id === 'truncate')!.run();
    expect(navigate).toHaveBeenCalledWith('/schema?object=table%3Areadings&action=truncate');
  });

  it('offer no changes on read-only connections; MySQL tables can also be renamed', () => {
    withProfile({ readOnly: true });
    const ids = objectActions({ kind: 'table', name: 'readings' }, vi.fn()).map((a) => a.id);
    expect(ids).toContain('open');
    expect(ids).not.toContain('drop');
    withProfile({ engine: 'mysql' });
    const mysql = objectActions({ kind: 'table', name: 'readings' }, vi.fn()).map((a) => a.id);
    expect(mysql).toEqual(expect.arrayContaining(['rename', 'truncate', 'drop']));
  });
});
