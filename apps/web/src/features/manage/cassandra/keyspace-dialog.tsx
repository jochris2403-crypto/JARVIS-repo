import type {
  AnyManageOperation,
  CassandraClusterInfo,
  CqlReplication,
  ManageApplyResult,
  ManagedKeyspace,
} from '@jarvis/shared';
import { TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ChangeDialog } from '../change-dialog';
import { cqlNameError } from './cql-helpers';

type Strategy = CqlReplication['strategy'];

/** Replication as the form holds it: text inputs, so a cleared field is not 0. */
interface Draft {
  strategy: Strategy;
  factor: string;
  dataCenters: Record<string, string>;
}

function initialDraft(cluster: CassandraClusterInfo, keyspace?: ManagedKeyspace): Draft {
  const dcs = Object.fromEntries(cluster.dataCenters.map((d) => [d.name, '']));
  if (keyspace?.replication.strategy === 'NetworkTopologyStrategy') {
    return {
      strategy: 'NetworkTopologyStrategy',
      factor: '1',
      dataCenters: {
        ...dcs,
        ...Object.fromEntries(
          Object.entries(keyspace.replication.dataCenters).map(([dc, rf]) => [dc, String(rf)]),
        ),
      },
    };
  }
  if (keyspace) {
    return {
      strategy: 'SimpleStrategy',
      factor: String(keyspace.replication.replicationFactor ?? 1),
      dataCenters: dcs,
    };
  }
  // New keyspaces: one replica in each data centre, the safe choice on any cluster.
  const multi = cluster.dataCenters.length > 1;
  return {
    strategy: multi ? 'NetworkTopologyStrategy' : 'SimpleStrategy',
    factor: '1',
    dataCenters: Object.fromEntries(cluster.dataCenters.map((d) => [d.name, '1'])),
  };
}

const asFactor = (text: string): number | null =>
  /^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : null;

function toReplication(draft: Draft): CqlReplication | null {
  if (draft.strategy === 'SimpleStrategy') {
    const rf = asFactor(draft.factor);
    return rf !== null && rf >= 1 ? { strategy: 'SimpleStrategy', replicationFactor: rf } : null;
  }
  const entries = Object.entries(draft.dataCenters).filter(([, v]) => v.trim() !== '');
  const dataCenters: Record<string, number> = {};
  for (const [dc, text] of entries) {
    const rf = asFactor(text);
    if (rf === null) return null;
    dataCenters[dc] = rf;
  }
  if (!Object.values(dataCenters).some((rf) => rf > 0)) return null;
  return { strategy: 'NetworkTopologyStrategy', dataCenters };
}

