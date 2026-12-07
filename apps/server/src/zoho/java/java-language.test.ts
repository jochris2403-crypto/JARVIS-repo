import { describe, expect, it } from 'vitest';
import { fromLspResult, OpenDocuments, toLspParams, toUri } from './java-language.js';

describe('Java language requests', () => {
  it('turns the editor paths into URIs, leaving items that have one', () => {
    const file = '/work/Contacts Stark/src/App.java';
    expect(
      toLspParams({ textDocument: { path: file }, position: { line: 3, character: 7 } }),
    ).toEqual({
      textDocument: { uri: toUri(file) },
      position: { line: 3, character: 7 },
    });
    expect(toUri(file)).toContain('Contacts%20Stark');
    const item = { name: 'run', uri: 'file:///a/B.java', range: {} };
    expect(toLspParams({ item })).toEqual({ item });
  });

  it('gives results paths for file URIs and keeps jdt:// class files as URIs', () => {
    const result = fromLspResult([
      { uri: toUri('/a/B.java'), range: {} },
      { targetUri: 'jdt://contents/rt.jar/java.lang/String.class', targetRange: {} },
    ]) as Record<string, string>[];
    expect(result[0]).toMatchObject({ path: '/a/B.java' });
    expect(result[1]).toMatchObject({ targetUri: expect.stringMatching(/^jdt:/) });
    expect(result[1]).not.toHaveProperty('targetPath');
    const edit = fromLspResult({ changes: { [toUri('/a/B.java')]: [{ newText: 'x' }] } }) as {
      changes: Record<string, unknown>;
    };
    expect(Object.keys(edit.changes)).toEqual(['/a/B.java']);
    expect(
      fromLspResult({ kind: 'rename', oldUri: toUri('/a/B.java'), newUri: toUri('/a/C.java') }),
    ).toMatchObject({ oldPath: '/a/B.java', newPath: '/a/C.java' });
  });

  it('versions open documents and skips changes that change nothing', () => {
    const docs = new OpenDocuments();
    expect(docs.open('/a/B.java', 'class B {}')).toMatchObject({ version: 1, reopened: false });
    expect(docs.change('/a/B.java', 'class B {}')).toBeNull();
    expect(docs.change('/a/B.java', 'class B { int x; }')).toMatchObject({ version: 2 });
    expect(docs.change('/a/C.java', 'x')).toBeNull();
    expect(docs.open('/a/B.java', 'class B {}')).toMatchObject({ version: 3, reopened: true });
    expect(docs.all()).toHaveLength(1);
    expect(docs.close('/a/B.java')).toBe(toUri('/a/B.java'));
    expect(docs.all()).toHaveLength(0);
  });
});

describe('library class sources', () => {
  it('names the file after the package and class, read-only', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { classSourcePath, saveClassSource } = await import('./java-language.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cls-'));
    const uri = 'jdt://contents/rt.jar/java.lang/String.class?=demo%2Fjre';
    const file = classSourcePath(uri, dir);
    expect(file.endsWith(path.join('java', 'lang', 'String.java'))).toBe(true);
    expect(saveClassSource(uri, 'public final class String {}', dir)).toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toContain('class String');
    expect(fs.statSync(file).mode & 0o222).toBe(0);
    // Saving again (a newer source) still works.
    saveClassSource(uri, 'class String2 {}', dir);
    fs.chmodSync(file, 0o644);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
