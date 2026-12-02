import { afterEach, describe, expect, it, vi } from 'vitest';
import { uuid } from './uuid';

describe('uuid', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('produces a v4 UUID even where crypto.randomUUID is unavailable (plain http)', () => {
    vi.stubGlobal('isSecureContext', false);
    const value = uuid();
    expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuid()).not.toBe(value);
  });
});