/** Create a keyspace, or change the replication and durable writes of one. */
export function KeyspaceDialog({
  cluster,
  keyspace,
  onClose,
  onApplied,
}: {
  cluster: CassandraClusterInfo;
  /** Set to alter this keyspace; absent to create one. */
  keyspace?: ManagedKeyspace;
  onClose: () => void;
  onApplied?: (result: ManageApplyResult) => void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<Draft>(() => initialDraft(cluster, keyspace));
  const [durableWrites, setDurableWrites] = useState(keyspace?.durableWrites ?? true);
  const [ifNotExists, setIfNotExists] = useState(false);
  const nodes = new Map(cluster.dataCenters.map((d) => [d.name, d.nodes]));
  const totalNodes = cluster.dataCenters.reduce((n, d) => n + d.nodes, 0);
  const replication = toReplication(draft);
  const nameError = keyspace ? undefined : cqlNameError(name);

  let operation: AnyManageOperation | null = null;
  if (replication) {
    if (keyspace) {
      operation = { action: 'alterKeyspace', name: keyspace.name, replication, durableWrites };
    } else if (name && !nameError) {
      operation = { action: 'createKeyspace', name, replication, durableWrites, ifNotExists };
    }
  }
  const overNodes = (rf: number | null, n: number | undefined) =>
    rf !== null && n !== undefined && n > 0 && rf > n;
  const dcNames = [
    ...new Set([...cluster.dataCenters.map((d) => d.name), ...Object.keys(draft.dataCenters)]),
  ];

  return (
    <ChangeDialog
      title={keyspace ? `Alter keyspace ${keyspace.name}` : 'New keyspace'}
      description={
        keyspace
          ? 'Changes how many copies of the data each data centre keeps, and whether writes use the commit log.'
          : 'Creates an empty keyspace. Tables, types and views live inside a keyspace.'
      }
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      {!keyspace && (
        <Field label="Name" htmlFor={`${id}-name`} error={nameError}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
          />
        </Field>
      )}
      <Field
        label="Replication strategy"
        htmlFor={`${id}-strategy`}
        hint={
          draft.strategy === 'SimpleStrategy'
            ? 'One replication factor for the whole cluster. Fine for one data centre.'
            : 'A replication factor per data centre. Recommended for production.'
        }
      >
        <Select
          id={`${id}-strategy`}
          aria-label="Replication strategy"
          value={draft.strategy}
          onChange={(e) => setDraft({ ...draft, strategy: e.target.value as Strategy })}
        >
          <option value="SimpleStrategy">SimpleStrategy</option>
          <option value="NetworkTopologyStrategy">NetworkTopologyStrategy</option>
        </Select>
      </Field>
      {draft.strategy === 'SimpleStrategy' ? (
        <Field
          label="Replication factor"
          htmlFor={`${id}-rf`}
          hint={`Copies of each row. The cluster has ${totalNodes} node${totalNodes === 1 ? '' : 's'}.`}
        >
          <Input
            id={`${id}-rf`}
            value={draft.factor}
            inputMode="numeric"
            className="w-24 font-mono"
            onChange={(e) => setDraft({ ...draft, factor: e.target.value })}
          />
          {overNodes(asFactor(draft.factor), totalNodes) && <OverNodes nodes={totalNodes} />}
        </Field>
      ) : (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-fg">Replicas per data centre</legend>
          {dcNames.map((dc) => {
            const n = nodes.get(dc);
            const value = draft.dataCenters[dc] ?? '';
            return (
              <div key={dc} className="flex flex-col gap-1">
                <label className="flex items-center gap-2 text-xs">
                  <span className="w-40 truncate font-mono">{dc}</span>
                  <Input
                    value={value}
                    inputMode="numeric"
                    placeholder="0"
                    aria-label={`Replicas in ${dc}`}
                    className="h-7 w-20 font-mono text-xs"
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        dataCenters: { ...draft.dataCenters, [dc]: e.target.value },
                      })
                    }
                  />
                  <span className="text-2xs text-fg-subtle">
                    {n === undefined ? 'no nodes report it' : `${n} node${n === 1 ? '' : 's'}`}
                  </span>
                </label>
                {overNodes(asFactor(value), n) && <OverNodes nodes={n!} />}
              </div>
            );
          })}
          <p className="text-2xs text-fg-subtle">Leave empty (or 0) for no replicas there.</p>
        </fieldset>
      )}
      <label className="flex items-start gap-2 text-xs">
        <Checkbox
          checked={durableWrites}
          onChange={(e) => setDurableWrites(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          Durable writes
          <span className="block text-2xs text-fg-subtle">
            Write to the commit log first, so a crash loses nothing. Turn off only for data you can
            lose.
          </span>
        </span>
      </label>
      {!keyspace && (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={ifNotExists} onChange={(e) => setIfNotExists(e.target.checked)} />
          IF NOT EXISTS (do nothing if the keyspace is already there)
        </label>
      )}
    </ChangeDialog>
  );
}

function OverNodes({ nodes }: { nodes: number }) {
  return (
    <p className="flex items-start gap-1.5 text-2xs text-warning">
      <TriangleAlert className="mt-px size-3 shrink-0" />
      More replicas than the {nodes} node{nodes === 1 ? '' : 's'} here. The review explains what
      that breaks.
    </p>
  );
}
