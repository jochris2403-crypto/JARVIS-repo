import { describe, expect, it } from 'vitest';
import { buildCreateEdit, type DraftRow, type NewKeyDraft } from './new-key-model';

let id = 0;
const row = (name: string, value = '', extra = ''): DraftRow => ({ id: ++id, name, value, extra });
const draft = (patch: Partial<NewKeyDraft>): NewKeyDraft => ({
  key: 'k',
  type: 'string',
  text: '',
  rows: [],
  ttl: '',
  ...patch,
});

describe('new key drafts', () => {
  it('builds a hash from its field rows, ignoring the blank one', () => {
    expect(
      buildCreateEdit(
        draft({ type: 'hash', rows: [row('name', 'Tony'), row('city', 'Malibu'), row('')] }),
        3,
      ),
    ).toEqual({
      edit: {
        op: 'create',
        db: 3,
        key: 'k',
        type: 'hash',
        value: '',
        fields: { name: 'Tony', city: 'Malibu' },
      },
    });
  });

  it('flags repeated fields, bad scores and places out of range', () => {
    const dup = [row('a', '1'), row('a', '2')];
    expect(buildCreateEdit(draft({ type: 'hash', rows: dup }), 0)).toEqual({
      errors: { row: { [dup[1]!.id]: '"a" is already a field' } },
    });
    const z = [row('m', 'x')];
    expect(buildCreateEdit(draft({ type: 'zset', rows: z }), 0)).toEqual({
      errors: { row: { [z[0]!.id]: 'Enter a number as the score' } },
    });
    const g = [row('pole', '0', '89')];
    expect(buildCreateEdit(draft({ type: 'geo', rows: g }), 0)).toMatchObject({
      errors: { row: { [g[0]!.id]: expect.stringMatching(/Latitude/) } },
    });
  });

  it('needs at least one item, valid JSON and whole-second TTLs', () => {
    expect(buildCreateEdit(draft({ type: 'list', rows: [row('')] }), 0)).toEqual({
      errors: { rows: 'Add at least one item' },
    });
    expect(buildCreateEdit(draft({ type: 'json', text: '{x' }), 0)).toMatchObject({
      errors: { text: expect.stringMatching(/Not valid JSON/) },
    });
    expect(buildCreateEdit(draft({ ttl: '1.5' }), 0)).toEqual({
      errors: { ttl: 'Enter whole seconds (1 or more)' },
    });
  });

  it('keeps list items in order and passes the TTL', () => {
    expect(
      buildCreateEdit(draft({ type: 'list', rows: [row('b'), row('a'), row('b')], ttl: '60' }), 0),
    ).toMatchObject({ edit: { type: 'list', items: ['b', 'a', 'b'], ttl: 60 } });
    expect(buildCreateEdit(draft({ type: 'zset', rows: [row('tony', '3')] }), 0)).toMatchObject({
      edit: { members: [{ member: 'tony', score: 3 }] },
    });
  });
});
