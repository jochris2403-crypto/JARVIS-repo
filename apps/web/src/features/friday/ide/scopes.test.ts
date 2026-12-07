import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { cachedSymbols, enclosingSymbols } from './scopes';

const JAVA = [
  'public class Shop {',
  '    private int count;',
  '    public void add(int n) {',
  '        count += n;',
  '        log(n);',
  '    }',
  '',
  '    public int total() {',
  '        return count;',
  '    }',
  '}',
  'class Other {',
  '    void x() {}',
  '}',
].join('\n');

const at = (state: EditorState, n: number) => {
  const line = state.doc.line(n);
  return line.from + Math.min(4, line.length);
};

describe('enclosingSymbols (text outline, indentation scopes)', () => {
  const state = EditorState.create({ doc: JAVA });
  const symbols = cachedSymbols(state, 'Shop.java');

  it('finds class › method inside a method body', () => {
    expect(enclosingSymbols(state, symbols, at(state, 4)).map((s) => s.name)).toEqual([
      'Shop',
      'add',
    ]);
  });

  it('drops a method once its body has ended', () => {
    expect(enclosingSymbols(state, symbols, at(state, 7)).map((s) => s.name)).toEqual(['Shop']);
  });

  it('moves on to the next top-level class', () => {
    expect(enclosingSymbols(state, symbols, at(state, 13)).map((s) => s.name)).toEqual([
      'Other',
      'x',
    ]);
  });

  it('caches symbols per document', () => {
    expect(cachedSymbols(state, 'Shop.java')).toBe(symbols);
  });
});

describe('scope of a field', () => {
  it('ends on its own line, not at the method below it', async () => {
    const { EditorState } = await import('@codemirror/state');
    const { javascript } = await import('@codemirror/lang-javascript');
    const { cachedSymbols, enclosingSymbols } = await import('./scopes');
    const doc = 'class A {\n  private name: string;\n\n  constructor() {\n    go();\n  }\n}\n';
    const state = EditorState.create({ doc, extensions: [javascript({ typescript: true })] });
    const symbols = cachedSymbols(state, 'a.ts');
    const names = (line: number) =>
      enclosingSymbols(state, symbols, state.doc.line(line).from).map((s) => s.name);
    expect(names(3)).toEqual(['A']);
    expect(names(5)).toEqual(['A', 'constructor']);
  });
});
