import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { applyTextEdits, editsToChanges, workspaceSteps, type TextEdit } from './java-edit';

const edit = (sl: number, sc: number, el: number, ec: number, newText: string): TextEdit => ({
  range: { start: { line: sl, character: sc }, end: { line: el, character: ec } },
  newText,
});

describe('applyTextEdits', () => {
  it('applies edits given against the original text, in any order', () => {
    const text = 'int foo = 1;\nfoo++;\nreturn foo;';
    const out = applyTextEdits(text, [
      edit(0, 4, 0, 7, 'bar'),
      edit(2, 7, 2, 10, 'bar'),
      edit(1, 0, 1, 3, 'bar'),
    ]);
    expect(out).toBe('int bar = 1;\nbar++;\nreturn bar;');
  });

  it('counts CRLF line breaks as one line', () => {
    expect(applyTextEdits('a\r\nb\r\nc', [edit(2, 0, 2, 1, 'C')])).toBe('a\r\nb\r\nC');
  });

  it('inserts imports at the top and appends past the end', () => {
    const out = applyTextEdits('package p;\n\nclass A {}', [
      edit(1, 0, 1, 0, 'import java.util.List;\n'),
      edit(9, 0, 9, 0, '\n// end'),
    ]);
    expect(out).toBe('package p;\nimport java.util.List;\n\nclass A {}\n// end');
  });
});

describe('editsToChanges', () => {
  it('maps LSP positions to document offsets, clamped to the line', () => {
    const doc = Text.of(['class A {', '  void run() {}', '}']);
    expect(editsToChanges(doc, [edit(1, 7, 1, 10, 'go'), edit(1, 2, 1, 99, 'x')])).toEqual([
      { from: 17, to: 20, insert: 'go' },
      { from: 12, to: 25, insert: 'x' },
    ]);
  });
});

describe('workspaceSteps', () => {
  it('orders document changes, file renames included', () => {
    const steps = workspaceSteps({
      documentChanges: [
        {
          textDocument: { uri: 'file:///p/A.java', path: '/p/A.java' },
          edits: [edit(0, 0, 0, 1, 'B')],
        },
        {
          kind: 'rename',
          oldUri: 'file:///p/A.java',
          newUri: 'file:///p/B.java',
          oldPath: '/p/A.java',
          newPath: '/p/B.java',
        },
        { textDocument: { uri: 'jdt://contents/x' }, edits: [] },
      ],
    });
    expect(steps.map((s) => s.kind)).toEqual(['edit', 'rename', 'unsupported']);
    expect(steps[1]).toEqual({ kind: 'rename', from: '/p/A.java', to: '/p/B.java' });
  });

  it('reads the changes map when there are no document changes', () => {
    expect(workspaceSteps({ changes: { '/p/A.java': [edit(0, 0, 0, 0, 'x')] } })).toEqual([
      { kind: 'edit', path: '/p/A.java', edits: [edit(0, 0, 0, 0, 'x')] },
    ]);
    expect(workspaceSteps(null)).toEqual([]);
  });
});
