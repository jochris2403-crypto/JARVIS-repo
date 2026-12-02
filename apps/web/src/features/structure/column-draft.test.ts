import { describe, expect, it } from 'vitest';
import {
  draftToDefinition,
  emptyDraft,
  formatValueList,
  parseValueList,
  retype,
} from './column-draft';

describe('value lists', () => {
  it('round-trips values with commas, quotes and spaces', () => {
    const values = ['a', 'b,c', "it's", ' padded', ''];
    expect(parseValueList(formatValueList(values))).toEqual(values);
    expect(parseValueList('x, y ,z')).toEqual(['x', 'y', 'z']);
    expect(parseValueList("'open")).toBeNull();
    expect(parseValueList('')).toEqual([]);
  });
});

describe('draftToDefinition', () => {
  it('builds a structured definition', () => {
    const { definition, error } = draftToDefinition(
      emptyDraft({
        name: 'price',
        type: 'DECIMAL',
        size: '10, 2',
        unsigned: true,
        nullable: false,
        defaultChoice: 'value',
        defaultValue: '0',
      }),
    );
    expect(error).toBeNull();
    expect(definition).toMatchObject({
      name: 'price',
      type: { name: 'DECIMAL', length: 10, scale: 2, unsigned: true },
      nullable: false,
      default: { kind: 'value', value: '0' },
    });
  });

  it('reports what is missing', () => {
    expect(draftToDefinition(emptyDraft({ name: '' })).error).toMatch(/Enter a name/);
    expect(draftToDefinition(emptyDraft({ name: 'a', size: '' })).error).toMatch(/needs a length/);
    expect(draftToDefinition(emptyDraft({ name: 'a', size: 'x' })).error).toMatch(/number/);
    expect(draftToDefinition(emptyDraft({ name: 'a', charset: 'utf8;' })).error).toMatch(/letters/);
  });

  it('drops flags that do not apply to the type', () => {
    const draft = retype(emptyDraft({ name: 'a', unsigned: true, autoIncrement: true }), 'DATE');
    expect(draftToDefinition(draft).definition).toMatchObject({
      type: { name: 'DATE', unsigned: false },
      autoIncrement: false,
    });
  });
});
