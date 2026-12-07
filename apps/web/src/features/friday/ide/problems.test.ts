import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { hoverMarkdown, toLocations } from '../../zoho/java-nav';
import { problemsFor } from './problems';
import { jsonDiagnostics, syntaxKind, treeDiagnostics, xmlDiagnostics } from './syntax-lint';

const state = (doc: string, lang = javascript()) => EditorState.create({ doc, extensions: [lang] });

describe('syntax errors without a language server', () => {
  it('knows which files it can check', () => {
    expect(syntaxKind('/p/package.json')).toBe('json');
    expect(syntaxKind('/p/tsconfig.json')).toBeNull(); // JSON with comments
    expect(syntaxKind('/p/conf/web.xml')).toBe('xml');
    expect(syntaxKind('/p/.classpath')).toBe('xml');
    expect(syntaxKind('/p/src/App.java')).toBe('tree');
    expect(syntaxKind('/p/app.tsx')).toBe('tree');
    expect(syntaxKind('/p/notes.txt')).toBeNull();
    expect(syntaxKind('/p/page.jsp')).toBeNull();
  });

  it('JSON: the parser’s message at the right place', () => {
    expect(jsonDiagnostics('{"a": 1}')).toEqual([]);
    const [d] = jsonDiagnostics('{\n  "a": 1,\n  "b" 2\n}');
    expect(d?.severity).toBe('error');
    expect(d?.from).toBeGreaterThan(10);
  });

  it('XML: well-formedness errors', () => {
    expect(xmlDiagnostics('<a><b/></a>')).toEqual([]);
    expect(xmlDiagnostics('<a><b></a>')).toHaveLength(1);
  });

  it('grammar error nodes: JavaScript and Java', () => {
    expect(treeDiagnostics(state('const a = 1;\nfunction f() { return a; }\n'))).toEqual([]);
    const js = treeDiagnostics(state('const a = ;\n'));
    expect(js.length).toBeGreaterThan(0);
    expect(js[0]?.message).toMatch(/Syntax error/);
    expect(treeDiagnostics(state('class A { void f() { int x = 1; } }', java()))).toEqual([]);
    expect(
      treeDiagnostics(state('class A { void f() { int x = ; } }', java())).length,
    ).toBeGreaterThan(0);
  });
});

describe('which problems a file shows', () => {
  const broken = state('class A { void f() { int x = ; } }', java());
  const server = [
    {
      line: 0,
      column: 25,
      endLine: 0,
      endColumn: 26,
      message: 'Syntax error',
      severity: 'error' as const,
      source: 'Java',
    },
  ];

  it('a Java file the language server reported on: only the server’s problems', () => {
    expect(problemsFor(broken, '/p/A.java', server)).toHaveLength(1);
    expect(problemsFor(broken, '/p/A.java', [])).toEqual([]);
  });

  it('a Java file no server checks: the grammar’s', () => {
    expect(problemsFor(broken, '/p/A.java', undefined).length).toBeGreaterThan(0);
  });
});

describe('Java navigation results', () => {
  it('reads Location, Location[] and LocationLink[] alike, once each', () => {
    const range = { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } };
    expect(toLocations(null)).toEqual([]);
    expect(toLocations({ uri: 'file:///a/B.java', path: '/a/B.java', range })).toEqual([
      {
        path: '/a/B.java',
        uri: 'file:///a/B.java',
        line: 4,
        character: 2,
        endLine: 4,
        endCharacter: 9,
      },
    ]);
    const links = toLocations([
      {
        targetUri: 'jdt://contents/rt.jar/java.lang/String.class',
        targetRange: range,
        targetSelectionRange: range,
      },
      {
        targetUri: 'jdt://contents/rt.jar/java.lang/String.class',
        targetRange: range,
        targetSelectionRange: range,
      },
    ]);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ path: null, line: 4 });
  });

  it('turns hover contents into Markdown', () => {
    expect(hoverMarkdown(null)).toBeNull();
    expect(hoverMarkdown({ kind: 'markdown', value: '**Returns** the name' })).toBe(
      '**Returns** the name',
    );
    expect(hoverMarkdown([{ language: 'java', value: 'String getName()' }, 'Javadoc'])).toBe(
      '```java\nString getName()\n```\n\n---\n\nJavadoc',
    );
  });
});

describe('marks that can be seen', () => {
  it('moves a mark off a line break or the end of the file', async () => {
    const { visibleRange } = await import('./syntax-lint');
    expect(visibleRange('ab\ncd', 2)).toEqual({ from: 1, to: 2 });
    expect(visibleRange('ab\n', 3)).toEqual({ from: 1, to: 2 });
    expect(visibleRange('ab', 0)).toEqual({ from: 0, to: 1 });
  });
});
