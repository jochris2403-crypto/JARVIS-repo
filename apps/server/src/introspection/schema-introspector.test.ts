import type { Pool } from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import { optionalQuery } from './schema-introspector.js';

function failingPool(error: object): Pool {
  return { query: () => Promise.reject(error) } as unknown as Pool;
}

describe('optionalQuery', () => {
  it.each(['ER_UNKNOWN_TABLE', 'ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'])(
    'treats %s (metadata this server lacks) as no rows',
    async (code) => {
      await expect(optionalQuery(failingPool({ code }), 'SELECT 1')).resolves.toEqual([]);
    },
  );

  it('still reports every other failure', async () => {
    const error = optionalQuery(
      failingPool({ code: 'ER_ACCESS_DENIED_ERROR', errno: 1045 }),
      'SELECT 1',
    );
    await expect(error).rejects.toBeInstanceOf(AppError);
  });

  it('returns rows when the query succeeds', async () => {
    const pool = { query: () => Promise.resolve([[{ a: 1 }], []]) } as unknown as Pool;
    await expect(optionalQuery(pool, 'SELECT 1')).resolves.toEqual([{ a: 1 }]);
  });
});
