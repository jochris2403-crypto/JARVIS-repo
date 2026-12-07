import { describe, expect, it } from 'vitest';
import type { ConnectionManager } from '../db/connection-manager.js';
import { silentLogger } from '../lib/logger.js';
import { EngineTextExecutor } from './engine-text-executor.js';

/** A Cassandra client whose reads never answer, recording what it was asked to run. */
function stubManager() {
  const calls: { cql: string; values: unknown[]; options: Record<string, unknown> }[] = [];
  const client = {
    execute: (cql: string, values: unknown[], options: Record<string, unknown>) => {
      calls.push({ cql, values, options });
      return new Promise(() => undefined);
    },
  };
  const manager = {
    engine: () => 'cassandra',
    getCassandra: () => client,
  } as unknown as ConnectionManager;
  return { manager, calls };
}

describe('EngineTextExecutor.executeCassandraSelect', () => {
  it('prepares the statement with typed values, page size, page state and the time limit', async () => {
    const { manager, calls } = stubManager();
    const executor = new EngineTextExecutor(manager, silentLogger, 1234);
    const run = executor.executeCassandraSelect({
      executionId: 'e1',
      connectionId: 'c',
      cql: 'SELECT * FROM "ks"."t" WHERE "a" = ?',
      values: [1],
      pageSize: 50,
      pageState: 'abcd',
    });
    expect(executor.has('e1')).toBe(true);
    expect(calls[0]).toEqual({
      cql: 'SELECT * FROM "ks"."t" WHERE "a" = ?',
      values: [1],
      options: { prepare: true, fetchSize: 50, pageState: 'abcd', readTimeout: 1234 },
    });
    expect(await executor.cancel('e1')).toBe(true);
    await expect(run).rejects.toMatchObject({ code: 'QUERY_CANCELLED' });
    expect(executor.has('e1')).toBe(false);
    expect(await executor.cancel('e1')).toBe(false);
  });

  it('refuses a second run with the same execution id', async () => {
    const { manager } = stubManager();
    const executor = new EngineTextExecutor(manager, silentLogger);
    const input = { executionId: 'e2', connectionId: 'c', cql: 'SELECT', values: [], pageSize: 1 };
    const first = executor.executeCassandraSelect(input);
    await expect(executor.executeCassandraSelect(input)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await executor.cancel('e2');
    await expect(first).rejects.toMatchObject({ code: 'QUERY_CANCELLED' });
  });
});
