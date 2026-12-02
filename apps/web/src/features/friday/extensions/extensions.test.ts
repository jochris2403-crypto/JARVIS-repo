import { beforeEach, describe, expect, it } from 'vitest';
import { settingsOf, useExtensionsStore } from './extensions-store';
import { minimalChange } from './format';
import { EXTENSIONS, formattersFor } from './registry';

describe('extensions', () => {
  beforeEach(() => {
    localStorage.clear();
    useExtensionsStore.setState({ enabled: [], settings: {} });
  });

  it('ships the formatters asked for, every extension disabled', () => {
    const ids = EXTENSIONS.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(['java-formatter', 'jsp-formatter', 'prettier']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(useExtensionsStore.getInitialState().enabled).toEqual([]);
  });

  it('finds the formatter for a file', () => {
    expect(formattersFor('src/Main.java').map((f) => f.id)).toEqual(['java-formatter']);
    expect(formattersFor('web/index.jsp').map((f) => f.id)).toEqual(['jsp-formatter']);
    expect(formattersFor('app.tsx').map((f) => f.id)).toEqual(['prettier']);
    expect(formattersFor('pom.xml').map((f) => f.id)).toEqual(['xml-formatter']);
    expect(formattersFor('schema.sql').map((f) => f.id)).toEqual(['sql-formatter']);
    expect(formattersFor('notes.txt')).toEqual([]);
  });

  it('merges settings over defaults and resets them', () => {
    expect(settingsOf('java-formatter')).toMatchObject({ tabWidth: 4, useTabs: false });
    useExtensionsStore.getState().setSetting('java-formatter', 'tabWidth', 2);
    expect(settingsOf('java-formatter').tabWidth).toBe(2);
    useExtensionsStore.getState().resetSettings('java-formatter');
    expect(settingsOf('java-formatter').tabWidth).toBe(4);
  });

  it('enables and disables', () => {
    const { setEnabled } = useExtensionsStore.getState();
    setEnabled('vim', true);
    setEnabled('vim', true);
    expect(useExtensionsStore.getState().enabled).toEqual(['vim']);
    setEnabled('vim', false);
    expect(useExtensionsStore.getState().enabled).toEqual([]);
  });
});

describe('minimalChange', () => {
  it('replaces only what differs', () => {
    expect(minimalChange('abc', 'abc')).toBeNull();
    expect(minimalChange('a  b\nc', 'a b\nc')).toEqual({ from: 2, to: 3, insert: '' });
    expect(minimalChange('x', 'xy')).toEqual({ from: 1, to: 1, insert: 'y' });
  });
});
